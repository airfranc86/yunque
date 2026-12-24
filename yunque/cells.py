"""Finds storm cells: areas of very cold cloud top."""

from dataclasses import dataclass

import contourpy
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from yunque import coast, glm, goes, tropopause

# Provisional thresholds in degrees Celsius: there is no universal value, adjust them with real storms.
# RAMP in render.py and the texts of site/index.html repeat CELL_C, and the texts the other two and CORE_C.
CELL_C = -52.0
# How much warmer than the tropopause of its place the top can be. The first one leaves room for the error of
# the model. See "Levels" in the README: 281 cells of 17 images, summer and winter.
INTENSE_FROM_C = 3.0
STRONG_FROM_C = 15.0
SMOOTH_PIXELS = 2  # the single coldest pixel flickers; this looks at the coldest few kilometres
SAME_TOP_C = 3.0  # a storm can have several tops: these are as cold as the coldest, for practical purposes
# Where the lightning of a cell crowds, see "Where the point is" in the README: how far the flashes around a
# place count, how far they set its centre, and how far apart and how large another crowd has to be.
CROWD_KM = 15.0
CROWD_CENTRE_KM = 20.0
CROWD_APART_KM = 30.0
CROWD_SHARE = 0.5
CROWD_MIN = 5  # with fewer flashes together the place says nothing
FLASH_KM = 20.0  # a storm grows at its edge, where its cloud is not cold yet and is not part of the cell
AIRPORT_KM = 30.0  # an airport this close to the edge of a cell is near it
AREA_PIXELS = 14  # about 35 km between the points that cover a cell
MIN_PIXELS = 25  # smaller areas flicker: on 2026-12-22 half of them were lost within 30 min
# A large cloud can hold several storms: each area colder than this and at least this large is one.
CORE_C = -65.0
CORE_KM2 = 1000
# An active core is where flashes crowd together: 8 or more every 100 km2 in 10 minutes, once smoothed.
# A small spot needs many more. The cold tells less: the anvil of an old storm is as cold as a new one.
ACTIVE_PER_KM2 = 0.08
ACTIVE_PIXELS = 3  # some 8 km, the size of a pixel of the lightning mapper: wider, the line left the cloud
NO_CLOUD_C = (-35.0, -25.0)  # where the cloud ends: the lines fade out between these, and do not leave it
MIN_LINE = 24  # points of a line around some 15 km: a smaller one comes and goes


@dataclass(frozen=True)
class Cell:
    level: str
    lat: float  # centre of the cold area: steady, so the speed comes from it
    lon: float
    area_km2: int
    top_c: float
    peaks: tuple[tuple[float, float], ...] = ()  # where its highest tops are, coldest first
    flashes: int | None = None  # in the 10 minutes of the image; None without lightning data
    airports: tuple[str, ...] = ()  # codes of those near it
    area: tuple[tuple[float, float], ...] = ()  # points that cover its cloud, so that the page can be touched
    height_km: float | None = None  # of its highest top above the sea; None without that data
    tropopause_c: float | None = None  # over its highest top
    at_sea: bool = False  # it is not published
    crowds: tuple[tuple[float, float], ...] = ()  # where its flashes crowd together, the largest crowd first


def _level(top_c: float, tropopause_c: float, flashes: int | None) -> str:
    """Without any flash it is never more than moderate: in Patagonia, and in winter, high clouds that are not
    storms reach the tropopause every day. None means that there is no lightning data."""
    if flashes == 0 or top_c > tropopause_c + STRONG_FROM_C:
        return "moderate"
    return "intense" if top_c <= tropopause_c + INTENSE_FROM_C else "strong"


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
    crowding *= np.interp(np.nan_to_num(image.top_c, nan=NO_CLOUD_C[0]), NO_CLOUD_C, (1, 0))
    found = []
    for line in contourpy.contour_generator(z=crowding).lines(ACTIVE_PER_KM2):
        if len(line) < MIN_LINE or (line[0] != line[-1]).any():  # small, or cut by the edge of the image
            continue
        cols, rows = np.concatenate([line[:-1:3], line[:1]]).T  # a third of the points draws the same line
        lat, lon = _to_latlon(image, rows, cols)
        if coast.at_sea(lat, lon).all():
            continue
        found.append([(round(float(x), 2), round(float(y), 2)) for x, y in zip(lon, lat, strict=True)])
    return found


def _owners(image: goes.Image, labels: np.ndarray, ids: list[int], flashes: np.ndarray) -> np.ndarray:
    """The label of each flash: that of the nearest cell, if it is close enough, or 0."""
    rows, cols = _pixels_of(image, flashes)
    nearest = ndimage.distance_transform_edt(
        ~np.isin(labels, ids), return_distances=False, return_indices=True
    )
    near_rows, near_cols = nearest[:, rows, cols]
    lat, lon = _to_latlon(image, near_rows, near_cols)
    east = (lon - flashes[:, 1]) * np.cos(np.radians(lat))
    close = np.hypot(lat - flashes[:, 0], east) * 111.2 <= FLASH_KM
    return np.where(close, labels[near_rows, near_cols], 0)


def _crowds(flashes: np.ndarray) -> tuple[tuple[float, float], ...]:
    """The places on land where the flashes of a cell crowd together, the largest crowd first."""
    if len(flashes) < CROWD_MIN:
        return ()
    flat = flashes * (111.2, 111.2 * np.cos(np.radians(flashes[:, 0].mean())))  # in km
    tree = cKDTree(flat)
    around = tree.query_ball_point(flat, CROWD_KM, return_length=True)
    least = max(CROWD_MIN, CROWD_SHARE * around.max())
    free, found = np.ones(len(flat), dtype=bool), []
    while (free & (around >= least)).any():
        densest = int(np.argmax(np.where(free, around, 0)))
        centre = flashes[tree.query_ball_point(flat[densest], CROWD_CENTRE_KM)].mean(axis=0)
        found.append(tuple(round(float(degrees), 3) for degrees in centre))
        free &= np.hypot(*(flat - flat[densest]).T) > CROWD_APART_KM
    return tuple(place for place in found if not coast.at_sea(*np.atleast_2d(place).T).all())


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
    tropopause_c: np.ndarray | None = None,
) -> list[Cell]:
    """Cells of one image, largest first. Those at sea are only marked: their flashes are not loose ones.

    `flashes` has the latitude and longitude of each one, and `places` those of each airport by its code.
    `heights` are the metres above the sea of the cloud at each pixel of the image, and `tropopause_c` the
    field of `tropopause.read`; without it, the usual tropopause of the month sets the levels.
    """
    cold = image.top_c < CELL_C  # NaN compares as False
    labels, count = ndimage.label(cold)
    if not count:
        return []
    sizes = np.bincount(labels.ravel())
    ids = [i for i in range(1, count + 1) if sizes[i] >= MIN_PIXELS]
    pixel_km2 = _pixel_area_km2(image)
    labels, ids, inner = _split(image, labels, ids, pixel_km2)
    seen = np.where(inner, labels, 0)  # only what places a cell counts: its cloud may go on out of the image
    cut = {*seen[0], *seen[-1], *seen[:, 0], *seen[:, -1]}  # their real centre is unknown
    ids = [i for i in ids if i not in cut]
    if not ids:
        return []
    areas = ndimage.sum(pixel_km2, labels, ids)
    tops = ndimage.minimum(image.top_c, labels, ids)
    rows, cols = zip(*ndimage.center_of_mass(inner, labels, ids), strict=True)
    lats, lons = _to_latlon(image, rows, cols)
    peaks = _peaks(image, labels)
    near = _airports(image, labels, ids, places or {})
    points = _areas(image, labels)
    owners = None if flashes is None else _owners(image, labels, ids, flashes)
    highest = np.zeros(len(ids)) if heights is None else ndimage.maximum(np.nan_to_num(heights), labels, ids)
    found = []
    for i, top, lat, lon, area, metres in zip(ids, tops, lats, lons, areas, highest, strict=True):
        centre, top = (round(float(lat), 3), round(float(lon), 3)), round(float(top), 1)
        places_of = [*peaks.get(i, ()), centre]
        ceiling = tropopause.at(*places_of[0], image.utc, tropopause_c)
        own = None if owners is None else flashes[owners == i]
        count = None if own is None else len(own)
        cell = Cell(
            _level(top, ceiling, count),
            *centre,
            round(float(area)),
            top,
            peaks.get(i, ()),
            None if count is None else _flashes_of(count, float(lat)),
            tuple(near.get(i, ())),
            tuple(points.get(i, ())) or ((round(float(lat), 2), round(float(lon), 2)),),
            round(float(metres) / 1000, 1) or None,
            round(ceiling, 1),
            bool(coast.at_sea(*zip(*places_of, strict=True)).all()),
            () if own is None else _crowds(own),
        )
        found.append(cell)
    found = [c for c in found if goes.SOUTH <= c.lat <= goes.NORTH and goes.WEST <= c.lon <= goes.EAST]
    return sorted(found, key=lambda c: -c.area_km2)
