"""Writes site/cities.json, the names of the map, from the open list of GeoNames (CC BY 4.0).

Download https://download.geonames.org/export/dump/cities500.zip and run:

uv run python -m scripts.cities cities500.zip
"""

import argparse
import io
import json
import logging
import zipfile
from collections.abc import Iterable
from pathlib import Path

from yunque import goes

log = logging.getLogger("cities")

OUT = Path("site/cities.json")
MARGIN = 3  # degrees around the area of the satellite image
MIN_PEOPLE_ABROAD = 5_000  # in Argentina, every place of the list
NEIGHBOURHOODS = {"PPLX"}
# The codes of GeoNames, from 01 to 24.
PROVINCES = (
    "Buenos Aires,Catamarca,Chaco,Chubut,Córdoba,Corrientes,Ciudad de Buenos Aires,Entre Ríos,Formosa,Jujuy,"
    "La Pampa,La Rioja,Mendoza,Misiones,Neuquén,Río Negro,Salta,San Juan,San Luis,Santa Cruz,Santa Fe,"
    "Santiago del Estero,Tierra del Fuego,Tucumán"
).split(",")


def select(lines: Iterable[str]) -> dict:
    """GeoJSON of the places of the area, largest first."""
    places = []
    for line in lines:
        f = line.rstrip("\n").split("\t")
        name, lat, lon, kind, country, people = f[1], float(f[4]), float(f[5]), f[7], f[8], int(f[14])
        inside = (
            goes.SOUTH - MARGIN <= lat <= goes.NORTH + MARGIN
            and goes.WEST - MARGIN <= lon <= goes.EAST + MARGIN
        )
        if not inside or kind in NEIGHBOURHOODS or (country != "AR" and people < MIN_PEOPLE_ABROAD):
            continue
        capital = int(kind == "PPLC" or (kind == "PPLA" and country == "AR"))
        properties = {"name": name, "people": people, "capital": capital, "country": country}
        if country == "AR":
            properties["province"] = PROVINCES[int(f[10]) - 1]
        point = {"type": "Point", "coordinates": [round(lon, 3), round(lat, 3)]}
        places.append({"type": "Feature", "geometry": point, "properties": properties})
    places.sort(key=lambda p: -p["properties"]["people"])
    return {"type": "FeatureCollection", "features": places}


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path)
    path = parser.parse_args().zip
    with zipfile.ZipFile(path) as archive, archive.open(f"{path.stem}.txt") as raw:
        found = select(io.TextIOWrapper(raw, "utf-8"))
    OUT.write_text(json.dumps(found, ensure_ascii=False, separators=(",", ":")), "utf-8", newline="\n")
    log.info("%d places, %d KB", len(found["features"]), OUT.stat().st_size // 1024)


if __name__ == "__main__":
    main()
