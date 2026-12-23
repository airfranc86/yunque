"""The tropopause of the day, read from the GFS model, and the usual one when it is missing."""

from datetime import UTC, datetime
from pathlib import Path

import pytest

from yunque import goes, tropopause

MESSAGE = (Path(__file__).parent / "fixtures" / "gfs_tropopause.grib2").read_bytes()  # 2026-12-23 12:00 UTC
NOON = datetime(2026, 12, 23, 12, 20, tzinfo=UTC)
INDEX = (
    b"1:0:d=2026122306:PRMSL:mean sea level:\n2:500:d=2026122306:TMP:tropopause:\n3:900:d=2026122306:UGRD:"
)


def model(missing=(), message=MESSAGE, index=INDEX):
    """A bucket without the files whose address has any of `missing`."""
    asked = []

    def fetch(url, tries=3, span=None):
        asked.append((url.split("gfs.", 1)[1], span))
        if any(m in url for m in missing):
            raise goes.SatelliteError("404")
        return index if url.endswith(".idx") else message

    return fetch, asked


def test_reads_the_temperatures_that_the_official_decoder_gives():
    field = tropopause.read(NOON, model()[0])
    for lat, lon, kelvin in ((-31, -64, 196.249), (-23, -60, 189.799), (-54, -68, 213.639)):
        assert tropopause.at(lat, lon, NOON, field) == pytest.approx(kelvin - 273.15, abs=0.001)


def test_asks_only_for_its_field_of_the_newest_run_that_is_complete():
    fetch, asked = model()
    tropopause.read(NOON, fetch)
    name = "20261223/06/atmos/gfs.t06z.pgrb2.1p00.f006"
    assert asked == [(f"{name}.idx", None), (name, "500-899")]


def test_a_late_run_of_the_model_gives_way_to_the_one_before():
    fetch, asked = model(missing=["20261223/06"])
    tropopause.read(NOON, fetch)
    assert asked[-1][0] == "20261223/00/atmos/gfs.t00z.pgrb2.1p00.f012"


def changed(part, at, *new):
    """The message with other bytes in one of its sections."""
    start = 16
    while MESSAGE[start + 4] != part:
        start += int.from_bytes(MESSAGE[start : start + 4])
    return MESSAGE[: start + at] + bytes(new) + MESSAGE[start + at + len(new) :]


@pytest.mark.parametrize(
    "bucket",
    [
        model(index=b"\xff\xfe\x00"),
        model(message=changed(5, 17, 30)),  # an impossible decimal scale
        model(message=changed(5, 38, 228)),  # groups that would need 236 GB
        model(message=changed(5, 31, 255)),  # billions of groups
        model(message=changed(3, 30, 255)),  # billions of columns
        model(message=changed(5, 11, 0x7F, 0xC0, 0, 0)),  # not a number
        model(message=changed(5, 11, 0x42, 0, 0, 0)),  # -240 degrees Celsius
        model(missing=["gfs"]),
        model(message=b"not a field"),
        model(message=MESSAGE[:5000]),
        model(index=b"1:0:d=2026122306:PRMSL:mean sea level:"),
    ],
)
def test_a_missing_or_damaged_field_is_an_error_that_the_run_understands(bucket):
    with pytest.raises(goes.SatelliteError):
        tropopause.read(NOON, bucket[0])


def test_without_the_model_it_follows_the_latitude_and_the_month():
    january, july = datetime(2026, 1, 15, tzinfo=UTC), datetime(2026, 7, 15, tzinfo=UTC)
    north, centre, south = (tropopause.at(lat, -62, january) for lat in (-24, -32, -46))
    assert north < centre - 3 < south - 15
    assert tropopause.at(-32, -62, july) > centre + 8  # lower and warmer in winter
    assert tropopause.at(-10, -62, july) == tropopause.at(-20, -62, july)


def test_a_fold_of_the_tropopause_is_not_a_ceiling_for_storms():
    field = tropopause.read(NOON, model()[0])
    field[:] = -20
    assert tropopause.at(-40, -62, NOON, field) == tropopause.WARMEST_C
