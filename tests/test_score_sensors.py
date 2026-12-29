"""The score sensors are numeric percentages, so Home Assistant can graph them."""
from types import SimpleNamespace

import pytest

from custom_components.securityspy.sensor import SENSOR_ENTITIES, SecuritySpySensor

SERVER_INFO = {
    "server_id": "W6vI6knoyqB8KJINBLRy",
    "server_version": "6.21",
    "schedule_presets": [],
    "server_ip_address": "nvr.local",
    "server_port": 8000,
}

DESCRIPTIONS = {description.key: description for description in SENSOR_ENTITIES}
SCORE_KEYS = ("human_score", "vehicle_score", "animal_score")


def _sensor(key: str, **scores) -> SecuritySpySensor:
    data = {
        "name": "Garage",
        "type": "camera",
        "model": "Reolink",
        "event_object": "Human",
        "recording_mode_m": "armed",
        **scores,
    }
    secspy_data = SimpleNamespace(data={0: data}, last_update_success=True)
    return SecuritySpySensor(None, secspy_data, SERVER_INFO, 0, DESCRIPTIONS[key])


@pytest.mark.parametrize("key", SCORE_KEYS)
def test_scores_are_percent_measurements(key: str):
    """A state class and unit make the recorder keep statistics and draw a line graph."""
    sensor = _sensor(key)
    assert sensor.state_class == "measurement"
    assert sensor.native_unit_of_measurement == "%"


@pytest.mark.parametrize(
    ("key", "field"),
    [
        ("human_score", "event_score_human"),
        ("vehicle_score", "event_score_vehicle"),
        ("animal_score", "event_score_animal"),
    ],
)
@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        # SecuritySpy sends the scores as text, the defaults are integers.
        ("75", 75),
        (0, 0),
        ("0", 0),
        (None, None),
        ("", None),
    ],
)
def test_score_value_is_a_number(key: str, field: str, raw, expected):
    """Text scores become integers; anything unreadable is unknown, not a text state."""
    assert _sensor(key, **{field: raw}).native_value == expected


@pytest.mark.parametrize("key", ["motion_recording", "detected_object"])
def test_text_sensors_stay_text(key: str):
    """Only the scores are numeric; recording mode and detected object keep their text."""
    sensor = _sensor(key)
    assert sensor.state_class is None
    assert sensor.native_unit_of_measurement is None
