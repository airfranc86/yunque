"""Finds storm cells: areas of very cold cloud top."""

from dataclasses import dataclass

import numpy as np
from scipy import ndimage

from yunque import goes

# Provisional thresholds in degrees Celsius: there is no universal value, adjust them with real storms.
# RAMP in render.py, the scale in site/style.css and the texts of site/index.html repeat them.
CELL_C = -52.0
STRONG_C = -60.0
INTENSE_C = -70.0
MIN_PIXELS = 25  # smaller areas flicker: on 2026-12-22 half of them were lost within 30 min


@dataclass(frozen=True)
class Cell:
    level: str
    lat: float
    lon: float
    area_km2: int
    top_c: float


def _level(top_c: float) -> str:
    if top_c <= INTENSE_C:
        return "intense"
    return "strong" if top_c <= STRONG_C else "moderate"


def _pixel_area_km2(image: goes.Image) -> np.ndarray:
    """Ground area of each pixel; it grows away from the point below the satellite."""
    lat, lon = goes.pixel_latlon(image)
    km = 111.2
    east = np.cos(np.radians(lat)) * km
    dlat_row, dlat_col = np.gradient(lat)
    dlon_row, dlon_col = np.gradient(lon)
    return np.abs(dlat_row * dlon_col - dlat_col * dlon_row) * km * east


def detect(image: goes.Image) -> list[Cell]:
    """Cells of one image, largest first."""
    cold = image.top_c < CELL_C  # NaN compares as False
    labels, count = ndimage.label(cold)
    if not count:
        return []
    sizes = np.bincount(labels.ravel())
    cut = {*labels[0], *labels[-1], *labels[:, 0], *labels[:, -1]}  # their real centre is unknown
    ids = [i for i in range(1, count + 1) if sizes[i] >= MIN_PIXELS and i not in cut]
    if not ids:
        return []
    areas = ndimage.sum(_pixel_area_km2(image), labels, ids)
    tops = ndimage.minimum(image.top_c, labels, ids)
    rows, cols = zip(*ndimage.center_of_mass(cold, labels, ids), strict=True)
    y = np.interp(rows, np.arange(len(image.y)), image.y)
    x = np.interp(cols, np.arange(len(image.x)), image.x)
    lats, lons = goes.scan_to_latlon(y, x)
    found = [
        Cell(
            _level(float(top)),
            round(float(lat), 3),
            round(float(lon), 3),
            round(float(area)),
            round(float(top), 1),
        )
        for top, lat, lon, area in zip(tops, lats, lons, areas, strict=True)
    ]
    found = [c for c in found if goes.SOUTH <= c.lat <= goes.NORTH and goes.WEST <= c.lon <= goes.EAST]
    return sorted(found, key=lambda c: -c.area_km2)
