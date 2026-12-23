"""Cell detection."""

from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pytest

from tests.helpers import image
from yunque import cells, goes


@pytest.mark.parametrize(
    ("top", "level"),
    [(-52.5, "moderate"), (-59.9, "moderate"), (-60, "strong"), (-69.9, "strong"), (-70, "intense")],
)
def test_level_follows_the_coldest_top(top, level):
    (cell,) = cells.detect(image([(-31.4, -64.2, 8, top)]))
    assert cell.level == level
    assert cell.top_c == pytest.approx(top, abs=0.05)


def test_a_top_that_is_not_cold_enough_is_not_a_cell():
    assert cells.detect(image([(-31.4, -64.2, 8, -51.9)])) == []


def test_a_speck_smaller_than_the_minimum_is_not_a_cell():
    assert cells.detect(image([(-31.4, -64.2, 1, -65)])) == []


def test_centre_and_area():
    (cell,) = cells.detect(image([(-32.0, -63.0, 10, -65)]))
    assert (cell.lat, cell.lon) == pytest.approx((-32.0, -63.0), abs=0.02)
    # 317 pixels; 2 km at the point below the satellite, about 2.7 x 2.1 km at 32 degrees south.
    assert cell.area_km2 == pytest.approx(317 * 5.6, rel=0.1)


def test_two_separate_cores_are_two_cells_and_missing_pixels_are_ignored():
    img = image([(-31.0, -64.5, 6, -65), (-32.5, -63.0, 6, -75)])
    img.top_c[0, :] = np.nan
    assert sorted(c.level for c in cells.detect(img)) == ["intense", "strong"]


def test_real_storm_of_22_december():
    data = np.load(Path(__file__).parent / "fixtures" / "20261222T2250Z.npz")
    img = goes.Image(datetime(2026, 12, 22, 22, 50, tzinfo=UTC), data["top_dc"] / 10, data["y"], data["x"])
    found = cells.detect(img)
    near_cordoba = [c for c in found if abs(c.lat + 31) < 1.5 and abs(c.lon + 64.5) < 1.5]
    near_tucuman = [c for c in found if abs(c.lat + 27) < 1.5 and abs(c.lon + 64.5) < 2]
    assert any(c.level == "intense" for c in near_tucuman)
    assert near_cordoba
    assert min(c.top_c for c in found) == pytest.approx(data["top_dc"].min() / 10, abs=0.05)


def test_a_storm_cut_by_the_edge_of_the_image_is_not_a_cell():
    # Its centre and size would be those of the visible part, and its speed would be false.
    img = image([(-31.0, -64.5, 6, -65)])
    img.top_c[100:120, :15] = -65
    assert len(cells.detect(img)) == 1


def test_a_storm_outside_the_map_area_is_not_a_cell():
    img = image([(-31.0, -64.5, 6, -65)])
    shifted = goes.Image(img.utc, img.top_c, img.y, img.x + 0.04)
    assert cells.detect(shifted) == []


def test_the_top_is_the_coldest_place_of_the_cell_and_not_its_centre():
    (found,) = cells.detect(image([(-31.4, -64.2, 40, -60), (-31.0, -64.6, 6, -80)]))
    assert found.peaks[0] == pytest.approx((-31.0, -64.6), abs=0.03)
    assert found.lat == pytest.approx(-31.4, abs=0.03)


def test_tops_almost_as_cold_as_the_coldest_come_after_it():
    blobs = [(-31.4, -64.2, 40, -60), (-31.0, -64.6, 6, -80), (-31.8, -63.8, 6, -79), (-31.0, -63.8, 6, -70)]
    (found,) = cells.detect(image(blobs))
    assert [tuple(round(v, 1) for v in p) for p in found.peaks] == [(-31.0, -64.6), (-31.8, -63.8)]


def test_each_flash_belongs_to_the_nearest_cell_up_to_20_km():
    img = image([(-31.0, -64.5, 6, -65), (-32.5, -63.0, 8, -75)])
    # The cells reach about 16 and 21 km from their centre; 0.3 degrees of latitude are 33 km.
    at = np.array([(-32.5, -63.0), (-32.8, -63.0), (-31.0, -64.5), (-31.75, -63.75)])
    assert [(c.level, c.flashes) for c in cells.detect(img, at)] == [("intense", 2), ("strong", 1)]


def test_a_cell_without_flashes_has_zero_and_without_data_has_none():
    img = image([(-31.0, -64.5, 6, -65)])
    assert cells.detect(img, np.empty((0, 2)))[0].flashes == 0
    assert cells.detect(img)[0].flashes is None


def test_airports_up_to_30_km_from_the_edge_or_under_the_cell():
    storm = image([(-31.4, -64.2, 30, -65)])
    (alone,) = cells.detect(storm)
    edge = np.sqrt(alone.area_km2 / np.pi) / 111.2  # degrees from the centre to the edge, about
    places = {
        "UNDER": (-31.4, -64.2),
        "NEAR": (-31.4 - edge - 0.15, -64.2),
        "FAR": (-31.4 - edge - 0.5, -64.2),
    }
    (cell,) = cells.detect(storm, places=places)
    assert cell.airports == ("NEAR", "UNDER")
    assert alone.airports == ()


def test_the_area_covers_the_cloud_and_even_the_smallest_cell_has_a_point():
    large, small = cells.detect(image([(-31.4, -65.2, 60, -65), (-31.4, -62.0, 4, -55)]))
    assert len(large.area) > 10
    assert max(abs(lat + 31.4) for lat, _ in large.area) > 0.7
    assert len(small.area) >= 1


def test_each_cold_core_of_a_large_cloud_is_a_cell_of_its_own():
    cloud = (-31.4, -64.2, 90, -55)
    img = image([cloud, (-31.0, -64.8, 14, -75), (-31.8, -63.6, 14, -68)])
    at = np.array([(-31.0, -64.8), (-31.8, -63.6), (-31.85, -63.6)])
    found = cells.detect(img, at)
    assert sorted((c.level, c.flashes) for c in found) == [("intense", 1), ("strong", 2)]
    west = next(c for c in found if c.level == "intense")
    assert (west.lat, west.lon) == pytest.approx((-31.0, -64.8), abs=0.03)
    assert west.peaks[0] == pytest.approx((-31.0, -64.8), abs=0.2)  # anywhere on the flat top of its core
    # The two share the whole cloud between them: nothing of it is lost.
    (whole,) = cells.detect(image([cloud]))
    assert sum(c.area_km2 for c in found) == pytest.approx(whole.area_km2, abs=2)


def test_a_spot_too_small_to_last_does_not_split_a_cloud_and_its_centre_is_its_core():
    # The centre must not jump, and lose its arrow, when a second core appears.
    img = image([(-31.4, -64.2, 90, -55), (-31.0, -64.8, 14, -75), (-31.8, -63.6, 6, -75)])
    (found,) = cells.detect(img)
    assert (found.lat, found.lon) == pytest.approx((-31.0, -64.8), abs=0.03)


def test_the_height_of_a_cell_is_the_highest_of_its_cloud():
    img = image([(-31.4, -65.2, 20, -65), (-31.4, -62.0, 10, -55)])
    cold = img.top_c < -52
    metres = np.where(cold, 12000.0, 17000.0)  # what is higher outside does not count
    row, col = np.argwhere(img.top_c < -60).mean(axis=0).astype(int)
    metres[row, col] = 16240
    metres[img.top_c == -55] = np.nan
    assert [c.height_km for c in cells.detect(img, heights=metres)] == [16.2, None]
    assert [c.height_km for c in cells.detect(img)] == [None, None]


def crowd(lat, lon, count=200, spread=0.08):
    """Flashes around a place, always the same ones."""
    return np.random.default_rng(1).normal((lat, lon), spread, (count, 2))


def test_the_core_where_flashes_crowd_together_gets_a_closed_outline():
    (line,) = cells.active_cores(image([]), crowd(-31.0, -64.0))
    assert line[0] == line[-1]
    lon, lat = np.array(line).T
    assert lon.min() < -64.0 < lon.max() and lat.min() < -31.0 < lat.max()
    assert np.hypot(lat + 31.0, (lon + 64.0) * 0.86).max() * 111.2 < 45


def test_two_cores_of_the_same_cloud_get_an_outline_each():
    img = image([(-31.5, -64.0, 60, -72)])
    assert len(cells.detect(img)) == 1
    lines = cells.active_cores(img, np.concatenate([crowd(-31.0, -64.0), crowd(-32.2, -64.0)]))
    assert sorted(round(np.array(line)[:, 1].mean()) for line in lines) == [-32, -31]


def test_scattered_flashes_have_no_core():
    assert cells.active_cores(image([]), crowd(-31.5, -64.0, spread=1.0)) == []
    assert cells.active_cores(image([]), np.empty((0, 2))) == []
