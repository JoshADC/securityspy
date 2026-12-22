"""Shared Entity definition for SecuritySpy Integration."""
from __future__ import annotations

import logging

from homeassistant.const import ATTR_ATTRIBUTION, MAJOR_VERSION, MINOR_VERSION
import homeassistant.helpers.device_registry as dr
from homeassistant.helpers.entity import Entity, DeviceInfo

from .const import (
    ATTR_BRAND,
    DEFAULT_ATTRIBUTION,
    DEFAULT_BRAND,
    DOMAIN,
    slugify_camera_name,
)
from .data import SecuritySpyData

_LOGGER = logging.getLogger(__name__)

# The device registry only accepts `via_device_id` from HA 2026.8 onward. Older
# cores take the `via_device` tuple, which is deprecated but still the only
# option there.
_SUPPORTS_VIA_DEVICE_ID = (MAJOR_VERSION, MINOR_VERSION) >= (2026, 8)


class SecuritySpyEntity(Entity):
    """Base class for SecuritySpy entities."""

    def __init__(
        self,
        secspy,
        secspy_data: SecuritySpyData,
        server_info,
        device_id,
        sensor_type,
    ):
        """Initialize the entity."""
        super().__init__()
        self.secspy = secspy
        self.secspy_data = secspy_data
        self._device_id = device_id
        self._sensor_type = sensor_type

        self._device_data = self.secspy_data.data[self._device_id]
        self._device_name = self._device_data["name"]
        self._camera_slug = slugify_camera_name(self._device_name)
        self._mac = f"{server_info['server_id']}_{self._camera_slug}"
        self._firmware_version = server_info["server_version"]
        self._server_id = server_info["server_id"]
        self._schedule_presets = server_info["schedule_presets"]
        self._device_type = self._device_data["type"]
        self._model = self._device_data["model"]
        self._server_ip = server_info["server_ip_address"]
        self._server_port = server_info["server_port"]
        self._use_ssl = server_info.get("use_ssl", False)

        self._attr_available = self.secspy_data.last_update_success
        if self._sensor_type is None:
            self._attr_unique_id = f"{self._camera_slug}_{self._server_id}"
        else:
            self._attr_unique_id = (
                f"{self._sensor_type}_{self._server_id}_{self._camera_slug}"
            )
        _scheme = "https" if self._use_ssl else "http"
        # HA 2026.9 dropped `via_device` from DeviceInfo (removed in 2027.8) in
        # favour of `via_device_id`. Passing the old parameter raises a RuntimeError
        # when HA cannot attribute the calling integration frame, which aborted the
        # camera entities at startup. Link to the NVR by registry id where the core
        # supports it, and fall back to the tuple form on older cores. The link is
        # passed to the constructor because DeviceInfo is a dataclass since HA
        # 2026.12, where setting a field by key is deprecated (removed in 2027.12).
        parent = {}
        if _SUPPORTS_VIA_DEVICE_ID:
            if server_device_id := server_info.get("server_device_id"):
                parent["via_device_id"] = server_device_id
        else:
            parent["via_device"] = (DOMAIN, self._server_id)
        self._attr_device_info = DeviceInfo(
            connections={(dr.CONNECTION_NETWORK_MAC, self._mac)},
            name=self._device_name,
            manufacturer=DEFAULT_BRAND,
            model=self._model,
            sw_version=self._firmware_version,
            configuration_url=f"{_scheme}://{self._server_ip}:{self._server_port}/camerasettings?cameraNum={self._device_id}",
            **parent,
        )

    @property
    def extra_state_attributes(self):
        """Return the device state attributes."""
        return {
            ATTR_ATTRIBUTION: DEFAULT_ATTRIBUTION,
            ATTR_BRAND: DEFAULT_BRAND,
        }

    async def async_added_to_hass(self):
        """When entity is added to hass."""
        await super().async_added_to_hass()
        self.async_on_remove(
            self.secspy_data.async_subscribe_device_id(
                self._device_id, self.async_write_ha_state
            )
        )
