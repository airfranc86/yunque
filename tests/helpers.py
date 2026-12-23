"""Hand-made images on the real satellite grid."""

from datetime import UTC, datetime, timedelta

import numpy as np

from yunque import goes

T0 = datetime(2026, 12, 22, 22, 0, tzinfo=UTC)
STEP = 5.6e-05


def image(blobs, minutes=0, size=300, centre=(-31.4, -64.2)):
    """An image, near Cordoba by default. Each blob is (lat, lon, radius in pixels, temperature)."""
    y0, x0 = goes.latlon_to_scan(*centre)
    y = y0 - (np.arange(size) - size // 2) * STEP
    x = x0 + (np.arange(size) - size // 2) * STEP
    top = np.full((size, size), 10.0, dtype="f4")
    for lat, lon, radius, temperature in blobs:
        by, bx = goes.latlon_to_scan(lat, lon)
        inside = np.hypot(y[:, None] - by, x[None, :] - bx) <= radius * STEP
        top[inside] = np.minimum(top[inside], temperature)
    return goes.Image(utc=T0 + timedelta(minutes=minutes), top_c=top, y=y, x=x)
