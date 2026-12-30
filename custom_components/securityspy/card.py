"""Serve the events card and the list of clips it shows."""
from __future__ import annotations

from datetime import date, datetime, timedelta, tzinfo
from hashlib import sha256
import logging
from pathlib import Path
import re
from typing import Any

from aiohttp import ClientError
from homeassistant.components import websocket_api
from homeassistant.components.frontend import add_extra_js_url
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect, async_dispatcher_send
from homeassistant.util import dt as dt_util
import voluptuous as vol

from .const import DOMAIN
from .media_source import (
    camera_entity_id,
    camera_name,
    file_identifier,
    file_objects,
)
from .pysecspy.errors import SecuritySpyError
from .pysecspy.secspy_captures import CAPLIST_MOTION, CapturedFile
from .views import async_generate_preview_url

try:
    from homeassistant.components.http import StaticPathConfig
except ImportError:
    # New in HA 2024.7, and hacs.json allows 2024.4: without this no camera loads there.
    StaticPathConfig = None

_LOGGER = logging.getLogger(__name__)

CARD_SETUP = f"{DOMAIN}_card_setup"
CARD_FILE = Path(__file__).parent / "frontend" / "securityspy-events-card.js"
CARD_URL = "/securityspy_static/securityspy-events-card.js"
# Longest span one request can list, to keep the response and the server's work small.
MAX_SPAN = timedelta(days=2)
SIGNAL_CLIP_CLOSED = f"{DOMAIN}_clip_closed"
# The capture type in a file name: "2026-06-20 18-26-21 M Driveway.m4v" is a motion
# clip, "2026-06-20 19 C Driveway.m4v" an hour of continuous recording.
_CAPTURE_TYPE = re.compile(r"\S+ \S+ ([A-Z]) ")
# SecuritySpy also closes snapshot images, which the card does not list.
_VIDEO_SUFFIXES = (".m4v", ".mov", ".mp4")


def _file_digest(path: Path) -> str:
    return sha256(path.read_bytes()).hexdigest()[:12]


async def async_setup_card(hass: HomeAssistant) -> None:
    """Serve the card and its websocket command once, however many servers are set up."""
    if hass.data.get(CARD_SETUP):
        return
    hass.data[CARD_SETUP] = True
    websocket_api.async_register_command(hass, websocket_clips)
    websocket_api.async_register_command(hass, websocket_subscribe_clips)
    try:
        digest = await hass.async_add_executor_job(_file_digest, CARD_FILE)
    except OSError as err:
        # A manual install can leave the file out: the cameras must load without the card.
        _LOGGER.warning("The events card is not available: %s", err)
        return
    if StaticPathConfig is None:
        hass.http.register_static_path(CARD_URL, str(CARD_FILE), True)
    else:
        await hass.http.async_register_static_paths(
            [StaticPathConfig(CARD_URL, str(CARD_FILE), True)]
        )
    # The hash in the URL makes browsers and the frontend's service worker,
    # which cache by URL, load a changed card after an update.
    add_extra_js_url(hass, f"{CARD_URL}?v={digest}")


@callback
def async_forward_closed_clips(
    hass: HomeAssistant, entry_id: str, nvr
) -> CALLBACK_TYPE:
    """Tell the open cards when this server closes a clip; return the unsubscribe."""

    @callback
    def forward(camera_id: str, path: str) -> None:
        name = path.rsplit("/", 1)[-1]
        if not name.lower().endswith(_VIDEO_SUFFIXES):
            return
        capture = _CAPTURE_TYPE.match(name)
        # The card lists only motion clips. A video with an unknown name is sent: one more list is cheap.
        if capture and capture[1] == "C":
            return
        entry_data = hass.data.get(DOMAIN, {}).get(entry_id)
        entity_id = (
            camera_entity_id(er.async_get(hass), entry_data, camera_id)
            if entry_data
            else None
        )
        async_dispatcher_send(hass, SIGNAL_CLIP_CLOSED, entity_id)

    return nvr.subscribe_file_events(forward)


@callback
def async_warn_on_time_zone(server_info: dict[str, Any]) -> None:
    """Log a warning if the server's clock is not in Home Assistant's time zone."""
    server = server_info.get("utc_offset")
    local = dt_util.now().utcoffset()
    if server is None or local is None or server == int(local.total_seconds()):
        return
    _LOGGER.warning(
        "SecuritySpy is %+.1f h from UTC and Home Assistant is %+.1f h. The events "
        "card shows the times of SecuritySpy's clips in Home Assistant's time zone, "
        "so they are wrong until both use the same time zone",
        server / 3600,
        local.total_seconds() / 3600,
    )


def file_start(file: CapturedFile, time_zone: tzinfo) -> datetime:
    """Return when a captured file starts.

    caplist gives the server's date and seconds since its midnight. They are read
    as clock time in Home Assistant's time zone, which must be the server's (see
    async_warn_on_time_zone). Not checked on the days when the clocks change.
    """
    day = date.fromisoformat(file.date)
    hours, rest = divmod(file.start, 3600)
    return datetime(
        day.year, day.month, day.day, hours, rest // 60, rest % 60, tzinfo=time_zone
    )


def _home_time_zone() -> tzinfo:
    # dt_util.get_default_time_zone is newer than HA 2024.4, which hacs.json allows.
    return dt_util.now().tzinfo


def _time(value: Any) -> datetime:
    """Parse an ISO 8601 time; one without an offset is Home Assistant's local time."""
    parsed = dt_util.parse_datetime(value) if isinstance(value, str) else None
    if parsed is None:
        raise vol.Invalid(f"expected an ISO 8601 time, got {value!r}")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=_home_time_zone())
    return parsed


async def async_list_clips(
    nvr,
    entry_id: str,
    cameras: dict[str, tuple[str, str | None]],
    start: datetime,
    end: datetime,
    time_zone: tzinfo,
) -> list[tuple[datetime, dict[str, Any]]]:
    """Return the motion clips of the cameras that overlap start to end.

    cameras maps a camera ID to its name and camera entity ID. Each clip comes
    with its start time, to sort by.
    """
    # From the day before: a clip that starts before midnight can run into the span.
    first = (start.astimezone(time_zone) - timedelta(days=1)).date()
    last = end.astimezone(time_zone).date()
    files = await nvr.get_capture_list(
        list(cameras), first.isoformat(), last.isoformat(), CAPLIST_MOTION
    )
    clips = []
    for file in files:
        begin = file_start(file, time_zone)
        if begin >= end or begin + timedelta(seconds=file.duration) <= start:
            continue
        name, entity_id = cameras.get(file.camera_id, (f"Camera {file.camera_id}", None))
        clips.append(
            (
                begin,
                {
                    "camera": name,
                    "entity_id": entity_id,
                    "start": begin.isoformat(),
                    "duration": file.duration,
                    "objects": file_objects(file),
                    "recording": file.recording,
                    "file_name": file.name,
                    "media_content_id": f"media-source://{DOMAIN}/{file_identifier(entry_id, file)}",
                    "thumbnail": async_generate_preview_url(
                        entry_id, file.camera_id, file.date, file.archive, file.name
                    ),
                },
            )
        )
    return clips


@websocket_api.websocket_command(
    {
        vol.Required("type"): "securityspy/clips",
        vol.Required("start"): _time,
        vol.Required("end"): _time,
        vol.Optional("entity_ids"): [str],
    }
)
@websocket_api.async_response
async def websocket_clips(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """List the motion clips of all servers, or of some cameras, oldest first."""
    start, end = msg["start"], msg["end"]
    if not start < end <= start + MAX_SPAN:
        connection.send_error(
            msg["id"],
            websocket_api.ERR_INVALID_FORMAT,
            f"end must be after start, and at most {MAX_SPAN} later",
        )
        return
    wanted = set(msg.get("entity_ids") or ())
    registry = er.async_get(hass)
    time_zone = _home_time_zone()
    clips: list[tuple[datetime, dict[str, Any]]] = []
    # A copy: a server that reloads during a request changes the dict.
    for entry_id, entry_data in list(hass.data.get(DOMAIN, {}).items()):
        cameras = {}
        for camera_id in entry_data["secspy_data"].data:
            entity_id = camera_entity_id(registry, entry_data, camera_id)
            if not wanted or entity_id in wanted:
                cameras[camera_id] = (camera_name(entry_data, camera_id), entity_id)
        if not cameras:
            continue
        try:
            clips += await async_list_clips(
                entry_data["nvr"], entry_id, cameras, start, end, time_zone
            )
        except (SecuritySpyError, ClientError, TimeoutError) as err:
            connection.send_error(
                msg["id"], "request_failed", f"SecuritySpy could not list its clips: {err}"
            )
            return
    clips.sort(key=lambda clip: (clip[0], clip[1]["camera"]))
    connection.send_result(msg["id"], {"clips": [clip for _, clip in clips]})


@websocket_api.websocket_command({vol.Required("type"): "securityspy/clips/subscribe"})
@callback
def websocket_subscribe_clips(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Send an event with the camera entity ID each time a server closes a motion clip."""

    @callback
    def forward(entity_id: str | None) -> None:
        connection.send_message(
            websocket_api.event_message(msg["id"], {"entity_id": entity_id})
        )

    connection.subscriptions[msg["id"]] = async_dispatcher_connect(
        hass, SIGNAL_CLIP_CLOSED, forward
    )
    connection.send_result(msg["id"])
