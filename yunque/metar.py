"""What the airports of Argentina observe (METAR) and expect (TAF), from NOAA's Aviation Weather Center."""

import json
import logging
import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from itertools import pairwise

from yunque import goes
from yunque.tracks import iso

log = logging.getLogger("yunque")

API = "https://aviationweather.gov/api/data"
KNOT_KMH = 1.852
HISTORY_HOURS = 3  # enough for the report before the last one, also where there is one every two hours

# A weak wind changes direction by itself, so a turn needs both.
TURN_DEG = 60
TURN_KT = 8  # 15 km/h
TURN_RECENT = timedelta(hours=1)
AHEAD = timedelta(hours=12)  # of the forecast: an evening tells the storms of its night

LOW_M = 5000  # with less than this a report tells mist, and pilots cannot fly by sight
MILE_M = 1609.34
VIEW_RECENT = timedelta(minutes=90)  # most airports report once an hour, and fog may lift
OBSCURED = {"FG": "fog", "BR": "mist", "FU": "smoke", "HZ": "haze", "DU|SA|VA": "dust"}

# ponytail: a fixed list, those that sent a report on 2026-12-22; a new airport has to be added here.
NAMES = {
    "SAAC": "Concordia",
    "SAAG": "Gualeguaychú",
    "SAAP": "Paraná",
    "SAAR": "Rosario",
    "SAAV": "Santa Fe",
    "SABE": "Buenos Aires, Aeroparque",
    "SACO": "Córdoba",
    "SADF": "San Fernando",
    "SADJ": "Mariano Moreno",
    "SADL": "La Plata",
    "SADM": "Morón",
    "SADP": "El Palomar",
    "SAEZ": "Buenos Aires, Ezeiza",
    "SAME": "Mendoza",
    "SAMM": "Malargüe",
    "SAMR": "San Rafael",
    "SANC": "Catamarca",
    "SANE": "Santiago del Estero",
    "SANL": "La Rioja",
    "SANR": "Termas de Río Hondo",
    "SANT": "Tucumán",
    "SANU": "San Juan",
    "SAOC": "Río Cuarto",
    "SAOR": "Villa Reynolds",
    "SAOS": "Valle del Conlara",
    "SAOU": "San Luis",
    "SARC": "Corrientes",
    "SARE": "Resistencia",
    "SARF": "Formosa",
    "SARI": "Puerto Iguazú",
    "SARL": "Paso de los Libres",
    "SARP": "Posadas",
    "SASA": "Salta",
    "SASJ": "Jujuy",
    "SATR": "Reconquista",
    "SAVC": "Comodoro Rivadavia",
    "SAVE": "Esquel",
    "SAVT": "Trelew",
    "SAVV": "Viedma",
    "SAVY": "Puerto Madryn",
    "SAWC": "El Calafate",
    "SAWE": "Río Grande",
    "SAWG": "Río Gallegos",
    "SAWH": "Ushuaia",
    "SAZB": "Bahía Blanca",
    "SAZG": "General Pico",
    "SAZM": "Mar del Plata",
    "SAZN": "Neuquén",
    "SAZR": "Santa Rosa",
    "SAZS": "Bariloche",
    "SAZT": "Tandil",
    "SAZY": "San Martín de los Andes",
}
KINDS = {"FM": "from", "BECMG": "becoming", "TEMPO": "sometimes", "PROB": "chance"}


def _utc(seconds: int) -> datetime:
    return datetime.fromtimestamp(seconds, UTC)


def _direction(entry: dict) -> int | None:
    """Where the wind comes from; None when it is variable or calm."""
    return entry["wdir"] if isinstance(entry.get("wdir"), int) and entry.get("wspd") else None


def _wind(entry: dict) -> dict | None:
    if entry.get("wspd") is None:
        return None
    gust = entry.get("wgst")
    return {
        "deg": _direction(entry),
        "kmh": round(entry["wspd"] * KNOT_KMH),
        "gust_kmh": None if gust is None else round(gust * KNOT_KMH),
    }


def _sky(weather: str | None) -> dict:
    """Storm, rain and hail of the present weather codes, such as "-TSGR -TSRA"."""
    groups = (weather or "").split()
    here = [g for g in groups if not g.startswith("VC")]
    rain = [g for g in here if re.search("RA|DZ", g)]
    storm = "here" if any("TS" in g for g in here) else "near" if "VCTS" in groups else None
    strength = None
    if rain:
        light = all(g.startswith("-") for g in rain)
        strength = "heavy" if any(g.startswith("+") for g in rain) else "light" if light else "moderate"
    return {"storm": storm, "rain": strength, "hail": any(re.search("GR|GS", g) for g in here)}


def _view(report: dict, now: datetime) -> dict | None:
    """How far one can see and what hides the rest, only with fog, mist or a low visibility."""
    if now - _utc(report["obsTime"]) > VIEW_RECENT:
        return None
    here = [g for g in (report.get("wxString") or "").split() if not g.startswith("VC")]
    cause = next((name for code, name in OBSCURED.items() if any(re.search(code, g) for g in here)), None)
    if cause == "fog" and all(re.search("MI|BC|PR", g) for g in here if "FG" in g):
        cause = "patches"  # shallow, or only over a part of the airport
    miles = report.get("visib")  # a text such as "6+" when it is good
    metres = round(miles * MILE_M / 50) * 50 if isinstance(miles, int | float) else None
    low = metres is not None and metres < LOW_M
    return {"cause": cause, "m": metres} if low or cause in ("fog", "patches", "mist") else None


def _turn(reports: list[dict], now: datetime) -> dict | None:
    """The latest wind turn between two reports in a row, if it is recent."""
    for before, after in reversed(list(pairwise(reports))):
        if now - _utc(after["obsTime"]) > TURN_RECENT:
            return None
        start, end = _direction(before), _direction(after)
        if start is None or end is None or max(before["wspd"], after["wspd"]) < TURN_KT:
            continue
        if abs((end - start + 180) % 360 - 180) >= TURN_DEG:
            return {
                "from_deg": start,
                "to_deg": end,
                "from_utc": iso(_utc(before["obsTime"])),
                "to_utc": iso(_utc(after["obsTime"])),
            }
    return None


def _changes(periods: list[dict], now: datetime) -> list[dict]:
    """The changes of wind, storm, rain or hail that the forecast has for the next hours."""
    wind, sky = _wind(periods[0]), _sky(periods[0].get("wxString"))
    changes = []
    for period in periods[1:]:
        kind = "chance" if period.get("probability") else KINDS[period["fcstChange"]]
        # The source fills what the text does not mention with what was there before.
        new_wind, new_sky = _wind(period), _sky(period.get("wxString"))
        same_wind = new_wind is None or new_wind == wind
        if kind in ("from", "becoming"):
            wind, old_sky, sky = new_wind or wind, sky, new_sky
        else:
            old_sky = sky
        start = _utc(period["timeFrom"])
        end = _utc((kind == "becoming" and period.get("timeBec")) or period["timeTo"])
        if (same_wind and new_sky == old_sky) or start > now + AHEAD or end <= now:
            continue
        change = {
            "kind": kind,
            "from_utc": iso(start),
            "to_utc": iso(end),
            "wind": None if same_wind else new_wind,
            "sky": new_sky,
        }
        changes.append({**change, "percent": period["probability"]} if kind == "chance" else change)
    return changes


def _expects_storm(periods: list[dict], now: datetime) -> bool:
    return any(
        _sky(p.get("wxString"))["storm"] and _utc(p["timeFrom"]) <= now + AHEAD and _utc(p["timeTo"]) > now
        for p in periods
    )


def _forecast(text: str, periods: list[dict], now: datetime) -> dict | None:
    """None when all its hours have passed: it cannot say that no storm is expected."""
    if max(_utc(p["timeTo"]) for p in periods) <= now:
        return None
    return {"raw": text, "changes": _changes(periods, now), "storm": _expects_storm(periods, now)}


def _each(
    name: str, groups: dict[str, list[dict]], read: Callable[[list[dict]], dict | None]
) -> dict[str, dict | None]:
    """What each airport says. One that cannot be read is left out, and the rest go on."""
    found = {}
    for code, entries in sorted(groups.items()):
        try:
            found[code] = read(entries)
        except (ValueError, KeyError, TypeError, IndexError) as error:
            log.warning("%s of %s not understood: %r", name, code, error)
    return found


def _by_code(answer: bytes) -> dict[str, list[dict]]:
    groups: dict[str, list[dict]] = {}
    for entry in json.loads(answer):
        if entry["icaoId"] in NAMES:
            groups.setdefault(entry["icaoId"], []).append(entry)
    return groups


def _forecasts(now: datetime, fetch: Callable[[str], bytes]) -> dict[str, dict | None]:
    try:
        groups = _by_code(fetch(f"{API}/taf?ids={','.join(NAMES)}&format=json"))
    except (goes.SatelliteError, ValueError, KeyError, TypeError) as error:
        log.warning("no airport forecasts: %s", error)
        return {}
    return _each("forecast", groups, lambda f: _forecast(f[-1]["rawTAF"], f[-1]["fcsts"], now))


def _airport(reports: list[dict], now: datetime) -> dict:
    reports = sorted(reports, key=lambda r: r["obsTime"])
    last = reports[-1]
    return {
        "code": last["icaoId"],
        "name": NAMES[last["icaoId"]],
        "lat": last["lat"],
        "lon": last["lon"],
        "utc": iso(_utc(last["obsTime"])),
        "wind": _wind(last),
        "sky": _sky(last.get("wxString")),
        "view": _view(last, now),
        "raw": last["rawOb"],
        "turn": _turn(reports, now),
    }


def airports(now: datetime, fetch: Callable[[str], bytes] = goes.fetch) -> list[dict] | None:
    """The latest report of each airport, its last wind turn and its forecast; None when the source fails."""
    try:
        groups = _by_code(fetch(f"{API}/metar?ids={','.join(NAMES)}&hours={HISTORY_HOURS}&format=json"))
    except (goes.SatelliteError, ValueError, KeyError, TypeError) as error:
        log.warning("no airport reports: %s", error)
        return None
    found = _each("report", groups, lambda reports: _airport(reports, now))
    if groups and not found:
        return None  # none can be read: the source changed
    forecasts = _forecasts(now, fetch) if found else {}
    return [{**airport, "taf": forecasts.get(code)} for code, airport in found.items()]
