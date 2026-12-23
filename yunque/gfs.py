"""Reads one field at a time of GFS, the weather model of NOAA, without downloading its whole files."""

import struct
from collections.abc import Callable
from datetime import datetime, timedelta

import numpy as np

from yunque import goes

BUCKET = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
DELAYS = (
    timedelta(hours=5),
    timedelta(hours=11),
)  # a run is complete some 4 h after its time; or the one before
FULL_BYTE = 8
MAX_POINTS = 2_000_000  # the 0.25 degree grid has one million; a damaged file can ask for billions
DAMAGED = (StopIteration, ValueError, IndexError, KeyError, struct.error, OverflowError, MemoryError)


def _signed(raw: bytes) -> int:
    """GRIB keeps the sign in the first bit."""
    value, sign = int.from_bytes(raw), 1 << (len(raw) * 8 - 1)
    return sign - value if value & sign else value


def _numbers(raw: bytes, widths: np.ndarray) -> np.ndarray:
    """Whole numbers of these many bits, one after the other."""
    bits = np.unpackbits(np.frombuffer(raw, "u1"))
    starts = np.cumsum(widths) - widths
    values = np.zeros(len(widths), dtype=np.int64)
    for i in range(int(widths.max())):
        longer = widths > i
        values[longer] = values[longer] * 2 + bits[starts[longer] + i]
    return values


def _decode(message: bytes) -> np.ndarray:
    """Rows from north to south and columns from longitude 0 to the east.

    Only what GFS uses: a regular grid with complex packing and spatial differences (WMO GRIB2, template 5.3).
    """
    parts, at = {}, 16
    while message[at : at + 4] != b"7777":
        size = int.from_bytes(message[at : at + 4])
        if size < 5:
            raise ValueError("damaged message")
        parts[message[at + 4]] = message[at : at + size]
        at += size
    grid, how, data = parts[3], parts[5], parts[7]
    cols, rows = struct.unpack(">2I", grid[30:38])
    if (
        int.from_bytes(grid[12:14])
        or grid[71]
        or int.from_bytes(how[9:11]) != 3
        or how[22]
        or parts[6][5] != 255
    ):
        raise ValueError("unexpected grid or packing")

    (base,) = struct.unpack(">f", how[11:15])
    groups, order, size = int.from_bytes(how[31:35]), how[47], how[48]
    if cols * rows > MAX_POINTS or groups > cols * rows:
        raise ValueError("impossible size")
    first = [_signed(data[5 + i * size : 5 + (i + 1) * size]) for i in range(order + 1)]
    at = 5 + size * (order + 1)

    def take(width: int) -> np.ndarray:
        nonlocal at
        values = _numbers(data[at:], np.full(groups, width))
        at += (groups * width + FULL_BYTE - 1) // FULL_BYTE
        return values

    references = take(how[19])
    widths = take(how[36]) + how[35]
    lengths = take(how[46]) * how[41] + int.from_bytes(how[37:41])
    lengths[-1] = int.from_bytes(how[42:46])
    if lengths.min() < 0 or lengths.sum() != cols * rows:
        raise ValueError("the groups do not fill the grid")
    values = _numbers(data[at:], np.repeat(widths, lengths)) + np.repeat(references, lengths) + first[-1]
    # The first ones are kept whole and the rest as differences: of differences when the order is 2.
    if order == 2:
        values = np.cumsum([first[1] - first[0], *values[2:]])
        values = np.concatenate([[0], np.cumsum(values)]) + first[0]
    else:
        values = np.cumsum([first[0], *values[1:]])
    scaled = (base + values * 2.0 ** _signed(how[15:17])) / 10.0 ** _signed(how[17:19])
    return scaled.reshape(rows, cols)


def field(
    name: str, utc: datetime, fetch: Callable[..., bytes] = goes.fetch, grid: str = "1p00"
) -> np.ndarray:
    """A field such as "TMP:tropopause" for that time, over the whole world."""
    problems = []
    for delay in DELAYS:
        late = utc - delay
        run = late.replace(hour=late.hour // 6 * 6, minute=0, second=0, microsecond=0)
        ahead = round((utc - run) / timedelta(hours=3)) * 3
        url = f"{BUCKET}/gfs.{run:%Y%m%d/%H}/atmos/gfs.t{run:%H}z.pgrb2.{grid}.f{ahead:03d}"
        try:
            lines = fetch(f"{url}.idx", tries=2).decode().splitlines()
            place = next(i for i, line in enumerate(lines) if f":{name}:" in line)
            start, after = (int(line.split(":")[1]) for line in lines[place : place + 2])
            return _decode(fetch(url, tries=2, span=f"{start}-{after - 1}"))
        except (goes.SatelliteError, *DAMAGED) as error:
            problems.append(repr(error))
    raise goes.SatelliteError(f"cannot read {name} of the model: {'; '.join(problems)}")
