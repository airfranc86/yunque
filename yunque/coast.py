"""Tells the open sea from the land. Lakes and the Rio de la Plata count as land."""

from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image as Picture
from scipy.ndimage import map_coordinates

from yunque import goes

LAND = Path(__file__).parent / "land.png"  # written by scripts/land.py
STEP = 0.25
LAT, LON = np.arange(goes.NORTH, goes.SOUTH - STEP, -STEP), np.arange(goes.WEST, goes.EAST + STEP, STEP)


@lru_cache(maxsize=1)
def _land() -> np.ndarray:
    with Picture.open(LAND) as picture:
        return np.asarray(picture, dtype=float)


def at_sea(lat, lon) -> np.ndarray:
    """If each place is in the open sea."""
    rows, cols = (goes.NORTH - np.asarray(lat)) / STEP, (np.asarray(lon) - goes.WEST) / STEP
    return map_coordinates(_land(), [np.atleast_1d(rows), np.atleast_1d(cols)], order=1, mode="nearest") < 0.5
