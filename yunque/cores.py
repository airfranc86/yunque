"""Follows each active core from one image to the next, to tell where its lightning is going."""

import math
from dataclasses import dataclass
from datetime import datetime, timedelta

from yunque import tracks

GATE_KMH = 150.0  # how far from its place a core can be found; lines join and part, so their middle jumps
MISSING = timedelta(minutes=20)  # a core can lose its line in one image and have it again in the next
# The cell under a core is the one of the page: TOUCH_KM, STILL_KMH and DOUBTFUL_KMH of site/geo.js.
CELL_KM = 30.0
STILL_KMH = 5.0
DOUBTFUL_KMH = 100.0

Motion = tuple[float, float]  # kilometres per hour to the east and to the north


@dataclass(frozen=True)
class Core:
    path: tuple[tuple[datetime, tuple[float, float]], ...]  # the middle of its line in each image
    motion: Motion | None = None


def _middle(line: list[tuple[float, float]]) -> tuple[float, float]:
    lons, lats = zip(*line, strict=True)
    return round(sum(lats) / len(lats), 3), round(sum(lons) / len(lons), 3)


def polar(motion: Motion) -> tuple[float, float]:
    """Speed and bearing."""
    return math.hypot(*motion), math.degrees(math.atan2(*motion)) % 360


def _east_north(speed_kmh: float, bearing_deg: float) -> Motion:
    angle = math.radians(bearing_deg)
    return speed_kmh * math.sin(angle), speed_kmh * math.cos(angle)


def _of_cell(place: tuple[float, float], state: tracks.State) -> Motion | None:
    """The motion of the cell under a core, if its arrow can be trusted."""
    near = [
        (min(tracks.distance_km(*place, *p) for p in t.cell.area), t.id, t)
        for t in state.tracks
        if t.cell.area
    ]
    km, _, track = min(near, default=(CELL_KM, "", None))
    if km >= CELL_KM or track.speed_kmh is None or track.speed_kmh < STILL_KMH:
        return None
    if track.cell.flashes == 0 and track.speed_kmh > DOUBTFUL_KMH:
        return None
    return _east_north(track.speed_kmh, track.bearing_deg)


def _motion(path: tuple, cell: Motion | None) -> Motion | None:
    """Halfway between the core and its cell, or the one that is known. See "Active cores" in the README."""
    recent = [p for p in path if path[-1][0] - p[0] <= tracks.SPEED_WINDOW]
    own = tracks._median_step(recent) if len(recent) >= tracks.SPEED_POINTS else None
    if own and cell:
        return (own[0] + cell[0]) / 2, (own[1] + cell[1]) / 2
    return own or cell


def update(previous: tuple[Core, ...], lines: list, state: tracks.State) -> tuple[Core, ...]:
    """The cores of a new image, in the order of its lines, and after them those that may come back."""
    utc = state.utc
    previous = [core for core in previous if timedelta(0) < utc - core.path[-1][0] <= MISSING]
    places = [_middle(line) for line in lines]
    pairs = []
    for k, core in enumerate(previous):
        last, place = core.path[-1]
        hours = (utc - last) / timedelta(hours=1)
        speed, bearing = polar(core.motion or (0.0, 0.0))
        expected = tracks.move(*place, bearing, speed * hours)
        away = [(tracks.distance_km(*expected, *p), k, i) for i, p in enumerate(places)]
        pairs += [pair for pair in away if pair[0] <= GATE_KMH * hours]
    paths: dict[int, tuple] = {}
    used: set[int] = set()
    for _, k, i in sorted(pairs):
        if k not in used and i not in paths:
            used.add(k)
            paths[i] = previous[k].path
    found = []
    for i, place in enumerate(places):
        path = (*(p for p in paths.get(i, ()) if utc - p[0] <= tracks.SPEED_WINDOW), (utc, place))
        found.append(Core(path, _motion(path, _of_cell(place, state))))
    return (*found, *(core for k, core in enumerate(previous) if k not in used))


def to_json(cores: tuple[Core, ...]) -> list[dict]:
    found = []
    for core in cores:
        speed, bearing = polar(core.motion) if core.motion else (None, None)
        found.append(
            {
                "speed_kmh": None if speed is None else round(speed, 1),
                "bearing_deg": None if bearing is None else round(bearing, 1) % 360,
                "path": [[tracks.iso(utc), lat, lon] for utc, (lat, lon) in core.path],
            }
        )
    return found


def from_json(data: list[dict]) -> tuple[Core, ...]:
    return tuple(
        Core(
            tuple((datetime.fromisoformat(utc), (lat, lon)) for utc, lat, lon in core["path"]),
            None if core["speed_kmh"] is None else _east_north(core["speed_kmh"], core["bearing_deg"]),
        )
        for core in data
    )
