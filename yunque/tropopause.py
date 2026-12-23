"""How cold the tropopause is at each place: the ceiling where most storms stop growing.

It changes with the latitude, the season and the day: the same cloud top can be modest in Salta and extreme in
Neuquen.
"""

from collections.abc import Callable
from datetime import datetime

import numpy as np
from scipy.ndimage import map_coordinates

from yunque import gfs, goes

COLDEST_C = -110.0  # no tropopause is that cold: the field is damaged
WARMEST_C = -50.0  # a warmer one is a fold in the edge between two air masses, not a ceiling

# Without the model: the usual one of each month (rows) every 4 degrees from 20 to 56 south. It is the
# percentile 40 of 166 days of 2025 and 2026 in the same model: storms come with warm air and a colder one.
SOUTH = np.arange(20, 57, 4)
USUAL_C = np.array(
    [
        [-79, -78, -76, -73, -66, -59, -58, -56, -56, -56],
        [-79, -78, -77, -75, -69, -59, -59, -57, -53, -53],
        [-79, -78, -75, -72, -66, -60, -59, -59, -58, -56],
        [-79, -77, -73, -68, -61, -60, -62, -62, -62, -61],
        [-77, -74, -68, -65, -63, -63, -63, -61, -60, -60],
        [-74, -70, -65, -61, -61, -62, -61, -60, -61, -63],
        [-73, -72, -66, -60, -61, -63, -61, -62, -65, -66],
        [-74, -71, -65, -59, -56, -59, -61, -61, -63, -66],
        [-76, -74, -70, -63, -58, -59, -60, -62, -66, -68],
        [-77, -74, -69, -61, -57, -57, -58, -60, -61, -62],
        [-80, -77, -73, -66, -58, -59, -59, -58, -58, -58],
        [-80, -78, -75, -70, -64, -59, -59, -58, -57, -57],
    ]
)


def read(utc: datetime, fetch: Callable[..., bytes] = goes.fetch) -> np.ndarray:
    """Degrees Celsius at each whole degree of latitude, from 90 north, and of longitude, from 0 eastwards."""
    found = gfs.field("TMP:tropopause", utc, fetch) - goes.KELVIN
    if not ((found > COLDEST_C) & (found < 20)).all():  # not a number fails both
        raise goes.SatelliteError("impossible temperatures in the tropopause of the model")
    return found


def at(lat: float, lon: float, utc: datetime, field: np.ndarray | None = None) -> float:
    """Degrees Celsius of the tropopause over a place: the one of the day, or the usual one without it."""
    if field is None:
        return float(np.interp(-lat, SOUTH, USUAL_C[utc.month - 1]))
    (found,) = map_coordinates(field, [[90 - lat], [lon % 360]], order=1)
    return min(float(found), WARMEST_C)
