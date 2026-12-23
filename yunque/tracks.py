"""Follows each cell from one image to the next: direction, speed and trend."""

import math
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta
from itertools import pairwise
from statistics import median

from yunque.cells import Cell

EARTH_KM = 6371.0
GATE_KM = 15.0  # a centre can jump this much because the shape of the cell changed
GATE_KMH = 90.0  # plus this much for each hour between images
MAX_GAP = timedelta(minutes=40)  # after a longer gap the cells start again
TREND_WINDOW = timedelta(minutes=30)
SPEED_WINDOW = timedelta(minutes=60)
KEEP = timedelta(minutes=120)  # the path, for every picture the page can show
TREND_C = 2.0


@dataclass(frozen=True)
class Point:
    utc: datetime
    lat: float
    lon: float
    top_c: float


@dataclass(frozen=True)
class Track:
    id: str
    cell: Cell
    points: tuple[Point, ...]
    speed_kmh: int | float | None = None
    bearing_deg: int | float | None = None
    trend: str | None = None


@dataclass(frozen=True)
class State:
    utc: datetime | None
    next_id: int
    tracks: tuple[Track, ...]


EMPTY = State(utc=None, next_id=1, tracks=())


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = (
        math.sin((p2 - p1) / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * EARTH_KM * math.asin(math.sqrt(h))


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Direction of travel from the first point to the second, clockwise from north."""
    p1, p2, dlon = math.radians(lat1), math.radians(lat2), math.radians(lon2 - lon1)
    east = math.sin(dlon) * math.cos(p2)
    north = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dlon)
    return math.degrees(math.atan2(east, north)) % 360


def move(lat: float, lon: float, bearing: float, km: float) -> tuple[float, float]:
    """Point reached after travelling km from (lat, lon)."""
    p1, b, d = math.radians(lat), math.radians(bearing), km / EARTH_KM
    p2 = math.asin(math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * math.cos(b))
    dlon = math.atan2(math.sin(b) * math.sin(d) * math.cos(p1), math.cos(d) - math.sin(p1) * math.sin(p2))
    return math.degrees(p2), lon + math.degrees(dlon)


def _match(previous: tuple[Track, ...], found: list[Cell], gate_km: float) -> dict[int, Track]:
    """Closest pairs first; each track and each cell is used once."""
    pairs = sorted(
        (distance_km(t.cell.lat, t.cell.lon, c.lat, c.lon), t.id, i)
        for t in previous
        for i, c in enumerate(found)
    )
    by_id = {t.id: t for t in previous}
    matches: dict[int, Track] = {}
    used: set[str] = set()
    for km, track_id, i in pairs:
        if km > gate_km:
            break
        if i not in matches and track_id not in used:
            matches[i] = by_id[track_id]
            used.add(track_id)
    return matches


def _trend(change_c: float) -> str:
    if change_c <= -TREND_C:
        return "cooling"
    return "warming" if change_c >= TREND_C else "steady"


def _velocity(points: tuple[Point, ...]) -> tuple[float, float]:
    """Speed and bearing from the median of the steps between images.

    When cells merge or split the centre jumps without any real movement. The median ignores that step;
    the distance from the first point to the last one would turn the arrow.
    """
    east, north = [], []
    for a, b in pairwise(points):
        kmh = distance_km(a.lat, a.lon, b.lat, b.lon) / ((b.utc - a.utc) / timedelta(hours=1))
        angle = math.radians(bearing_deg(a.lat, a.lon, b.lat, b.lon))
        east.append(kmh * math.sin(angle))
        north.append(kmh * math.cos(angle))
    e, n = median(east), median(north)
    return math.hypot(e, n), math.degrees(math.atan2(e, n)) % 360


def _continue(track: Track, cell: Cell, utc: datetime) -> Track:
    points = tuple(p for p in track.points if utc - p.utc <= KEEP) + (
        Point(utc, cell.lat, cell.lon, cell.top_c),
    )
    first = next(p for p in points if utc - p.utc <= TREND_WINDOW or p is points[-2])
    speed, bearing = _velocity(tuple(p for p in points if utc - p.utc <= SPEED_WINDOW))
    return Track(
        id=track.id,
        cell=cell,
        points=points,
        speed_kmh=round(speed, 1),
        bearing_deg=round(bearing, 1),
        trend=_trend(cell.top_c - first.top_c),
    )


def update(state: State, found: list[Cell], utc: datetime) -> State:
    """State after a new image. An image that is not newer than the last one changes nothing."""
    if state.utc is not None and utc <= state.utc:
        return state
    gap = utc - state.utc if state.utc else timedelta(0)
    gate_km = GATE_KM + GATE_KMH * (gap / timedelta(hours=1))
    matches = _match(state.tracks, found, gate_km) if gap <= MAX_GAP else {}
    next_id, tracks = state.next_id, []
    for i, cell in enumerate(found):
        if i in matches:
            tracks.append(_continue(matches[i], cell, utc))
        else:
            tracks.append(Track(f"c{next_id:04d}", cell, (Point(utc, cell.lat, cell.lon, cell.top_c),)))
            next_id += 1
    return State(utc, next_id, tuple(tracks))


def iso(utc: datetime) -> str:
    return utc.strftime("%Y-%m-%dT%H:%M:%SZ")


def to_json(state: State) -> dict:
    return {
        "image_utc": iso(state.utc) if state.utc else None,
        "next_id": state.next_id,
        "cells": [
            {
                "id": t.id,
                **asdict(t.cell),
                "trend": t.trend,
                "bearing_deg": t.bearing_deg,
                "speed_kmh": t.speed_kmh,
                "track": [[iso(p.utc), p.lat, p.lon, p.top_c] for p in t.points],
            }
            for t in state.tracks
        ],
    }


def from_json(data: dict) -> State:
    tracks = tuple(
        Track(
            id=c["id"],
            cell=Cell(c["level"], c["lat"], c["lon"], c["area_km2"], c["top_c"]),
            points=tuple(Point(datetime.fromisoformat(u), lat, lon, top) for u, lat, lon, top in c["track"]),
            speed_kmh=c["speed_kmh"],
            bearing_deg=c["bearing_deg"],
            trend=c["trend"],
        )
        for c in data["cells"]
    )
    utc = datetime.fromisoformat(data["image_utc"]) if data["image_utc"] else None
    return State(utc, data["next_id"], tracks)
