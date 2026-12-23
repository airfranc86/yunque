"""Reads the height of the cloud tops, which NOAA works out from each GOES-19 image."""

import io
from collections.abc import Callable
from datetime import timedelta

import h5py
import numpy as np

from yunque import goes

PRODUCT = "ABI-L2-ACHAF"
# NOAA publishes it 2 or 3 minutes after the image, so a run usually finds the one of the image before.
# Over 48 cells of 2026-12-23 that changed the height by 0.3 km (median), and one in ten by 1.6 km or more.
OLDEST = timedelta(minutes=20)


def heights(image: goes.Image, fetch: Callable[[str], bytes] = goes.fetch) -> np.ndarray:
    """Metres above the sea at each pixel of the image, from the latest field; NaN where there is no cloud."""
    keys = goes.product_keys(PRODUCT, image.utc - OLDEST, image.utc + timedelta(minutes=1), fetch)
    if not keys:
        raise goes.SatelliteError(f"no cloud height in the 20 minutes before {image.utc:%H:%M} UTC")
    content = fetch(f"{goes.BUCKET}/{max(keys, key=goes.scan_start)}")
    try:
        with h5py.File(io.BytesIO(content), "r") as f:
            y, x, field = goes.axis(f["y"]), goes.axis(f["x"]), f["HT"]
            raw = field[:]
            metres = raw * float(field.attrs["scale_factor"][0]) + float(field.attrs["add_offset"][0])
            metres[raw == field.attrs["_FillValue"][0]] = np.nan
    except (OSError, KeyError) as error:
        raise goes.SatelliteError(f"cannot read the cloud height: {error}") from error
    rows = np.interp(-image.y, -y, np.arange(len(y))).round().astype(int)
    cols = np.interp(image.x, x, np.arange(len(x))).round().astype(int)
    return metres[np.ix_(rows, cols)]
