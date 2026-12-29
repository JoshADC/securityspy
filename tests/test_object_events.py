"""Arrival and departure bits in trigger reasons become object events."""
import pytest

from pysecspy.secspy_data import object_events_from_reason
from pysecspy.secspy_server import SecSpyServer

# Non-object lines captured from SecuritySpy 6.24's event stream.
CAPTURED_OTHER = [
    "20261213164637 0 X NULL",
    "20261213164915 17 2 MOTION 0 247 598 898",
    "20261213165021 1 0 CLASSIFY HUMAN 88 VEHICLE 9 ANIMAL 6",
    "20261213165021 2 0 TRIGGER_M 128",
    "20261213165033 50 0 TRIGGER_A 1",
    "20261213164918 45 1 TRIGGER_M 32",
    "20261213165033 52 1 TRIGGER_A 32",
    "20261213164935 203 2 MOTION_END",
    # Human movement (128) + animal movement (1024): bit 10, just below arrivals.
    "20261213170933 554 4 TRIGGER_M 1152",
]

# A vehicle arriving and departing 14 s later, captured from the same stream:
# one line each, not repeated every second like human movement.
CAPTURED_ARRIVE_DEPART = [
    "20261213171038 773 12 TRIGGER_M 8192",
    "20261213171052 810 12 TRIGGER_M 16384",
]


def _server():
    return SecSpyServer(None, "127.0.0.1", 8000, "user", "pass")


def _record(server):
    fired = []
    unsub = server.subscribe_object_events(lambda cam, event: fired.append((cam, event)))
    return fired, unsub


# Reason codes from SecuritySpy's web server spec, "Event Stream" section.
@pytest.mark.parametrize(
    ("code", "event_type"),
    [
        (2048, "human_arrived"),
        (4096, "human_departed"),
        (8192, "vehicle_arrived"),
        (16384, "vehicle_departed"),
        (32768, "animal_arrived"),
        (65536, "animal_departed"),
    ],
)
def test_each_bit_maps_to_its_event(code, event_type):
    """Each documented arrival or departure bit gives its own event type."""
    assert object_events_from_reason(str(code)) == [event_type]


def test_lower_reasons_are_never_object_events():
    """Bits 0-10 are motion, human movement, audio and so on."""
    assert not any(object_events_from_reason(str(code)) for code in range(1 << 11))


def test_combined_reason_gives_every_object_event():
    """A reason can carry several bits: motion + human movement + two arrivals."""
    reason = str(1 | 128 | (1 << 11) | (1 << 13))
    assert object_events_from_reason(reason) == ["human_arrived", "vehicle_arrived"]


@pytest.mark.parametrize("reason", [None, "", "X", "12.5"])
def test_unparseable_reason_gives_nothing(reason):
    """A missing or malformed reason is ignored, not raised."""
    assert object_events_from_reason(reason) == []


def test_other_stream_lines_fire_nothing():
    """Heartbeats, motion, classification and other triggers fire no events."""
    server = _server()
    fired, _ = _record(server)
    for line in CAPTURED_OTHER:
        server._process_ws_message(line)
    assert fired == []


def test_captured_arrival_and_departure():
    """Each captured line fires its event once, for its camera."""
    server = _server()
    fired, _ = _record(server)
    for line in CAPTURED_ARRIVE_DEPART:
        server._process_ws_message(line)
    assert fired == [("12", "vehicle_arrived"), ("12", "vehicle_departed")]


@pytest.mark.parametrize("trigger", ["TRIGGER_M", "TRIGGER_A"])
def test_arrival_line_fires_for_its_camera(trigger):
    """Motion Capture and Actions triggers both carry the reason bits."""
    server = _server()
    fired, _ = _record(server)
    server._process_ws_message(f"20261213170000 300 3 {trigger} {1 << 13}")
    assert fired == [("3", "vehicle_arrived")]


def _fire(lines):
    server = _server()
    fired, _ = _record(server)
    for line in lines:
        server._process_ws_message(line)
    return fired


# SecuritySpy 6.24 sent one trigger to both modes as a same-second pair, e.g.
# "20261213164918 45 1 TRIGGER_M 32" then "20261213164918 46 1 TRIGGER_A 32".
@pytest.mark.parametrize(
    "lines",
    [
        ["20261213171038 1 12 TRIGGER_M 8192", "20261213171038 2 12 TRIGGER_A 8192"],
        ["20261213171038 1 12 TRIGGER_A 8192", "20261213171038 2 12 TRIGGER_M 8192"],
        ["20261213171038 1 12 TRIGGER_M 8192", "20261213171040 2 12 TRIGGER_A 8192"],
    ],
)
def test_same_arrival_from_both_modes_fires_once(lines):
    """Motion Capture and Actions reporting one arrival give one event."""
    assert _fire(lines) == [("12", "vehicle_arrived")]


@pytest.mark.parametrize(
    "lines",
    [
        # Same mode twice: two arrivals, never merged.
        ["20261213171038 1 12 TRIGGER_M 8192", "20261213171038 2 12 TRIGGER_M 8192"],
        # Other mode, but too late to be the same arrival.
        ["20261213171038 1 12 TRIGGER_M 8192", "20261213171041 2 12 TRIGGER_A 8192"],
        # Other camera.
        ["20261213171038 1 12 TRIGGER_M 8192", "20261213171038 2 4 TRIGGER_A 8192"],
        # Other event type.
        ["20261213171038 1 12 TRIGGER_M 8192", "20261213171038 2 12 TRIGGER_A 16384"],
    ],
)
def test_distinct_events_are_not_merged(lines):
    """Only the other mode's copy of the same event is dropped."""
    assert len(_fire(lines)) == 2


def test_two_arrivals_each_in_both_modes_fire_twice():
    """A merged copy does not hide the next arrival from the first mode."""
    lines = [
        "20261213171038 1 12 TRIGGER_M 2048",
        "20261213171038 2 12 TRIGGER_A 2048",
        "20261213171039 3 12 TRIGGER_M 2048",
        "20261213171039 4 12 TRIGGER_A 2048",
    ]
    assert _fire(lines) == [("12", "human_arrived")] * 2


def test_arrival_line_still_turns_motion_on():
    """The existing motion handling of TRIGGER_M is unchanged."""
    server = _server()
    server._process_ws_message(f"20261213170000 300 3 TRIGGER_M {1 << 11}")
    assert server._processed_data["3"]["event_on"] is True


def test_unsubscribe_stops_events():
    """An unsubscribed callback gets nothing."""
    server = _server()
    fired, unsub = _record(server)
    unsub()
    server._process_ws_message(f"20261213170000 300 3 TRIGGER_M {1 << 11}")
    assert fired == []
