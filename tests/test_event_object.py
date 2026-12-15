"""event_object names the object SecuritySpy saw, by number and by reason bit."""

import pytest

from pysecspy.secspy_data import event_object_from_reason, top_classify_reason
from pysecspy.secspy_server import SecSpyServer


@pytest.mark.parametrize(
    ("human", "vehicle", "animal", "expected"),
    [
        # Text comparison picked Human for these: "7" > "61", "9" > "15".
        ("7", "61", "5", "256"),
        ("9", "15", "7", "256"),
        ("100", "99", "0", "128"),
        ("88", "9", "6", "128"),
        ("3", "10", "72", "1024"),
        # Old cores send no animal score; the default is the integer 0.
        ("12", "40", 0, "256"),
        # No single highest score: no object.
        ("50", "50", "1", None),
        ("0", "0", "0", None),
    ],
)
def test_highest_score_wins_by_number(human, vehicle, animal, expected):
    """The class with the numerically highest score is the object."""
    assert top_classify_reason(human, vehicle, animal) == expected


@pytest.mark.parametrize(
    ("reason", "expected"),
    [
        ("128", "Human"),
        ("256", "Vehicle"),
        ("1024", "Animal"),
        # Human + animal movement, captured from SecuritySpy 6.24.
        ("1152", "Human"),
        ("384", "Human"),
        ("1280", "Vehicle"),
        # 512 is a HomeKit trigger.
        ("512", "None"),
        ("1", "None"),
        ("32", "None"),
        (None, "None"),
        ("X", "None"),
    ],
)
def test_reason_bits_name_the_object(reason, expected):
    """Any movement bit in the reason names its object; others give "None"."""
    assert event_object_from_reason(reason) == expected


def test_reasons_without_movement_bits_give_none():
    """Codes made only of the other bits never name an object."""
    movement = 128 | 256 | 1024
    for code in range(1 << 11):
        if not code & movement:
            assert event_object_from_reason(str(code)) == "None"


def _object_after(lines):
    server = SecSpyServer(None, "127.0.0.1", 8000, "user", "pass")
    for line in lines:
        server._process_ws_message(line)
    camera = lines[-1].split(" ")[2]
    return server._processed_data[camera]["event_object"]


@pytest.mark.parametrize(
    ("lines", "expected"),
    [
        # West Yard PTZ, 17:41:54: Home Assistant showed Human.
        (["20261213174154 1029 13 CLASSIFY HUMAN 7 VEHICLE 61 ANIMAL 5"], "Vehicle"),
        (["20261213170933 554 4 TRIGGER_M 1152"], "Human"),
        # Built from the captured "TRIGGER_A 1024"; only TRIGGER_M sets the object.
        (["20261213170933 555 4 TRIGGER_M 1024"], "Animal"),
    ],
)
def test_stream_lines_set_event_object(lines, expected):
    """Captured stream lines give the right event_object."""
    assert _object_after(lines) == expected


# Sideyard (4) and Sideyard PTZ (12), captured from SecuritySpy 6.24 on 2026-12-13.
CAPTURED_TWO_CAMERAS = [
    "20261213170934 569 4 TRIGGER_M 128",
    "20261213170934 570 4 MOTION 4620 452 480 446",
    "20261213170934 571 4 MOTION 4613 444 480 412",
    "20261213170934 572 4 MOTION 4609 426 480 424",
    "20261213170934 573 4 CLASSIFY HUMAN 86 VEHICLE 10 ANIMAL 39",
    "20261213170935 574 12 MOTION 758 0 3082 2054",
    "20261213170935 575 12 CLASSIFY HUMAN 7 VEHICLE 44 ANIMAL 13",
    "20261213170935 576 12 TRIGGER_M 256",
    "20261213170935 578 12 MOTION 734 0 3106 2070",
    "20261213170940 580 4 MOTION_END",
    "20261213170940 581 12 MOTION_END",
    "20261213171023 590 4 MOTION 4616 419 480 420",
    "20261213171023 591 4 CLASSIFY HUMAN 95 VEHICLE 8 ANIMAL 20",
    "20261213171023 592 4 TRIGGER_M 128",
    "20261213171023 594 12 TRIGGER_M 32",
    "20261213171024 595 4 MOTION 4609 436 480 412",
]
EVENT_FIELDS = (
    "event_object",
    "event_score_human",
    "event_score_vehicle",
    "event_score_animal",
)


def _camera_states(lines, camera):
    """Return the event fields of a camera after each of its own lines."""
    server = SecSpyServer(None, "127.0.0.1", 8000, "user", "pass")
    states = []
    for line in lines:
        server._process_ws_message(line)
        if line.split(" ")[2] == camera:
            states.append(
                {key: server._processed_data[camera][key] for key in EVENT_FIELDS}
            )
    return states


def _state_after(line_id):
    """Return a camera's event fields just after the captured line with this id."""
    for index, line in enumerate(CAPTURED_TWO_CAMERAS):
        if line.split(" ")[1] == line_id:
            camera = line.split(" ")[2]
            mine = [
                x
                for x in CAPTURED_TWO_CAMERAS[: index + 1]
                if x.split(" ")[2] == camera
            ]
            return _camera_states(CAPTURED_TWO_CAMERAS[: index + 1], camera)[
                len(mine) - 1
            ]
    raise KeyError(line_id)


@pytest.mark.parametrize("camera", ["4", "12"])
def test_other_cameras_do_not_change_a_camera(camera):
    """A camera's events are the same with or without other cameras' lines between them."""
    alone = [line for line in CAPTURED_TWO_CAMERAS if line.split(" ")[2] == camera]
    assert _camera_states(CAPTURED_TWO_CAMERAS, camera) == _camera_states(alone, camera)


def test_motion_does_not_show_another_cameras_classification():
    """Sideyard PTZ's first motion follows Sideyard's HUMAN 86 but has no score of its own."""
    assert _state_after("574") == {
        "event_object": "None",
        "event_score_human": 0,
        "event_score_vehicle": 0,
        "event_score_animal": 0,
    }


@pytest.mark.parametrize("line_id", ["592", "595"])
def test_trigger_and_motion_keep_the_animal_score(line_id):
    """Lines after a classification carry all three of its scores."""
    assert _state_after(line_id) == {
        "event_object": "Human",
        "event_score_human": "95",
        "event_score_vehicle": "8",
        "event_score_animal": "20",
    }


@pytest.mark.parametrize("line_id", ["580", "590"])
def test_motion_end_clears_every_score(line_id):
    """Motion end clears all scores, also for the camera's next motion."""
    assert _state_after(line_id) == {
        "event_object": "None",
        "event_score_human": 0,
        "event_score_vehicle": 0,
        "event_score_animal": 0,
    }
