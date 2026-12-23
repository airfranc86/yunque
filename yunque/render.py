"""Draws one image as a transparent WebP aligned with a Web Mercator map."""

import io
from functools import lru_cache

import numpy as np
from PIL import Image as Picture
from scipy.ndimage import map_coordinates

from yunque import goes

WIDTH = 1400  # finer than the satellite, for smooth edges when the map is enlarged
FADE = 40  # map pixels over which the picture fades out at the edge of the area
COLOURS = 128  # about 350 KB a frame, like a lossy WebP, but without its pink and green halos

# Cloud top temperature (C), red, green, blue, opacity. The scale in site/style.css repeats the cold half.
RAMP = np.array(
    [
        (-90, 255, 255, 255, 255),
        (-80, 255, 236, 170, 250),
        (-70, 255, 196, 84, 245),
        (-60, 240, 128, 44, 240),
        (-52, 176, 68, 48, 235),
        (-51.9, 196, 204, 216, 215),
        (-30, 142, 152, 168, 165),
        (-5, 90, 100, 118, 60),
        (8, 70, 80, 98, 0),
    ],
    dtype=float,
)


def _mercator(lat):
    return np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))


_TOP, _BOTTOM = _mercator(goes.NORTH), _mercator(goes.SOUTH)
HEIGHT = round(WIDTH * (_TOP - _BOTTOM) / np.radians(goes.EAST - goes.WEST))


def pixel_of(lat: float, lon: float) -> tuple[int, int]:
    """Row and column of a point of the map area."""
    row = (_TOP - _mercator(lat)) / (_TOP - _BOTTOM) * HEIGHT
    col = (lon - goes.WEST) / (goes.EAST - goes.WEST) * WIDTH
    return min(int(row), HEIGHT - 1), min(int(col), WIDTH - 1)


def colour(top_c: np.ndarray) -> np.ndarray:
    """RGBA of each temperature; missing data is transparent."""
    rgba = np.stack([np.interp(top_c, RAMP[:, 0], RAMP[:, i]) for i in range(1, 5)], axis=-1)
    rgba[np.isnan(top_c)] = 0
    return rgba.round().astype("u1")


@lru_cache(maxsize=1)
def _grid_scan() -> tuple[np.ndarray, np.ndarray]:
    """Scan angles of the centre of every map pixel; the same for all images."""
    merc = _TOP - (np.arange(HEIGHT) + 0.5) / HEIGHT * (_TOP - _BOTTOM)
    lat = np.degrees(2 * np.arctan(np.exp(merc)) - np.pi / 2)
    lon = goes.WEST + (np.arange(WIDTH) + 0.5) / WIDTH * (goes.EAST - goes.WEST)
    return goes.latlon_to_scan(*np.meshgrid(lat, lon, indexing="ij"))


def _fade() -> np.ndarray:
    def ramp(n):
        i = np.arange(n)
        return np.clip(np.minimum(i, n - 1 - i) / FADE, 0, 1)

    return np.outer(ramp(HEIGHT), ramp(WIDTH))


def frame(image: goes.Image) -> bytes:
    """WebP of the whole map area, interpolated between satellite pixels so that it can be enlarged."""
    y, x = _grid_scan()
    rows = (y - image.y[0]) / (image.y[1] - image.y[0])
    cols = (x - image.x[0]) / (image.x[1] - image.x[0])
    top = map_coordinates(image.top_c, [rows, cols], order=1, cval=np.nan)
    rgba = colour(top)
    rgba[..., 3] = (rgba[..., 3] * _fade()).round()
    buffer = io.BytesIO()
    few = Picture.fromarray(rgba, "RGBA").quantize(COLOURS, Picture.Quantize.FASTOCTREE)
    few.convert("RGBA").save(buffer, "WEBP", lossless=True, method=4)
    return buffer.getvalue()
