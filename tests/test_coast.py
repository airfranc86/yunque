"""Which places count as open sea."""

import json
from pathlib import Path

import numpy as np
import pytest

from yunque import coast


@pytest.mark.parametrize(
    ("lat", "lon", "sea"),
    [
        (-38.4, -53.6, True),  # off Mar del Plata
        (-45.0, -62.0, True),
        (-30.0, -74.0, True),  # Pacific
        (-34.9, -57.0, False),  # Rio de la Plata, between Buenos Aires and Montevideo
        (-35.6, -56.4, False),  # its mouth
        (-31.4, -64.2, False),
        (-30.7, -62.6, False),  # Mar Chiquita, a lake
        (-51.7, -59.0, False),  # Malvinas
        (-54.3, -67.5, False),  # Tierra del Fuego
        (-30.03, -51.23, False),  # Porto Alegre
        (-27.6, -48.55, False),  # Florianopolis, on its island
        (-30.0, -47.5, True),  # off Rio Grande do Sul
    ],
)
def test_sea_and_land(lat, lon, sea):
    assert bool(coast.at_sea(lat, lon)) is sea


def test_no_town_is_at_sea():
    towns = json.loads((Path(__file__).parent.parent / "site" / "cities.json").read_text("utf-8"))["features"]
    places = [t["geometry"]["coordinates"] for t in towns if "province" in t["properties"]]  # of the search
    lon, lat = np.array(places).T
    assert len(places) > 1000 and not coast.at_sea(lat, lon).any()
