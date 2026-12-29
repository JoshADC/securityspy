"""Arrival and departure events for SecuritySpy cameras."""
from __future__ import annotations

from homeassistant.components.event import EventDeviceClass, EventEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .entity import SecuritySpyEntity
from .pysecspy.secspy_data import OBJECT_EVENT_TYPES


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """SecuritySpy Event Platform."""
    entry_data = hass.data[DOMAIN][entry.entry_id]
    secspy_data = entry_data["secspy_data"]
    if not secspy_data.data:
        return

    async_add_entities(
        SecuritySpyObjectEvent(
            entry_data["nvr"], secspy_data, entry_data["server_info"], device_id
        )
        for device_id in secspy_data.data
    )


class SecuritySpyObjectEvent(SecuritySpyEntity, EventEntity):
    """Fires when SecuritySpy reports an object arriving or departing."""

    _attr_device_class = EventDeviceClass.MOTION
    _attr_event_types = OBJECT_EVENT_TYPES
    _attr_translation_key = "object"

    def __init__(self, secspy_object, secspy_data, server_info, device_id):
        """Initialize the event entity."""
        super().__init__(secspy_object, secspy_data, server_info, device_id, "object")
        self._attr_name = f"{self._device_data['name']} Object"

    async def async_added_to_hass(self):
        """Subscribe to the camera's arrivals and departures."""
        await super().async_added_to_hass()
        self.async_on_remove(
            self.secspy_data.async_subscribe_object_events(
                self._device_id, self._async_handle_object_event
            )
        )

    @callback
    def _async_handle_object_event(self, event_type: str) -> None:
        """Record the event and write it to the state machine."""
        self._trigger_event(event_type)
        self.async_write_ha_state()
