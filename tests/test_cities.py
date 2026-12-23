"""Which places of GeoNames go to the map."""

import json
from pathlib import Path

from scripts import cities


def row(name, lat, lon, kind="PPL", country="AR", people=5000, province="05"):
    fields = [""] * 19
    fields[1], fields[4], fields[5], fields[7] = name, str(lat), str(lon), kind
    fields[8], fields[10], fields[14] = country, province, str(people)
    return "\t".join(fields)


def names(*rows):
    return [f["properties"]["name"] for f in cities.select(rows)["features"]]


def test_small_argentine_towns_go_in_but_only_larger_ones_from_the_neighbours():
    found = names(
        row("Achiras", -33.17, -64.99, people=2000), row("Aldea", -31, -57, country="UY", people=2000)
    )
    assert found == ["Achiras"]


def test_neighbourhoods_and_places_outside_the_area_stay_out():
    assert (
        names(row("Palermo", -34.58, -58.42, kind="PPLX"), row("Lima", -12.0, -77.0, people=9_000_000)) == []
    )


def test_capitals_are_marked_and_the_largest_come_first():
    found = cities.select(
        [row("Rosario", -32.95, -60.64, people=948312), row("Viedma", -40.8, -63.0, "PPLA", people=48940)]
    )
    assert [(f["properties"]["name"], f["properties"]["capital"]) for f in found["features"]] == [
        ("Rosario", 0),
        ("Viedma", 1),
    ]


def test_provincial_capitals_of_the_neighbours_do_not_push_out_larger_argentine_cities():
    found = cities.select(
        [
            row("Fray Bentos", -33.13, -58.3, "PPLA", "UY", 23000),
            row("Montevideo", -34.9, -56.2, "PPLC", "UY", 1_270_000),
        ]
    )
    assert [f["properties"]["capital"] for f in found["features"]] == [1, 0]


def test_argentine_places_carry_their_province_because_many_share_their_name():
    found = cities.select(
        [row("San Martín", -33.08, -68.47, province="13"), row("Salto", -31.4, -57.9, country="UY")]
    )
    assert [f["properties"].get("province") for f in found["features"]] == ["Mendoza", None]


def test_no_two_places_of_the_published_file_look_the_same():
    features = json.loads(Path("site/cities.json").read_text("utf-8"))["features"]
    argentine = [f["properties"] for f in features if f["properties"]["country"] == "AR"]
    assert all(p["province"] for p in argentine)
    seen = {(p["name"], p["province"], p["people"]) for p in argentine}  # what the search of the page shows
    assert len(seen) == len(argentine)


def test_the_published_file_has_the_capital_of_every_province():
    features = json.loads(Path("site/cities.json").read_text("utf-8"))["features"]
    capitals = {
        f["properties"]["name"]
        for f in features
        if f["properties"]["capital"] and f["properties"]["country"] == "AR"
    }
    assert len(capitals) == 24
    assert {"San Miguel de Tucumán", "Córdoba", "Ushuaia"} <= capitals
