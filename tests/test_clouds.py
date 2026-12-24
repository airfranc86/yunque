"""Reader of NOAA's cloud probability, with files that follow its real layout."""

import io
from datetime import timedelta

import h5py
import numpy as np
import pytest

from tests.helpers import T0
from yunque import clouds, goes

SIZE, SCALE = 5424, 1.5261e-05
Y, X = 0.151844 - np.arange(SIZE) * 5.6e-05, np.arange(SIZE) * 5.6e-05 - 0.151844
ROWS, COLS = goes._crop_slices(Y, X)


def seen(size=None):
    """An image of band 13 with the pixels that the real reader leaves."""
    shape = size or (ROWS.stop - ROWS.start, COLS.stop - COLS.start)
    return goes.Image(utc=T0, top_c=np.zeros(shape, "f4"), y=Y[ROWS], x=X[COLS])


def cloud_file() -> bytes:
    """Clear everywhere, a sure cloud over Cordoba and one missing pixel beside it."""
    raw = np.zeros((SIZE, SIZE), dtype="u2")
    y, x = goes.latlon_to_scan(-31.4, -64.2)
    row, col = np.abs(Y - y).argmin(), np.abs(X - x).argmin()
    raw[row, col], raw[row, col + 1] = 65526, 65535
    buffer = io.BytesIO()
    with h5py.File(buffer, "w") as f:
        field = f.create_dataset("Cloud_Probabilities", data=raw, chunks=(226, 226), compression="gzip")
        field.attrs["scale_factor"], field.attrs["add_offset"] = [SCALE], [0.0]
        field.attrs["_FillValue"] = np.array([65535], dtype="u2")
        for name, sign in (("x", 1), ("y", -1)):
            axis = f.create_dataset(name, data=np.arange(SIZE, dtype="i2"))
            axis.attrs.update({"scale_factor": [sign * 5.6e-05], "add_offset": [-sign * 0.151844]})
        projection = f.create_dataset("goes_imager_projection", data=0)
        projection.attrs["longitude_of_projection_origin"] = [-75.0]
    return buffer.getvalue()


def bucket(*minutes, content=b""):
    """Files that started these minutes after the image."""
    asked = []

    def fetch(url):
        if "list-type" not in url:
            asked.append(url)
            return content
        times = [T0 + timedelta(minutes=m) for m in minutes]
        keys = [f"ABI-L2-ACMF/{t:%Y/%j/%H}/OR_ABI-L2-ACMF-M6_G19_s{t:%Y%j%H%M}222_e.nc" for t in times]
        hour = url.split("prefix=")[1]
        return "".join(f"<Key>{k}</Key>" for k in keys if k.startswith(hour)).encode()

    return fetch, asked


def test_the_probability_has_the_pixels_of_the_image():
    fetch, asked = bucket(-10, 0, 10, content=cloud_file())
    found = clouds.probability(seen(), fetch)
    assert len(asked) == 1 and f"{T0:%Y%j%H%M}" in asked[0]  # the clouds of another image are somewhere else
    assert found.shape == seen().top_c.shape
    row, col = np.unravel_index(np.nanargmax(found), found.shape)
    assert found[row, col] == pytest.approx(1, abs=1e-3) and np.isnan(found[row, col + 1])
    assert goes.scan_to_latlon(Y[ROWS][row], X[COLS][col]) == pytest.approx((-31.4, -64.2), abs=0.03)
    with pytest.raises(goes.SatelliteError):
        clouds.probability(seen((300, 300)), fetch)


def test_without_the_file_of_the_image_it_is_an_error_that_the_run_understands():
    with pytest.raises(goes.SatelliteError):
        clouds.probability(seen(), bucket(-10)[0])
    with pytest.raises(goes.SatelliteError):
        clouds.probability(seen(), bucket(0, content=b"not a file")[0])
