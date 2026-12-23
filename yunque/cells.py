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
SMOOTH_PIXELS = 2  # the single coldest pixel flickers; this looks at the coldest few kilometres
SAME_TOP_C = 3.0  # a storm can have several tops: these are as cold as the coldest, for practical purposes
MIN_PIXELS = 25  # smaller areas flicker: on 2026-12-22 half of them were lost within 30 min


@dataclass(frozen=True)
class Cell:
    level: str
    lat: float  # centre of the cold area: steady, so the speed comes from it
    lon: float
    area_km2: int
    top_c: float
    peaks: tuple[tuple[float, float], ...] = ()  # where its highest tops are, coldest first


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


def _to_latlon(image: goes.Image, rows, cols):
    y = np.interp(rows, np.arange(len(image.y)), image.y)
    x = np.interp(cols, np.arange(len(image.x)), image.x)
    return goes.scan_to_latlon(y, x)


def _peaks(image: goes.Image, labels: np.ndarray) -> dict[int, tuple[tuple[float, float], ...]]:
    """The highest tops of each cell, coldest first."""
    smooth = ndimage.gaussian_filter(np.where(np.isnan(image.top_c), 0, image.top_c), SMOOTH_PIXELS)
    rows, cols = np.nonzero((smooth == ndimage.minimum_filter(smooth, 5)) & (labels > 0))
    lats, lons = _to_latlon(image, rows, cols)
    found: dict[int, list[tuple[float, float, float]]] = {}
    for label, top, lat, lon in sorted(zip(labels[rows, cols], smooth[rows, cols], lats, lons, strict=True)):
        found.setdefault(int(label), []).append((top, round(float(lat), 3), round(float(lon), 3)))
    return {
        label: tuple((lat, lon) for top, lat, lon in tops if top <= tops[0][0] + SAME_TOP_C)
        for label, tops in found.items()
    }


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
    lats, lons = _to_latlon(image, rows, cols)
    peaks = _peaks(image, labels)
    found = [
        Cell(
            _level(float(top)),
            round(float(lat), 3),
            round(float(lon), 3),
            round(float(area)),
            round(float(top), 1),
            peaks.get(i, ()),
        )
        for i, top, lat, lon, area in zip(ids, tops, lats, lons, areas, strict=True)
    ]
    found = [c for c in found if goes.SOUTH <= c.lat <= goes.NORTH and goes.WEST <= c.lon <= goes.EAST]
    return sorted(found, key=lambda c: -c.area_km2)
