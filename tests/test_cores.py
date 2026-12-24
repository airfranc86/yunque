"""How each active core moves, by itself and with its cell."""

from datetime import timedelta

import pytest

from tests.helpers import T0
from yunque import cores, tracks
from yunque.cells import Cell


def line(lat, lon):
    """A closed line around a place, as [lon, lat]."""
    return [
        (lon - 0.1, lat - 0.1),
        (lon + 0.1, lat - 0.1),
        (lon + 0.1, lat + 0.1),
        (lon - 0.1, lat + 0.1),
        (lon - 0.1, lat - 0.1),
    ]


def follow(images, cells=None):
    """The cores after each image, 10 minutes apart. `cells` has the place of the one cell of each image."""
    state, found, all_found = tracks.EMPTY, (), []
    for i, places in enumerate(images):
        cloud = [Cell("strong", *cells[i], 9000, -65.0, flashes=90, area=(cells[i],))] if cells else []
        state = tracks.update(state, cloud, T0 + timedelta(minutes=10 * i))
        found = cores.update(found, [line(*place) for place in places], state)
        all_found.append(found)
    return all_found


def test_a_core_has_its_own_motion_from_its_third_image():
    images = follow([[(-31.0, -64.0 + 0.1 * i)] for i in range(4)])
    assert [found[0].motion is None for found in images] == [True, True, False, False]
    speed, bearing = cores.polar(images[-1][0].motion)
    assert speed == pytest.approx(57.2, abs=0.5)
    assert bearing == pytest.approx(90, abs=0.5)


def test_with_a_cell_that_moves_too_it_is_halfway_between_the_two():
    # The core goes east and its cell north, both some 57 km/h.
    places = [(-31.0, -64.0 + 0.1 * i) for i in range(4)]
    images = follow([[place] for place in places], [(-31.1 + 0.0858 * i, -63.9) for i in range(4)])
    speed, bearing = cores.polar(images[-1][0].motion)
    assert bearing == pytest.approx(45, abs=2)
    assert speed == pytest.approx(57.2 / 2**0.5, abs=1)


def test_a_new_core_goes_with_its_cell_and_one_far_from_every_cell_is_unknown():
    cell = [(-31.0, -64.0 + 0.1 * i) for i in range(4)]
    last = follow([[], [], [], [cell[3], (-28.0, -60.0)]], cell)[-1]
    speed, bearing = cores.polar(last[0].motion)
    assert (speed, bearing) == (pytest.approx(57.2, abs=1), pytest.approx(90, abs=1))
    assert last[1].motion is None


def test_two_cores_of_one_cell_can_go_different_ways():
    images = follow([[(-31.0, -64.0 + 0.1 * i), (-32.0 - 0.08 * i, -64.0)] for i in range(4)])
    assert [round(cores.polar(core.motion)[1]) for core in images[-1]] == [90, 180]


def test_a_core_without_its_line_in_one_image_is_the_same_when_it_is_back():
    images = follow([[(-31.0, -64.0)], [(-31.0, -63.9)], [], [(-31.0, -63.7)]])
    assert [len(core.path) for core in images[2]] == [2]  # it waits after those that have a line
    assert [len(core.path) for core in images[3]] == [3]
    assert follow([[(-31.0, -64.0)], [], [], [(-31.0, -63.7)]])[-1][0].path[0][0] == T0 + timedelta(
        minutes=30
    )


def test_a_core_that_appears_far_away_is_another_one():
    images = follow([[(-31.0, -64.0)], [(-31.0, -63.6)]])  # 38 km in 10 minutes
    assert [len(core.path) for core in images[1]] == [1, 1]


def test_the_fast_cloud_without_flashes_does_not_move_the_core():
    state = tracks.State(
        T0,
        1,
        (
            tracks.Track(
                "c1", Cell("moderate", -31, -64, 900, -60, flashes=0, area=((-31, -64),)), (), 138, 90
            ),
        ),
    )
    assert cores.update((), [line(-31.0, -64.0)], state)[0].motion is None


def test_what_is_published_can_be_read_again():
    found = follow([[(-31.0, -64.0 + 0.1 * i), (-33.0, -64.0)] for i in range(3)] + [[(-31.0, -63.7)]])[-1]
    data = cores.to_json(found)
    assert set(data[0]) == {"speed_kmh", "bearing_deg", "path"}
    assert data[0]["bearing_deg"] == pytest.approx(90, abs=1)
    again = cores.from_json(data)
    assert [core.path for core in again] == [core.path for core in found]
    assert again[0].motion == pytest.approx(found[0].motion, abs=0.1)
