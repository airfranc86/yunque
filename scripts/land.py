"""Writes yunque/land.png, the land of the map area, from the land mask of the GFS model (NOAA).

uv run python -m scripts.land
"""

import logging
from datetime import UTC, datetime

import numpy as np
from PIL import Image as Picture
from scipy import ndimage

from yunque import coast, gfs, goes

log = logging.getLogger("land")

# The river ends at the line between Punta Rasa and Punta del Este.
RIVER_NORTH, RIVER_WEST = -33.8, -58.8
PUNTA_RASA, PUNTA_DEL_ESTE = (-36.30, -56.77), (-34.97, -54.95)


def land(mask: np.ndarray) -> np.ndarray:
    """True on land, lakes and the Rio de la Plata, and up to one pixel (some 25 km) off the coast.

    That pixel is there because a cloud top looks shifted 10 to 17 km, towards the sea on the Atlantic coast.
    """
    water, _ = ndimage.label(~mask)
    edges = {*water[0], *water[-1], *water[:, 0], *water[:, -1]} - {0}
    sea = np.isin(water, list(edges))
    lat, lon = np.meshgrid(coast.LAT, coast.LON, indexing="ij")
    (south, west), (north, east) = PUNTA_RASA, PUNTA_DEL_ESTE
    inside = lon - west < (lat - south) * (east - west) / (north - south)
    sea &= ~(inside & (lat < RIVER_NORTH) & (lat > south) & (lon > RIVER_WEST))
    return ndimage.binary_dilation(~sea)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    world = gfs.field("LAND:surface", datetime.now(UTC), goes.fetch, "0p25")
    rows, cols = ((90 - coast.LAT) * 4).astype(int), ((coast.LON % 360) * 4).astype(int)
    found = land(world[np.ix_(rows, cols)] > 0.5)
    Picture.fromarray(found).save(coast.LAND, optimize=True)
    log.info("%d bytes, %.0f%% land", coast.LAND.stat().st_size, 100 * found.mean())


if __name__ == "__main__":
    main()
