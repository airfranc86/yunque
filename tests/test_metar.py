"""Airport reports and forecasts, with real texts of 2026-12-23."""

import json
from datetime import UTC, datetime

import pytest

from yunque import goes, metar

NOW = datetime(2026, 12, 23, 3, 40, tzinfo=UTC)


def report(clock, wdir=140, kt=8, gust=None, wx=None, code="SAAV", miles="6+"):
    hour, minute = map(int, clock.split(":"))
    return {
        "icaoId": code,
        "obsTime": int(datetime(2026, 12, 23, hour, minute, tzinfo=UTC).timestamp()),
        "wdir": wdir,
        "wspd": kt,
        "wgst": gust,
        "wxString": wx,
        "visib": miles,
        "rawOb": f"METAR {code} 23{hour:02}{minute:02}Z",
        "lat": -31.712,
        "lon": -60.812,
    }


def period(start, end, change=None, becomes=None, wdir=None, kt=None, wx=None, percent=None):
    at = lambda hour: hour and int(datetime(2026, 12, 23, hour, tzinfo=UTC).timestamp())  # noqa: E731
    return {
        "timeFrom": at(start),
        "timeTo": at(end),
        "timeBec": at(becomes),
        "fcstChange": change,
        "probability": percent,
        "wdir": wdir,
        "wspd": kt,
        "wgst": None,
        "wxString": wx,
    }


def observe(reports, forecasts=()):
    def fetch(url):
        answer = forecasts if "/taf?" in url else reports
        if isinstance(answer, Exception):
            raise answer
        return json.dumps(answer).encode()

    return metar.airports(NOW, fetch)


def one(*reports, forecasts=()):
    (airport,) = observe(list(reports), forecasts)
    return airport


def taf(*periods):
    return [{"icaoId": "SAAV", "rawTAF": "TAF SAAV", "fcsts": list(periods)}]


def test_the_squall_of_santa_fe():
    airport = one(report("03:35", 270, 30, 40, "+TSRA"), report("03:00", 140, 8, wx="-TSRA"))
    assert (airport["code"], airport["name"]) == ("SAAV", "Santa Fe")
    assert (airport["lat"], airport["lon"]) == (-31.712, -60.812)
    assert airport["utc"] == "2026-12-23T03:35:00Z"
    assert airport["wind"] == {"deg": 270, "kmh": 56, "gust_kmh": 74}
    assert airport["sky"] == {"storm": "here", "rain": "heavy", "hail": False}
    assert airport["raw"] == "METAR SAAV 230335Z"
    assert airport["turn"] == {
        "from_deg": 140,
        "to_deg": 270,
        "from_utc": "2026-12-23T03:00:00Z",
        "to_utc": "2026-12-23T03:35:00Z",
    }
    assert airport["taf"] is None


@pytest.mark.parametrize(
    ("before", "now"),
    [
        ((140, 8), (190, 20)),  # 50 degrees
        ((140, 7), (270, 7)),  # weak wind changes direction by itself
        (("VRB", 8), (270, 20)),
        ((0, 0), (270, 20)),  # calm has no direction
    ],
)
def test_changes_that_are_not_a_turn(before, now):
    assert one(report("03:00", *before), report("03:35", *now))["turn"] is None


def test_a_turn_is_measured_through_north():
    assert one(report("03:00", 330, 10), report("03:35", 40, 10))["turn"]["to_deg"] == 40
    assert one(report("03:00", 350, 10), report("03:35", 20, 10))["turn"] is None


def test_a_turn_stays_for_an_hour_after_later_reports():
    later = one(report("02:50", 140, 10), report("03:00", 270, 10), report("03:35", 280, 10))
    assert later["turn"]["to_utc"] == "2026-12-23T03:00:00Z"
    old = one(report("02:00", 140, 10), report("02:30", 270, 10), report("03:35", 280, 10))
    assert old["turn"] is None


@pytest.mark.parametrize(
    ("wx", "storm", "rain", "hail"),
    [
        (None, None, None, False),
        ("BR", None, None, False),
        ("VCTS", "near", None, False),
        ("VCSH", None, None, False),
        ("TS", "here", None, False),
        ("-DZ BR", None, "light", False),
        ("RA", None, "moderate", False),
        ("-SHRA", None, "light", False),
        ("-TSGR -TSRA", "here", "light", True),
        ("SHGS", None, None, True),
        ("SHSN", None, None, False),
    ],
)
def test_what_the_sky_is_doing(wx, storm, rain, hail):
    assert one(report("03:35", wx=wx))["sky"] == {"storm": storm, "rain": rain, "hail": hail}


@pytest.mark.parametrize(
    ("wx", "miles", "view"),
    [
        (None, "6+", None),
        ("DZ BR", 1.24, {"cause": "mist", "m": 2000}),  # Córdoba, 2026-12-23 09:00 UTC
        ("-RA BR", 3.11, {"cause": "mist", "m": 5000}),
        ("TSRA", 1.86, {"cause": None, "m": 3000}),
        ("RA", 3.73, None),
        ("+DZ FG", 0.22, {"cause": "fog", "m": 350}),
        ("BCFG", "6+", {"cause": "patches", "m": None}),
        ("VCFG", "6+", None),
        ("HZ", 3.73, None),
        ("FU", 1.86, {"cause": "smoke", "m": 3000}),
        ("BR", None, {"cause": "mist", "m": None}),
    ],
)
def test_fog_mist_and_low_visibility(wx, miles, view):
    assert one(report("03:35", wx=wx, miles=miles))["view"] == view


def test_an_old_report_does_not_tell_the_visibility_of_now():
    assert one(report("02:15", wx="FG", miles=0.1))["view"]
    assert one(report("02:05", wx="FG", miles=0.1))["view"] is None


def test_wind_without_direction_and_without_wind():
    assert one(report("03:35", "VRB", 3))["wind"] == {"deg": None, "kmh": 6, "gust_kmh": None}
    assert one(report("03:35", None, None))["wind"] is None


def test_the_forecast_keeps_only_the_changes_of_the_next_twelve_hours():
    airport = one(
        report("03:35"),
        forecasts=taf(
            period(3, 8, wdir=140, kt=10, wx="-TSRA"),
            period(3, 8, "TEMPO", wdir=200, kt=15, wx="TSRA"),
            period(8, 9, "BECMG", becomes=9, wdir=140, kt=10, wx="DZ RA"),
            period(9, 20, "BECMG", becomes=10, wdir=70, kt=10, wx="NSW"),
            period(16, 18, "PROB", percent=30, wx="TSRA"),
        ),
    )
    changes = airport["taf"]["changes"]
    assert airport["taf"]["raw"] == "TAF SAAV"
    assert [c["kind"] for c in changes] == ["sometimes", "becoming", "becoming"]
    assert changes[0]["wind"]["deg"] == 200
    assert changes[1]["wind"] is None  # the source repeats the wind of before when the text has none
    assert changes[2] == {
        "kind": "becoming",
        "from_utc": "2026-12-23T09:00:00Z",
        "to_utc": "2026-12-23T10:00:00Z",
        "wind": {"deg": 70, "kmh": 19, "gust_kmh": None},
        "sky": {"storm": None, "rain": None, "hail": False},
    }


@pytest.mark.parametrize(
    ("periods", "storm"),
    [
        ([period(3, 9, wx="TSRA")], True),  # already in the first part, which is not a change
        ([period(3, 23, wx="RA"), period(14, 18, "TEMPO", wx="+TSRA")], True),
        ([period(3, 23, wx="RA"), period(16, 18, "TEMPO", wx="+TSRA")], False),  # more than 12 hours ahead
        ([period(1, 3, wx="TSRA"), period(3, 23, "FM", wx="RA")], False),  # it is over
        ([period(3, 23, wx="VCTS")], True),
    ],
)
def test_a_storm_expected_in_the_next_twelve_hours(periods, storm):
    assert one(report("03:35"), forecasts=taf(*periods))["taf"]["storm"] is storm


def test_a_change_at_a_time_and_a_possible_one():
    airport = one(
        report("03:35"),
        forecasts=taf(
            period(3, 5, wdir=140, kt=10),
            period(5, 20, "FM", wdir=270, kt=20),
            period(6, 8, "PROB", percent=30, wx="TSRA"),
        ),
    )
    first, second = airport["taf"]["changes"]
    assert (first["kind"], first["from_utc"], "percent" in first) == ("from", "2026-12-23T05:00:00Z", False)
    assert (second["kind"], second["percent"], second["wind"]) == ("chance", 30, None)


def test_changes_that_say_nothing_about_wind_or_storm_are_left_out():
    same = taf(period(3, 8, wdir=140, kt=10), period(5, 8, "BECMG", becomes=6, wdir=140, kt=10))
    assert one(report("03:35"), forecasts=same)["taf"]["changes"] == []


def test_without_forecasts_the_reports_go_on():
    assert one(report("03:35"), forecasts=goes.SatelliteError("down"))["taf"] is None


@pytest.mark.parametrize("answer", [goes.SatelliteError("down"), {"error": "x"}, [{"icaoId": "SAAV"}]])
def test_without_reports_there_is_no_airport_data(answer):
    assert observe(answer) is None


def test_airports_that_are_not_in_the_list_are_ignored():
    assert observe([report("03:35", code="SUMU")]) == []


def test_a_report_that_cannot_be_read_only_costs_its_airport(caplog):
    broken = {key: value for key, value in report("03:00", code="SACO").items() if key != "rawOb"}
    assert [a["code"] for a in observe([broken, report("03:00")])] == ["SAAV"]
    assert "SACO" in caplog.text


def test_a_forecast_that_cannot_be_read_only_costs_its_airport(caplog):
    broken = {"icaoId": "SACO", "rawTAF": "TAF SACO", "fcsts": [period(1, 23), period(4, 6, change="NEW")]}
    airports = observe(
        [report("03:00"), report("03:00", code="SACO")], [broken, *taf(period(1, 23, wdir=90, kt=5))]
    )
    assert {a["code"]: a["taf"] and a["taf"]["raw"] for a in airports} == {"SAAV": "TAF SAAV", "SACO": None}
    assert "SACO" in caplog.text


def test_a_forecast_whose_hours_have_all_passed_is_no_forecast():
    assert one(report("03:35"), forecasts=taf(period(0, 2), period(2, 3, "FM", wx="TSRA")))["taf"] is None
    assert one(report("03:35"), forecasts=taf(period(0, 6)))["taf"] is not None
