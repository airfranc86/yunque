"""Finds storm cells: areas of very cold cloud top."""

from dataclasses import dataclass

import contourpy
import numpy as np
from scipy import ndimage

from yunque import glm, goes

# Provisional thresholds in degrees Celsius: there is no universal value, adjust them with real storms.
# RAMP in render.py, the scale in site/style.css and the texts of site/index.html repeat them, and CORE_C.
CELL_C = -52.0
STRONG_C = -60.0
INTENSE_C = -70.0
SMOOTH_PIXELS = 2  # the single coldest pixel flickers; this looks at the coldest few kilometres
SAME_TOP_C = 3.0  # a storm can have several tops: these are as cold as the coldest, for practical purposes
FLASH_KM = 20.0  # the cloud top looks shifted 10 to 17 km, so a flash can fall outside its own cell
AIRPORT_KM = 30.0  # an airport this close to the edge of a cell is near it
AREA_PIXELS = 14  # about 35 km between the points that cover a cell
MIN_PIXELS = 25  # smaller areas flicker: on 2026-12-22 half of them were lost within 30 min
# A large cloud can hold several storms: each area colder than this and at least this large is one.
CORE_C = -65.0
CORE_KM2 = 1000
# An active core is where flashes crowd together: 8 or more every 100 km2 in 10 minutes, once smoothed. A small spot
# needs many more. The cold tells less, because the anvil of an old storm is as cold as a new one.
ACTIVE_PER_KM2 = 0.08
ACTIVE_PIXELS = 4  # about 10 km, the size of a pixel of the lightning mapper
MIN_LINE = 24  # points of a line around some 15 km: a smaller one comes and goes


@dataclass(frozen=True)
class Cell:
    level: str
    lat: float  # centre of the cold area: steady, so the speed comes from it
    lon: float
    area_km2: int
    top_c: float
    peaks: tuple[tuple[float, float], ...] = ()  # where its highest tops are, coldest first
    flashes: int | None = None  # in the 10 minutes before the image; None without lightning data
    airports: tuple[str, ...] = ()  # codes of those near it
    area: tuple[tuple[float, float], ...] = ()  # points that cover its cloud, so that the page can be touched
    height_km: float | None = None  # of its highest top above the sea; None without that data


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


def _split(image: goes.Image, labels: np.ndarray, ids: list[int], pixel_km2: np.ndarray):
    """Divides the clouds that have two or more large cold cores, each pixel going to the nearest one.

    Returns the labels, their ids, and the pixels that tell where each one is: its large core, so that the
    centre does not jump when a second one appears, or the whole cloud when it has none.
    """
    labels, ids, centre = labels.copy(), list(ids), labels > 0
    boxes = ndimage.find_objects(labels)
    following = int(labels.max()) + 1
    for label in list(ids):
        box = boxes[label - 1]
        cloud = labels[box] == label
        cores, _ = ndimage.label(cloud & (image.top_c[box] < CORE_C))
        sizes = np.bincount(cores.ravel(), weights=pixel_km2[box].ravel())[1:]
        large = [core for core, km2 in enumerate(sizes, start=1) if km2 >= CORE_KM2]
        if not large:
            continue
        inside = np.isin(cores, large)
        rows, cols = ndimage.distance_transform_edt(~inside, return_distances=False, return_indices=True)
        nearest = cores[rows, cols]
        centre[box][cloud] = inside[cloud]
        for core in large[1:]:  # the first one keeps the label of the cloud
            labels[box][cloud & (nearest == core)] = following
            ids.append(following)
            following += 1
    return labels, ids, centre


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


def _pixels_of(image: goes.Image, places: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Row and column of the pixel under each latitude and longitude."""
    y, x = goes.latlon_to_scan(places[:, 0], places[:, 1])
    rows = np.interp(-y, -image.y, np.arange(len(image.y))).round().astype(int)
    cols = np.interp(x, image.x, np.arange(len(image.x))).round().astype(int)
    return rows, cols


def active_cores(image: goes.Image, flashes: np.ndarray) -> list[list[tuple[float, float]]]:
    """A closed line of longitudes and latitudes around each place where the flashes crowd together."""
    counts = np.zeros(image.top_c.shape)
    np.add.at(counts, _pixels_of(image, flashes), 1)
    crowding = ndimage.gaussian_filter(counts, ACTIVE_PIXELS) / _pixel_area_km2(image)
    found = []
    for line in contourpy.contour_generator(z=crowding).lines(ACTIVE_PER_KM2):
        if len(line) < MIN_LINE or (line[0] != line[-1]).any():  # small, or cut by the edge of the image
            continue
        cols, rows = np.concatenate([line[:-1:3], line[:1]]).T  # a third of the points draws the same line
        lat, lon = _to_latlon(image, rows, cols)
        found.append([(round(float(x), 2), round(float(y), 2)) for x, y in zip(lon, lat, strict=True)])
    return found


def _count_flashes(image: goes.Image, labels: np.ndarray, ids: list[int], flashes: np.ndarray) -> np.ndarray:
    """Flashes of each label: each one goes to the nearest cell, if it is close enough."""
    rows, cols = _pixels_of(image, flashes)
    nearest = ndimage.distance_transform_edt(
        ~np.isin(labels, ids), return_distances=False, return_indices=True
    )
    near_rows, near_cols = nearest[:, rows, cols]
    lat, lon = _to_latlon(image, near_rows, near_cols)
    east = (lon - flashes[:, 1]) * np.cos(np.radians(lat))
    close = np.hypot(lat - flashes[:, 0], east) * 111.2 <= FLASH_KM
    return np.bincount(labels[near_rows, near_cols][close], minlength=labels.max() + 1)


def _airports(image: goes.Image, labels: np.ndarray, ids: list[int], places: dict) -> dict[int, list[str]]:
    """Codes of the airports near each label or under it."""
    rows, cols = np.nonzero(np.isin(labels, ids))
    lat, lon = _to_latlon(image, rows, cols)
    near: dict[int, list[str]] = {}
    for code, (place_lat, place_lon) in sorted(places.items()):
        east = (lon - place_lon) * np.cos(np.radians(place_lat))
        close = np.hypot(lat - place_lat, east) * 111.2 <= AIRPORT_KM
        for label in np.unique(labels[rows[close], cols[close]]):
            near.setdefault(int(label), []).append(code)
    return near


def _areas(image: goes.Image, labels: np.ndarray) -> dict[int, list[tuple[float, float]]]:
    """Points on a coarse grid that fall on each label. The smallest ones can have none."""
    rows, cols = np.nonzero(labels[::AREA_PIXELS, ::AREA_PIXELS])
    rows, cols = rows * AREA_PIXELS, cols * AREA_PIXELS
    points: dict[int, list[tuple[float, float]]] = {}
    for label, lat, lon in zip(labels[rows, cols], *_to_latlon(image, rows, cols), strict=True):
        points.setdefault(int(label), []).append((round(float(lat), 2), round(float(lon), 2)))
    return points


def _flashes_of(count: int, lat: float) -> int | None:
    return None if not count and lat < glm.SOUTH else count


def detect(
    image: goes.Image,
    flashes: np.ndarray | None = None,
    places: dict[str, tuple[float, float]] | None = None,
    heights: np.ndarray | None = None,
) -> list[Cell]:
    """Cells of one image, largest first.

    `flashes` has the latitude and longitude of each one, and `places` those of each airport by its code.
    `heights` are the metres above the sea of the cloud at each pixel of the image.
    """
    cold = image.top_c < CELL_C  # NaN compares as False
    labels, count = ndimage.label(cold)
    if not count:
        return []
    sizes = np.bincount(labels.ravel())
    cut = {*labels[0], *labels[-1], *labels[:, 0], *labels[:, -1]}  # their real centre is unknown
    ids = [i for i in range(1, count + 1) if sizes[i] >= MIN_PIXELS and i not in cut]
    if not ids:
        return []
    pixel_km2 = _pixel_area_km2(image)
    labels, ids, centre = _split(image, labels, ids, pixel_km2)
    areas = ndimage.sum(pixel_km2, labels, ids)
    tops = ndimage.minimum(image.top_c, labels, ids)
    rows, cols = zip(*ndimage.center_of_mass(centre, labels, ids), strict=True)
    lats, lons = _to_latlon(image, rows, cols)
    peaks = _peaks(image, labels)
    near = _airports(image, labels, ids, places or {})
    points = _areas(image, labels)
    counts = None if flashes is None else _count_flashes(image, labels, ids, flashes)
    highest = np.zeros(len(ids)) if heights is None else ndimage.maximum(np.nan_to_num(heights), labels, ids)
    found = [
        Cell(
            _level(float(top)),
            round(float(lat), 3),
            round(float(lon), 3),
            round(float(area)),
            round(float(top), 1),
            peaks.get(i, ()),
            None if counts is None else _flashes_of(int(counts[i]), float(lat)),
            tuple(near.get(i, ())),
            tuple(points.get(i, ())) or ((round(float(lat), 2), round(float(lon), 2)),),
            round(float(metres) / 1000, 1) or None,
        )
        for i, top, lat, lon, area, metres in zip(ids, tops, lats, lons, areas, highest, strict=True)
    ]
    found = [c for c in found if goes.SOUTH <= c.lat <= goes.NORTH and goes.WEST <= c.lon <= goes.EAST]
    return sorted(found, key=lambda c: -c.area_km2)
