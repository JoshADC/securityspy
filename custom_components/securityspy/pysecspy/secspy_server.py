"""Module to communicate with the SecuritySpy API."""
import asyncio
import json as pjson
import logging
import time
from base64 import b64encode
from datetime import datetime

import aiohttp
import xmltodict
from aiohttp import client_exceptions

from .const import (
    CAMERA_MESSAGES,
    DEVICE_UPDATE_INTERVAL_SECONDS,
    EVENT_MESSAGES,
    OBJECT_EVENT_MERGE_SECONDS,
    RECORDING_TYPE_ACTION,
    RECORDING_TYPE_CONTINUOUS,
    RECORDING_TYPE_MOTION,
    SERVER_ID,
    SERVER_NAME,
    TRIGGER_MESSAGES,
    WEBSOCKET_CHECK_INTERVAL_SECONDS,
)
from .errors import CaptureNotFound, InvalidCredentials, RequestError
from .secspy_captures import (
    CAPLIST_ALL_MOVIES,
    GETFILE,
    GETPREVIEW,
    CapturedFile,
    capture_path,
)
from .secspy_data import (
    PROCESSED_EVENT_EMPTY,
    SecspyDeviceStateMachine,
    SecspyEventStateMachine,
    camera_event_from_ws_frames,
    camera_update_from_ws_frames,
    event_from_ws_frames,
    object_events_from_reason,
    process_camera,
    top_classify_reason,
)

DEFAULT_SNAPSHOT_WIDTH = 1920
DEFAULT_SNAPSHOT_HEIGHT = 1080

_LOGGER = logging.getLogger(__name__)

# Event fields of a camera that has no classification yet.
EMPTY_DETECTION = {
    "reason": None,
    "event_score_human": 0,
    "event_score_vehicle": 0,
    "event_score_animal": 0,
}


def fit_snapshot_size(
    native_width: int,
    native_height: int,
    width: int | None,
    height: int | None,
) -> tuple[int, int] | None:
    """Fit the camera's native frame inside the requested box, keeping its aspect ratio.

    SecuritySpy renders ++image at exactly the width/height given, so passing HA's
    box hints through verbatim stretches any camera whose aspect differs from the
    box. Returns None when no size parameters should be sent: no hints, native
    size unknown, or the box is at least native size (never upscale; HA downsizes
    the native image itself if it still needs to).
    """
    if native_width <= 0 or native_height <= 0 or not (width or height):
        return None
    scale = min(
        width / native_width if width else 1.0,
        height / native_height if height else 1.0,
    )
    if scale >= 1.0:
        return None
    return (
        max(1, round(native_width * scale)),
        max(1, round(native_height * scale)),
    )


def _as_int(value) -> int:
    """Parse a systemInfo dimension; missing or garbage means unknown (0)."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _int_or_none(value) -> int | None:
    """Parse a systemInfo number where 0 is a real value, so unknown is None."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


class SecSpyServer:
    """Updates device states and attributes."""

    # pylint: disable=too-many-instance-attributes

    def __init__(
        self,
        session: aiohttp.ClientSession,
        host: str,
        port: int,
        username: str,
        password: str,
        min_classify_score: int = 50,
        use_ssl: bool = False,
        verify_ssl: bool = False,
    ):
        """Initialize the SecuritySpy client."""
        self._host = host
        self._port = port
        self._username = username
        self._password = password
        self._min_classify_score = min_classify_score
        self._use_ssl = use_ssl
        self._verify_ssl = verify_ssl
        self._ssl_context = None if not use_ssl else verify_ssl
        self._base_url = (
            f"https://{host}:{port}" if self._use_ssl else f"http://{host}:{port}"
        )
        self._token = b64encode(
            bytes(f"{self._username}:{self._password}", "utf-8")
        ).decode()
        self.headers = {"Content-Type": "text/xml"}
        self._last_device_update_time = 0
        self._last_websocket_check = 0
        self._device_state_machine = SecspyDeviceStateMachine()
        self._event_state_machine = SecspyEventStateMachine()
        self.server_credential = {
            "host": self._host,
            "port": self._port,
            "token": self._token,
            "use_ssl": self._use_ssl,
        }

        self._processed_data = {}
        self.last_update_id = None

        self.req = session
        self._file_subscriptions = []
        self.headers = None
        self.ws_session = None
        self.ws_connection = None
        self.ws_task = None
        self._ws_subscriptions = []
        self._object_event_subscriptions = []
        self._last_object_events = {}
        self._is_first_update = True
        self._signal_stop = False
        # Newest classification per camera, so that one camera's lines do not
        # change what another camera shows.
        self._detections = {}

    @property
    def devices(self):
        """Return the processed device data."""
        return self._processed_data

    async def update(self, force_camera_update=False) -> dict:
        """Update the status of devices."""

        current_time = time.time()
        device_update = False
        if (
            force_camera_update
            or (current_time - DEVICE_UPDATE_INTERVAL_SECONDS)
            > self._last_device_update_time
        ):
            _LOGGER.debug("Doing device update")
            device_update = True
            await self._get_device_list(not self.ws_connection)
            self._last_device_update_time = current_time
        else:
            _LOGGER.debug("Skipping device update")

        if (
            current_time - WEBSOCKET_CHECK_INTERVAL_SECONDS
        ) > self._last_websocket_check:
            _LOGGER.debug("Checking websocket")
            self._last_websocket_check = current_time
            await self.async_connect_ws()

        if self.ws_connection or self._last_websocket_check == current_time:
            _LOGGER.debug("Skipping update since websocket is active.")
            return self._processed_data if device_update else {}

    async def async_connect_ws(self):
        """Connect the websocket."""
        if self.ws_connection is not None:
            return

        if self.ws_task is not None:
            try:
                self.ws_task.cancel()
                self.ws_connection = None
            except Exception:
                _LOGGER.exception("Could not cancel ws_task")
        self.ws_task = asyncio.ensure_future(self._setup_streamreader())

    async def async_disconnect_ws(self):
        """Disconnect the event stream."""
        if self.ws_connection is not None:
            self.ws_connection.close()
            self.ws_connection = None
        if self.ws_session is not None:
            await self.ws_session.close()
            self.ws_session = None

    async def _get_device_list(self, include_events) -> None:
        """Get a list of devices connected to the NVR."""

        system_uri = f"{self._base_url}/systemInfo?auth={self._token}"
        response = await self.req.get(
            system_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Fetching Camera List failed: {response.status} - Reason: {response.reason}"
            )
        data = await response.read()
        json_raw = xmltodict.parse(data)
        json_response = pjson.loads(pjson.dumps(json_raw))
        server_id = json_response["system"]["server"]["uuid"]

        self._process_cameras_json(json_response, server_id, include_events)

        self._is_first_update = False

    async def _get_server_information(self) -> None:
        """Return information about the SecuritySpy Server."""

        system_uri = f"{self._base_url}/systemInfo?auth={self._token}"
        response = await self.req.get(
            system_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Fetching Server Information failed: {response.status} - Reason: {response.reason}"
            )

        data = await response.read()
        json_raw = xmltodict.parse(data)
        json_response = pjson.loads(pjson.dumps(json_raw))
        nvr = json_response["system"]["server"]
        sys_info = json_response["system"]
        sched_preset = sys_info.get("schedulepresetlist")
        presets = []
        if sched_preset is not None:
            raw_presets = sched_preset.get("schedulepreset")
            if raw_presets is not None:
                if isinstance(raw_presets, list):
                    presets = raw_presets
                else:
                    # xmltodict returns a single dict when there is only one preset
                    presets = [raw_presets]

        return {
            SERVER_NAME: nvr["server-name"],
            "server_version": nvr["version"],
            SERVER_ID: nvr["uuid"],
            "server_ip_address": nvr["ip1"],
            "schedule_presets": presets,
            "server_port": self._port,
            "use_ssl": self._use_ssl,
            # Seconds from UTC now. caplist gives local times, so this shows
            # whether the server's time zone matches Home Assistant's.
            "utc_offset": _int_or_none(nvr.get("seconds-from-gmt")),
        }

    async def get_unique_id(self) -> None:
        """Get a Unique ID for this NVR."""

        return await self._get_server_information()[SERVER_ID]

    async def get_server_information(self):
        """Return server information for this NVR."""
        return await self._get_server_information()

    async def get_snapshot_image(
        self,
        camera_id: str,
        width: int | None = None,
        height: int | None = None,
        fit: bool = False,
    ) -> bytes:
        """Return a snapshot image from the specified camera."""
        if not fit:
            # Default: byte-for-byte the request every release before this one
            # sent. SecuritySpy renders ++image at exactly the size asked for,
            # so a camera whose aspect differs from HA's box comes back
            # distorted -- but that is the look existing dashboards were built
            # against, and wide multi-sensor cameras read better filling the
            # card than letterboxed into a strip. Opt into `fit` per camera.
            size = (
                width or DEFAULT_SNAPSHOT_WIDTH,
                height or DEFAULT_SNAPSHOT_HEIGHT,
            )
        else:
            device = self._processed_data.get(camera_id, {})
            size = fit_snapshot_size(
                _as_int(device.get("image_width")),
                _as_int(device.get("image_height")),
                width,
                height,
            )
        size_params = f"&width={size[0]}&height={size[1]}" if size else ""

        image_uri = f"{self._base_url}/image?cameraNum={camera_id}{size_params}&quality=75&auth={self._token}"

        response = await self.req.get(
            image_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Fetching Snapshot Image failed: {response.status} - Reason: {response.reason}"
            )
        return await response.read()

    async def get_latest_motion_recording(self, camera_id: str) -> bytes:
        """Return the latest motion recording file."""

        # Get the latest file name
        file_uri = f"{self._base_url}/download?cameraNum={camera_id}&mcFilesCheck=1&ageText=1&results=1&format=xml&auth={self._token}"
        response = await self.req.get(
            file_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Fetching Recording files failed: {response.status} - Reason: {response.reason}"
            )
        json_raw = xmltodict.parse(await response.read())
        json_response = pjson.loads(pjson.dumps(json_raw))
        download_url = json_response["feed"]["entry"]["link"]["@href"]

        # Retrieve the file
        video_uri = f"{self._base_url}/{download_url}?auth={self._token}"
        _LOGGER.debug("VIDEO URI: %s", video_uri)

        response = await self.req.get(
            video_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Fetching Video Recording failed: {response.status} - Reason: {response.reason}"
            )
        return await response.read()

    @property
    def _auth_header(self) -> dict[str, str]:
        # A header, not the auth= parameter, keeps the credentials out of URLs
        # that aiohttp and the proxy views may log.
        return {"Authorization": f"Basic {self._token}"}

    @staticmethod
    def _raise_for_capture_status(response: aiohttp.ClientResponse, what: str) -> None:
        # SecuritySpy answers a request it can't authorise with a redirect to its
        # login page, so redirects are not followed and count as a login failure.
        if 300 <= response.status < 400 or response.status in (401, 403):
            raise InvalidCredentials(f"{what}: not authorised ({response.status})")
        if response.status == 404:
            raise CaptureNotFound(f"{what}: not found")
        raise RequestError(f"{what} failed: {response.status} {response.reason}")

    async def get_capture_list(
        self,
        camera_ids: list[str],
        start_date: str,
        end_date: str | None = None,
        file_filter: int = CAPLIST_ALL_MOVIES,
    ) -> list[CapturedFile]:
        """Return the captured files of the cameras, newest first.

        Dates are YYYY-MM-DD in the server's time zone; without end_date only
        start_date is listed. The server stops at about 10,000 files.
        """
        params = {
            "cams": ",".join(camera_ids),
            "startDate": start_date,
            "filter": str(file_filter),
        }
        if end_date is not None:
            params["endDate"] = end_date
        async with self.req.get(
            f"{self._base_url}/caplist",
            params=params,
            headers=self._auth_header,
            ssl=self._ssl_context,
            allow_redirects=False,
        ) as response:
            # Without a login, caplist sends the login page with status 200.
            if response.status == 200 and response.content_type != "application/json":
                raise InvalidCredentials("Listing captured files: not authorised")
            if response.status != 200:
                self._raise_for_capture_status(response, "Listing captured files")
            return [CapturedFile.from_caplist(item) for item in await response.json()]

    async def get_capture_preview(
        self, camera_id: str, date: str, name: str, archive: bool = False
    ) -> bytes:
        """Return the JPEG preview of a captured movie."""
        async with self.req.get(
            f"{self._base_url}/{capture_path(GETPREVIEW, camera_id, date, name)}",
            params={"archive": str(int(archive))},
            headers=self._auth_header,
            ssl=self._ssl_context,
            allow_redirects=False,
        ) as response:
            if response.status != 200:
                self._raise_for_capture_status(response, "Fetching preview")
            return await response.read()

    async def open_capture_file(
        self,
        camera_id: str,
        date: str,
        name: str,
        archive: bool = False,
        range_header: str | None = None,
        session_id: str | None = None,
    ) -> aiohttp.ClientResponse:
        """Start the download of a captured movie.

        Returns the response with status 200, 206 or 416 (range not
        satisfiable); the caller reads it and must release it.
        """
        params = {"archive": str(int(archive))}
        if session_id:
            params["session-id"] = session_id
        headers = self._auth_header
        if range_header:
            headers["Range"] = range_header
        response = await self.req.get(
            f"{self._base_url}/{capture_path(GETFILE, camera_id, date, name)}",
            params=params,
            headers=headers,
            ssl=self._ssl_context,
            allow_redirects=False,
            # An hour of continuous capture is several GB: no total timeout,
            # only one for a stalled connection.
            timeout=aiohttp.ClientTimeout(total=None, sock_connect=15, sock_read=60),
        )
        if response.status not in (200, 206, 416):
            response.release()
            self._raise_for_capture_status(response, "Fetching movie")
        return response

    async def set_arm_mode(self, camera_id: str, mode: str, enabled: bool) -> bool:
        """Set the camera arming mode.

        Valid inputs for mode: action, on_motion, continuous. Valid input for value is True or False.
        """

        schedule = 1 if enabled else 0

        if mode in RECORDING_TYPE_ACTION:
            rec_mode = "A"
            json_id = "recording_mode_a"

        if mode in RECORDING_TYPE_MOTION:
            rec_mode = "M"
            json_id = "recording_mode_m"

        if mode in RECORDING_TYPE_CONTINUOUS:
            rec_mode = "C"
            json_id = "recording_mode_c"

        cam_uri = f"{self._base_url}/setSchedule?cameraNum={camera_id}&schedule={schedule}&override=0&mode={rec_mode}&auth={self._token}"

        response = await self.req.get(
            cam_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Setting Arming mode failed: {response.status} - Reason: {response.reason}"
            )

        self._processed_data[camera_id][json_id] = enabled
        return True

    async def enable_schedule_preset(self, schedule_id: str) -> bool:
        """Enable a schedule preset.

        Valid input for schedule_id is a preset id. Format: setPreset?id=X
        """

        cam_uri = f"{self._base_url}/setPreset?id={schedule_id}&auth={self._token}"

        response = await self.req.get(
            cam_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Setting Schedule Preset failed: {response.status} - Reason: {response.reason}"
            )

        return True

    async def set_ptz_preset(self, camera_id: str, preset_id: str, speed: int=50) -> bool:
        """Set a PTZ Preset."""
        cam_uri = f"{self._base_url}/ptz/command?cameraNum={camera_id}&command={preset_id}&speed={speed}&auth={self._token}"

        response = await self.req.get(
            cam_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Setting PTZ Preset failed: {response.status} - Reason: {response.reason}"
            )

        return True

    async def get_camera_settings(self, camera_id: str) -> dict:
        """Fetch per-camera settings from /settings-cameras (XML)."""
        cam_uri = f"{self._base_url}/settings-cameras?cameraNum={camera_id}&format=xml&auth={self._token}"
        response = await self.req.get(
            cam_uri,
            headers=self.headers,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Fetching camera settings failed: {response.status} - Reason: {response.reason}"
            )
        data = await response.read()
        import xml.etree.ElementTree as ET
        root = ET.fromstring(data)
        return {child.tag: child.text for child in root}

    async def set_camera_setting(self, camera_id: str, setting: str, value) -> bool:
        """Set a single camera setting via POST to /settings-cameras."""
        cam_uri = f"{self._base_url}/settings-cameras"
        headers = {"Authorization": f"Basic {self._token}"}
        data = f"cameraNum={camera_id}&{setting}={value}"

        response = await self.req.post(
            cam_uri,
            headers=headers,
            data=data,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Setting camera setting failed: {response.status} - Reason: {response.reason}"
            )
        return True

    async def enable_camera(self, camera_id: str, enabled: bool) -> bool:
        """Enable or disable the camera.

        Valid input for enabled is True or False.
        """

        _enable = 1 if enabled else 0

        cam_uri = f"{self._base_url}/settings-cameras"
        headers = {"Authorization": f"Basic {self._token}"}
        data = f"cameraNum={camera_id}&enabled={_enable}"

        response = await self.req.post(
            cam_uri,
            headers=headers,
            data=data,
            ssl=self._ssl_context,
        )
        if response.status != 200:
            raise RequestError(
                f"Enable/Disable camera failed: {response.status} - Reason: {response.reason}"
            )

        self._processed_data[camera_id]["enabled"] = enabled
        return True

    def _process_cameras_json(self, json_response, server_id, include_events):
        items = json_response["system"]["cameralist"]["camera"]
        cameras = []
        if not isinstance(items, frozenset | list | set | tuple):
            cameras.append(items)
        else:
            cameras = items

        for camera in cameras:
            camera_id = camera["number"]
            _LOGGER.debug("Processing Camera %s", camera_id)
            if self._is_first_update:
                self._update_device(camera_id, PROCESSED_EVENT_EMPTY)
                camera.setdefault("enabled", "yes")
            self._device_state_machine.update(camera_id, camera)
            self._update_device(
                camera_id,
                process_camera(
                    server_id,
                    self.server_credential,
                    camera,
                    include_events or self._is_first_update,
                ),
            )

    def _update_device(self, device_id, processed_update):
        """Update internal state of a device."""
        self._processed_data.setdefault(device_id, {}).update(processed_update)

    def _reset_device_events(self) -> None:
        """Reset device events between device updates."""
        for device_id in self._processed_data:
            self._update_device(device_id, PROCESSED_EVENT_EMPTY)

    async def _setup_streamreader(self):
        """Set up the event stream reader."""
        url = f"{self._base_url}/eventStream?version=3&format=multipart&auth={self._token}"
        timeout = aiohttp.ClientTimeout(
            total=None, connect=None, sock_connect=None, sock_read=None
        )
        if not self.ws_session:
            self.ws_session = aiohttp.ClientSession(timeout=timeout)
        _LOGGER.debug("Receiving from: %s", url)

        self.ws_connection = await self.ws_session.request("get", url, ssl=self._ssl_context)
        try:
            async for msg in self.ws_connection.content:
                if self.ws_connection.closed:
                    break
                data = msg.decode("UTF-8").strip()
                if data[:14].isnumeric():
                    try:
                        self._process_ws_message(data)
                    except Exception as err:
                        _LOGGER.warning(
                            "Error processing stream message, skipping: %s", err
                        )
                        continue
                await asyncio.sleep(0)
        except client_exceptions.ClientConnectionError:
            return
        except Exception as ed:
            _LOGGER.warning("Event stream died from unhandled error: %s", ed)
            return
        finally:
            _LOGGER.warning("Event stream disconnected, will reconnect on next refresh")
            self.ws_connection = None
            if self.ws_session is not None:
                await self.ws_session.close()
                self.ws_session = None

    def subscribe_file_events(self, file_callback):
        """Subscribe to movie files that the server closes.

        The callback gets the camera number and the file's path on the server.
        Returns a callback that will unsubscribe.
        """

        def _unsub_file_callback():
            self._file_subscriptions.remove(file_callback)

        self._file_subscriptions.append(file_callback)
        return _unsub_file_callback

    def subscribe_websocket(self, ws_callback):
        """Subscribe to websocket events.

        Returns a callback that will unsubscribe.
        """

        def _unsub_ws_callback():
            self._ws_subscriptions.remove(ws_callback)

        _LOGGER.debug("Adding subscription: %s", ws_callback)
        self._ws_subscriptions.append(ws_callback)
        return _unsub_ws_callback

    def subscribe_object_events(self, object_callback):
        """Subscribe to arrival and departure events.

        The callback gets the camera number and the event type. Returns a
        callback that will unsubscribe.
        """

        def _unsub_object_callback():
            self._object_event_subscriptions.remove(object_callback)

        self._object_event_subscriptions.append(object_callback)
        return _unsub_object_callback

    def _fire_object_events(self, camera_id, trigger, time_stamp, reason):
        """Send the arrivals and departures in a trigger reason to subscribers.

        An event the other trigger mode already sent for this camera moments ago
        is the same arrival, so it is not sent again. Repeats from one mode are
        always sent.
        """
        try:
            when = datetime.strptime(time_stamp, "%Y%m%d%H%M%S").timestamp()
        except ValueError:
            when = None
        for event_type in object_events_from_reason(reason):
            key = (camera_id, event_type)
            last = self._last_object_events.get(key)
            if (
                when is not None
                and last is not None
                and last[0] != trigger
                and last[1] is not None
                and 0 <= when - last[1] <= OBJECT_EVENT_MERGE_SECONDS
            ):
                continue
            self._last_object_events[key] = (trigger, when)
            for subscriber in self._object_event_subscriptions:
                subscriber(camera_id, event_type)

    def _process_ws_message(self, msg):
        """Process websocket messages."""

        # pylint: disable=too-many-branches
        # _LOGGER.debug("MSG: %s", msg)

        action_array = msg.split(" ")
        action_key = action_array[3]
        if action_key in TRIGGER_MESSAGES and len(action_array) > 4:
            self._fire_object_events(
                action_array[2], action_key, action_array[0], action_array[4]
            )
        model_key = None
        if action_key in CAMERA_MESSAGES:
            model_key = "camera"
        if action_key in EVENT_MESSAGES:
            model_key = "event"
        if action_key == "FILE" and len(action_array) > 4:
            # The path can contain spaces.
            path = msg.split(" ", 4)[4]
            for subscriber in self._file_subscriptions:
                subscriber(action_array[2], path)
            return

        if model_key not in ("event", "camera"):
            return

        action_json = {}
        data_json = {}

        if model_key == "camera":
            action_json = {
                "modelKey": "camera",
                "id": action_array[2],
            }
            if action_key == "ARM_A":
                data_json = {
                    "recordingSettings_A": True,
                }
            if action_key == "ARM_C":
                data_json = {
                    "recordingSettings_C": True,
                }
            if action_key == "ARM_M":
                data_json = {
                    "recordingSettings_M": True,
                }
            if action_key == "DISARM_A":
                data_json = {
                    "recordingSettings_A": False,
                }
            if action_key == "DISARM_C":
                data_json = {
                    "recordingSettings_C": False,
                }
            if action_key == "DISARM_M":
                data_json = {
                    "recordingSettings_M": False,
                }
            # if action_key == "ONLINE":
            #     data_json = {
            #         "online": True,
            #     }
            # if action_key == "OFFLINE":
            #     data_json = {
            #         "online": False,
            #     }

            self._process_camera_ws_message(action_json, data_json)
            return

        if model_key == "event":
            if action_key == "ONLINE":
                data_json = {
                    "type": "online",
                    "camera": action_array[2],
                    "isOnline": True,
                }
                action_json = {
                    "modelKey": "event",
                    "action": "add",
                    "id": action_array[2],
                }
            if action_key == "OFFLINE":
                data_json = {
                    "type": "online",
                    "camera": action_array[2],
                    "isOnline": False,
                }
                action_json = {
                    "modelKey": "event",
                    "action": "add",
                    "id": action_array[2],
                }

            if action_key == "TRIGGER_M":
                detection = self._detection(action_array[2])
                detection["reason"] = action_array[4]
                data_json = {
                    "type": "motion",
                    "start": action_array[0],
                    "camera": action_array[2],
                    **detection,
                    "isMotionDetected": True,
                    "isOnline": True,
                }
                action_json = {
                    "modelKey": "event",
                    "action": "add",
                    "id": action_array[2],
                }

            if action_key == "MOTION":
                data_json = {
                    "type": "motion",
                    "start": action_array[0],
                    "camera": action_array[2],
                    **self._detection(action_array[2]),
                    "isMotionDetected": True,
                    "isOnline": True,
                }
                action_json = {
                    "modelKey": "event",
                    "action": "add",
                    "id": action_array[2],
                }

            if action_key == "MOTION_END":
                self._detections.pop(action_array[2], None)
                data_json = {
                    "type": "motion",
                    "end": action_array[0],
                    "camera": action_array[2],
                    "isMotionDetected": False,
                    # All of them: this update merges into the stored event.
                    **EMPTY_DETECTION,
                    "isOnline": True,
                }
                action_json = {
                    "modelKey": "event",
                    "action": "update",
                    "id": action_array[2],
                }

            if action_key == "CLASSIFY":
                # Format: 20220828102950 69 0 CLASSIFY HUMAN 2 VEHICLE 1 ANIMAL 0
                _LOGGER.debug("CLASSIFY: %s", action_array)
                detection = self._detection(action_array[2])
                # Need to put this is, as animal reuires SS V5.5
                try:
                    detection["event_score_human"] = action_array[5]
                    detection["event_score_vehicle"] = action_array[7]
                    detection["event_score_animal"] = action_array[9]
                except Exception:
                    detection["event_score_animal"] = 0
                finally:
                    # Set the Event Object to the highest score
                    detection["reason"] = top_classify_reason(
                        detection["event_score_human"],
                        detection["event_score_vehicle"],
                        detection["event_score_animal"],
                    )

                data_json = {
                    "type": "motion",
                    "start": action_array[0],
                    "camera": action_array[2],
                    **detection,
                    "isOnline": True,
                }
                action_json = {
                    "modelKey": "event",
                    "action": "add",
                    "id": action_array[2],
                }

            self._process_event_ws_message(action_json, data_json)
            return

        raise ValueError(f"Unexpected model key: {model_key}")

    def _detection(self, camera_id):
        """Return the newest classification of a camera, as event fields."""
        return self._detections.setdefault(camera_id, dict(EMPTY_DETECTION))

    def _process_camera_ws_message(self, action_json, data_json):
        """Process a decoded camera websocket message."""
        camera_id, processed_camera = camera_update_from_ws_frames(
            self._device_state_machine,
            self.server_credential,
            action_json,
            data_json,
        )

        if camera_id is None:
            return

        if not processed_camera["recording_mode_m"]:
            processed_event = camera_event_from_ws_frames(
                self._device_state_machine, action_json, data_json
            )
            if processed_event is not None:
                _LOGGER.debug("Processed camera motion event: %s", processed_event)
                processed_camera.update(processed_event)
        if not processed_camera["recording_mode_c"]:
            processed_event = camera_event_from_ws_frames(
                self._device_state_machine, action_json, data_json
            )
            if processed_event is not None:
                _LOGGER.debug("Processed camera continuous event: %s", processed_event)
                processed_camera.update(processed_event)
        if not processed_camera["recording_mode_a"]:
            processed_event = camera_event_from_ws_frames(
                self._device_state_machine, action_json, data_json
            )
            if processed_event is not None:
                _LOGGER.debug("Processed camera action event: %s", processed_event)
                processed_camera.update(processed_event)

        self.fire_event(camera_id, processed_camera)

    def _process_event_ws_message(self, action_json, data_json):
        """Process a decoded event websocket message."""
        device_id, processed_event = event_from_ws_frames(
            self._event_state_machine, action_json, data_json
        )

        if device_id is None:
            return

        _LOGGER.debug("Procesed event: %s", processed_event)

        self.fire_event(device_id, processed_event)

    def fire_event(self, device_id, processed_event):
        """Update device data and notify subscribers of the event."""
        self._update_device(device_id, processed_event)

        for subscriber in self._ws_subscriptions:
            subscriber({device_id: self._processed_data[device_id]})
