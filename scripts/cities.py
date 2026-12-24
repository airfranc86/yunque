"""Writes site/cities.json, the names of the map, from the open list of GeoNames (CC BY 4.0).

Download https://download.geonames.org/export/dump/cities500.zip and
https://download.geonames.org/export/dump/admin1CodesASCII.txt and run:

uv run python -m scripts.cities cities500.zip admin1CodesASCII.txt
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
MIN_PEOPLE_ABROAD = 5_000  # in Argentina and in the places of the search, every place of the list
SOUTH_BRAZIL = {"Paraná", "Santa Catarina", "Rio Grande do Sul"}
ACCENTS = {"Asuncion": "Asunción"}
NEIGHBOURHOODS = {"PPLX"}
# The codes of GeoNames, from 01 to 24.
PROVINCES = (
    "Buenos Aires,Catamarca,Chaco,Chubut,Córdoba,Corrientes,Ciudad de Buenos Aires,Entre Ríos,Formosa,Jujuy,"
    "La Pampa,La Rioja,Mendoza,Misiones,Neuquén,Río Negro,Salta,San Juan,San Luis,Santa Cruz,Santa Fe,"
    "Santiago del Estero,Tierra del Fuego,Tucumán"
).split(",")


def read_regions(lines: Iterable[str]) -> dict[str, str]:
    """Names of the states and departments of GeoNames by their code, as in `BR.23`."""
    rows = (line.split("\t") for line in lines)
    names = ((code, name.removesuffix(" Department")) for code, name, *_ in rows)
    return {code: ACCENTS.get(name, name) for code, name in names}


def select(lines: Iterable[str], regions: dict[str, str] | None = None) -> dict:
    """GeoJSON of the places of the area, largest first.

    Those with a province are the ones of the search of the page: all of Argentina, and those of Uruguay,
    Paraguay and the south of Brazil inside the picture.
    """
    places = []
    for line in lines:
        f = line.rstrip("\n").split("\t")
        name, lat, lon, kind, country, people = f[1], float(f[4]), float(f[5]), f[7], f[8], int(f[14])
        inside = (
            goes.SOUTH - MARGIN <= lat <= goes.NORTH + MARGIN
            and goes.WEST - MARGIN <= lon <= goes.EAST + MARGIN
        )
        region = (regions or {}).get(f"{country}.{f[10]}")
        searched = (
            (country in ("UY", "PY") or (country == "BR" and region in SOUTH_BRAZIL))
            and goes.SOUTH <= lat <= goes.NORTH
            and goes.WEST <= lon <= goes.EAST
        )
        too_small = country != "AR" and not searched and people < MIN_PEOPLE_ABROAD
        if not inside or kind in NEIGHBOURHOODS or too_small:
            continue
        capital = int(kind == "PPLC" or (kind == "PPLA" and country == "AR"))
        properties = {"name": name, "people": people, "capital": capital, "country": country}
        if country == "AR":
            properties["province"] = PROVINCES[int(f[10]) - 1]
        elif searched and region:
            properties["province"] = region
        point = {"type": "Point", "coordinates": [round(lon, 3), round(lat, 3)]}
        places.append({"type": "Feature", "geometry": point, "properties": properties})
    places.sort(key=lambda p: -p["properties"]["people"])
    return {"type": "FeatureCollection", "features": places}


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path)
    parser.add_argument("regions", type=Path)
    args = parser.parse_args()
    path, regions = args.zip, read_regions(args.regions.read_text("utf-8").splitlines())
    with zipfile.ZipFile(path) as archive, archive.open(f"{path.stem}.txt") as raw:
        found = select(io.TextIOWrapper(raw, "utf-8"), regions)
    OUT.write_text(json.dumps(found, ensure_ascii=False, separators=(",", ":")), "utf-8", newline="\n")
    log.info("%d places, %d KB", len(found["features"]), OUT.stat().st_size // 1024)


if __name__ == "__main__":
    main()
