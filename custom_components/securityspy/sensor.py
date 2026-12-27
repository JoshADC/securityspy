"""This component provides Sensors for SecuritySpy."""
from __future__ import annotations

from dataclasses import dataclass
import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.components.sensor import (
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import PERCENTAGE
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity import EntityCategory
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from .entity import SecuritySpyEntity

from .const import (
    ATTR_EVENT_SCORE_ANIMAL,
    ATTR_EVENT_SCORE_HUMAN,
    ATTR_EVENT_SCORE_VEHICLE,
    DEVICE_CLASS_DETECTION,
    DEVICE_CLASS_SCORE,
    DOMAIN,
    RECORDING_TYPE_ACTION,
    RECORDING_TYPE_CONTINUOUS,
    RECORDING_TYPE_MOTION,
)
from .models import SecSpyRequiredKeysMixin


@dataclass(frozen=True, kw_only=True)
class SecuritySpyEntityDescription(SecSpyRequiredKeysMixin, SensorEntityDescription):
    """Describes SecuritySpy Sensor entity."""


SENSOR_ENTITIES: tuple[SecuritySpyEntityDescription, ...] = (
    SecuritySpyEntityDescription(
        key="motion_recording",
        name="Motion Recording",
        icon="mdi:video-outline",
        device_type=RECORDING_TYPE_MOTION,
    ),
    SecuritySpyEntityDescription(
        key="continuous_recording",
        name="Continuous Recording",
        icon="mdi:video-outline",
        device_type=RECORDING_TYPE_CONTINUOUS,
    ),
    SecuritySpyEntityDescription(
        key="actions",
        name="Actions Enabled",
        icon="mdi:script-text-play",
        device_type=RECORDING_TYPE_ACTION,
    ),
    SecuritySpyEntityDescription(
        key="detected_object",
        name="Detected Object",
        icon="mdi:selection-search",
        device_type=DEVICE_CLASS_DETECTION,
    ),
    SecuritySpyEntityDescription(
        key="human_score",
        name="Human Score",
        icon="mdi:account",
        device_type=DEVICE_CLASS_SCORE,
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement=PERCENTAGE,
        entity_registry_enabled_default=False,
    ),
    SecuritySpyEntityDescription(
        key="vehicle_score",
        name="Vehicle Score",
        icon="mdi:car",
        device_type=DEVICE_CLASS_SCORE,
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement=PERCENTAGE,
        entity_registry_enabled_default=False,
    ),
    SecuritySpyEntityDescription(
        key="animal_score",
        name="Animal Score",
        icon="mdi:paw",
        device_type=DEVICE_CLASS_SCORE,
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement=PERCENTAGE,
        entity_registry_enabled_default=False,
    ),
)
_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """SecuritySpy Sensor Platform."""
    entry_data = hass.data[DOMAIN][entry.entry_id]
    secspy_object = entry_data["nvr"]
    secspy_data = entry_data["secspy_data"]
    server_info = entry_data["server_info"]
    if not secspy_data.data:
        return

    sensors = []
    for description in SENSOR_ENTITIES:
        for device_id in secspy_data.data:
            device_data = secspy_data.data[device_id]
            sensors.append(
                SecuritySpySensor(
                    secspy_object,
                    secspy_data,
                    server_info,
                    device_id,
                    description,
                )
            )
            _LOGGER.debug(
                "Adding sensor entity %s for Camera %s",
                description.name,
                device_data["name"],
            )

    async_add_entities(sensors)


class SecuritySpySensor(SecuritySpyEntity, SensorEntity):
    """A SecuritySpy Sensor."""

    def __init__(
        self,
        secspy_object,
        secspy_data,
        server_info,
        device_id,
        description: SecuritySpyEntityDescription,
    ):
        """Initialize an Unifi Protect sensor."""
        super().__init__(
            secspy_object, secspy_data, server_info, device_id, description.key
        )
        self._description = description
        self._attr_name = f"{self._device_data['name']} {self._description.name}"
        self._attr_icon = self._description.icon
        self._attr_state_class = self._description.state_class
        self._attr_native_unit_of_measurement = (
            self._description.native_unit_of_measurement
        )
        self._attr_entity_category = EntityCategory.DIAGNOSTIC

    @property
    def native_value(self):
        """Return the state of the sensor."""
        if self._description.device_type == RECORDING_TYPE_ACTION:
            return self._device_data["recording_mode_a"]
        if self._description.device_type == RECORDING_TYPE_CONTINUOUS:
            return self._device_data["recording_mode_c"]
        if self._description.device_type == RECORDING_TYPE_MOTION:
            return self._device_data["recording_mode_m"]
        if self._description.device_type == DEVICE_CLASS_DETECTION:
            return self._device_data["event_object"]
        if self._description.device_type == DEVICE_CLASS_SCORE:
            score_key = {
                "human_score": ATTR_EVENT_SCORE_HUMAN,
                "vehicle_score": ATTR_EVENT_SCORE_VEHICLE,
                "animal_score": ATTR_EVENT_SCORE_ANIMAL,
            }.get(self._description.key)
            # SecuritySpy sends the scores as text; a measurement must be numeric.
            try:
                return int(self._device_data.get(score_key, 0))
            except (TypeError, ValueError):
                return None
        return None

    @property
    def extra_state_attributes(self):
        """Return the device state attributes."""
        if self._description.device_type == DEVICE_CLASS_DETECTION:
            return {
                **super().extra_state_attributes,
                ATTR_EVENT_SCORE_ANIMAL: self._device_data[ATTR_EVENT_SCORE_ANIMAL],
                ATTR_EVENT_SCORE_HUMAN: self._device_data[ATTR_EVENT_SCORE_HUMAN],
                ATTR_EVENT_SCORE_VEHICLE: self._device_data[ATTR_EVENT_SCORE_VEHICLE],
            }
        return {
            **super().extra_state_attributes,
        }
