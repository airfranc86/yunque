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
        row("Achiras", -33.17, -64.99, people=2000), row("Aldea", -20.5, -64, country="BO", people=2000)
    )
    assert found == ["Achiras"]


REGIONS = {"UY.15": "Salto", "PY.11": "Itapúa", "BR.23": "Rio Grande do Sul", "BR.27": "São Paulo"}


def test_small_towns_of_uruguay_paraguay_and_the_south_of_brazil_go_in_with_their_region():
    found = cities.select(
        [
            row("Belén", -30.8, -57.8, country="UY", people=2000, province="15"),
            row("Capitán Miranda", -27.2, -55.8, country="PY", people=2000, province="11"),
            row("Torres", -29.3, -49.7, country="BR", people=2000, province="23"),
            row("Iguape", -24.7, -47.6, country="BR", people=2000, province="27"),  # not one of the south
            row("Santos", -23.96, -48.0, country="BR", people=400000, province="27"),
        ],
        REGIONS,
    )["features"]
    assert {f["properties"]["name"]: f["properties"].get("province") for f in found} == {
        "Belén": "Salto",
        "Capitán Miranda": "Itapúa",
        "Torres": "Rio Grande do Sul",
        "Santos": None,
    }


def test_a_town_outside_the_picture_is_not_offered_by_the_search():
    found = cities.select([row("Norte", -19.0, -58.0, country="PY", province="11")], REGIONS)["features"]
    assert "province" not in found[0]["properties"]


def test_the_names_of_the_regions_drop_their_english_word():
    lines = [
        "PY.06\tCentral Department\tCentral Department\t1\n",
        "PY.22\tAsuncion\tAsuncion\t2\n",
        "BR.18\tParaná\tParana\t3\n",
    ]
    assert cities.read_regions(lines) == {"PY.06": "Central", "PY.22": "Asunción", "BR.18": "Paraná"}


def test_the_published_file_offers_the_towns_of_the_neighbours():
    features = json.loads(Path("site/cities.json").read_text("utf-8"))["features"]
    offered = [f["properties"] for f in features if "province" in f["properties"]]
    assert {
        ("Porto Alegre", "BR"),
        ("Curitiba", "BR"),
        ("Florianópolis", "BR"),
        ("Montevideo", "UY"),
        ("Asunción", "PY"),
    } <= {(p["name"], p["country"]) for p in offered}
    seen = {(p["name"], p["province"], p["country"], p["people"]) for p in offered}  # what the search shows
    assert len(seen) == len(offered)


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
