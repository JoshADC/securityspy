"""The clip list behind the events card, from caplist responses."""
import asyncio
from datetime import datetime, timedelta
import logging
from pathlib import Path
import re
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import aiohttp
from fake_securityspy import FIXTURE, PASSWORD, USERNAME, FakeSecuritySpy
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
import pytest
import voluptuous as vol
from yarl import URL

from custom_components.securityspy import card
from custom_components.securityspy.card import (
    CARD_FILE,
    _time,
    async_forward_closed_clips,
    async_list_clips,
    async_warn_on_time_zone,
    file_start,
    websocket_clips,
    websocket_subscribe_clips,
)
from custom_components.securityspy.const import DOMAIN, slugify_camera_name
from custom_components.securityspy.media_source import SecuritySpyMediaSource
from custom_components.securityspy.pysecspy.secspy_captures import CapturedFile
from custom_components.securityspy.pysecspy.secspy_server import (
    SecSpyServer,
    _int_or_none,
)
from custom_components.securityspy.views import decode_name

LA = ZoneInfo("America/Los_Angeles")
ENTRY = "01KENTRY"
CAMERAS = {"4": ("Driveway", "camera.driveway")}
# The one clip of the day with a human, a vehicle and an animal; it is also the longest.
LONG_CLIP = max(FIXTURE["day_filter4"], key=lambda x: x["d"])
MIDNIGHT = datetime(2026, 6, 20, tzinfo=LA)


@pytest.fixture(autouse=True)
def _home_time_zone():
    dt_util.set_default_time_zone(LA)
    yield
    dt_util.set_default_time_zone(dt_util.UTC)


def _file(**changes):
    item = {"c": 4, "t": 3, "s": 66381, "d": 52, "i": 0, "g": 0, "m": 1.0,
            "f": "2026-06-20", "n": "2026-06-20 18-26-21 M Driveway.m4v",
            "a": 0, "u": 0, "z": 1.0, "o": 0} | changes
    return CapturedFile.from_caplist(item)


async def _list(start, end, cameras=CAMERAS):
    async with FakeSecuritySpy() as fake, aiohttp.ClientSession() as session:
        nvr = SecSpyServer(session, "127.0.0.1", fake.port, USERNAME, PASSWORD)
        clips = await async_list_clips(nvr, ENTRY, cameras, start, end, LA)
        return clips, fake.requests[-1].query


def test_file_start_is_clock_time_in_the_home_time_zone():
    """The date and seconds since midnight from caplist, as local clock time."""
    summer = file_start(_file(s=10 * 3600 + 48 * 60 + 49), LA)
    assert summer.isoformat() == "2026-06-20T10:48:49-07:00"
    winter = file_start(_file(f="2026-12-20", s=0), LA)
    assert winter.isoformat() == "2026-12-20T00:00:00-08:00"


def test_time_without_offset_is_home_time():
    """The card sends a night's hours without an offset; they are home time."""
    assert _time("2026-06-20T18:00:00").isoformat() == "2026-06-20T18:00:00-07:00"
    assert _time("2026-06-20T01:00:00Z").isoformat() == "2026-06-20T01:00:00+00:00"
    for bad in ("yesterday", 5, None):
        with pytest.raises(vol.Invalid):
            _time(bad)


def test_clips_are_the_ones_that_overlap_the_span():
    """Every motion clip that runs into the span, and no other."""
    lo = LONG_CLIP["s"] + 60
    hi = lo + 4 * 3600
    start, end = MIDNIGHT + timedelta(seconds=lo), MIDNIGHT + timedelta(seconds=hi)
    clips, query = asyncio.run(_list(start, end))
    expected = {x["n"] for x in FIXTURE["day_filter4"] if x["s"] < hi and x["s"] + x["d"] > lo}
    straddling = {x["n"] for x in FIXTURE["day_filter4"] if x["s"] < lo < x["s"] + x["d"]}
    assert straddling, "fixture has no clip across the start, so this would prove less"
    names = {decode_name(URL(clip["thumbnail"]).parts[-1]) for _, clip in clips}
    assert names == expected
    assert dict(query) == {
        "cams": "4", "startDate": "2026-06-19", "endDate": "2026-06-20", "filter": "4",
    }


def test_clip_fields_and_playback_id():
    """A clip names its camera, time and objects, and its ID plays in the media source."""
    clips, _ = asyncio.run(_list(MIDNIGHT, MIDNIGHT + timedelta(days=1)))
    start = MIDNIGHT + timedelta(seconds=LONG_CLIP["s"])
    clip = dict(clips)[start]
    assert clip["camera"] == "Driveway"
    assert clip["entity_id"] == "camera.driveway"
    assert clip["start"] == start.isoformat()
    assert clip["duration"] == LONG_CLIP["d"]
    assert clip["objects"] == ["human", "vehicle", "animal"]
    assert clip["recording"] is False
    assert clip["file_name"] == LONG_CLIP["n"]

    hass = SimpleNamespace(data={DOMAIN: {ENTRY: {"nvr": object()}}})
    identifier = clip["media_content_id"].removeprefix(f"media-source://{DOMAIN}/")
    play = asyncio.run(
        SecuritySpyMediaSource(hass).async_resolve_media(SimpleNamespace(identifier=identifier))
    )
    assert URL(play.url).parts[-1] == URL(clip["thumbnail"]).parts[-1]


class _Connection:
    def __init__(self):
        self.result = self.error = None
        self.messages = []
        self.subscriptions = {}

    def send_result(self, msg_id, result=None):
        self.result = result

    def send_message(self, message):
        self.messages.append(message)

    def send_error(self, msg_id, code, message):
        self.error = (code, message)


class _Registry:
    def async_get_entity_id(self, domain, platform, unique_id):
        return f"camera.{unique_id.rsplit('_', 1)[0]}"


def _slugs(names):
    return {cid: slugify_camera_name(name) for cid, name in names.items()}


async def _ws(msg, servers, change=None):
    """Run the command over real NVR clients, one per server, against the fake.

    change can alter the servers' data before the command runs.
    """
    async with FakeSecuritySpy() as fake, aiohttp.ClientSession() as session:
        data = {}
        for entry_id, (password, names) in servers.items():
            data[entry_id] = {
                "nvr": SecSpyServer(session, "127.0.0.1", fake.port, USERNAME, password),
                "server_info": {"server_id": entry_id.lower()},
                "secspy_data": SimpleNamespace(
                    data={cid: {"name": name} for cid, name in names.items()}
                ),
                "camera_slugs": _slugs(names),
            }
        if change:
            change(data)
        connection = _Connection()
        await websocket_clips.__wrapped__(
            SimpleNamespace(data={DOMAIN: data}), connection, {"id": 1, **msg}
        )
        return connection


def _span(hours):
    start = datetime(2026, 6, 20, 0, 0, tzinfo=LA)
    return {"start": start, "end": start + timedelta(hours=hours)}


@pytest.fixture
def _registry(monkeypatch):
    monkeypatch.setattr(card.er, "async_get", lambda hass: _Registry())


def test_command_merges_servers_oldest_first(_registry):
    """Clips of all servers in one list, by time, then camera name."""
    servers = {"E1": (PASSWORD, {"4": "Driveway"}), "E2": (PASSWORD, {"4": "Alley"})}
    connection = asyncio.run(_ws(_span(24), servers))
    clips = connection.result["clips"]
    assert len(clips) == 2 * len(FIXTURE["day_filter4"])
    keys = [(dt_util.parse_datetime(c["start"]), c["camera"]) for c in clips]
    assert keys == sorted(keys)
    assert {c["entity_id"] for c in clips} == {"camera.driveway", "camera.alley"}


def test_command_lists_only_the_wanted_cameras(_registry):
    """entity_ids narrows the request to those cameras' servers."""
    servers = {"E1": (PASSWORD, {"4": "Driveway"}), "E2": ("wrong", {"4": "Alley"})}
    connection = asyncio.run(_ws({**_span(24), "entity_ids": ["camera.driveway"]}, servers))
    assert {c["camera"] for c in connection.result["clips"]} == {"Driveway"}


def test_command_refuses_a_bad_span(_registry):
    """End before start, or a span over two days, is an error, not a huge list."""
    servers = {"E1": (PASSWORD, {"4": "Driveway"})}
    for span in (_span(-1), _span(0), _span(49)):
        connection = asyncio.run(_ws(span, servers))
        assert connection.error[0] == "invalid_format"
        assert connection.result is None


def test_command_reports_a_server_error(_registry):
    """A server that refuses the login gives an error, not a partial list."""
    servers = {"E1": (PASSWORD, {"4": "Driveway"}), "E2": ("wrong", {"4": "Alley"})}
    connection = asyncio.run(_ws(_span(24), servers))
    assert connection.error[0] == "request_failed"
    assert connection.result is None


def test_command_survives_the_reload_of_a_server(_registry):
    """An option change removes and adds a server's data while the other one answers."""
    servers = {"E1": (PASSWORD, {"4": "Driveway"}), "E2": (PASSWORD, {"4": "Alley"})}

    def change(data):
        nvr = data["E1"]["nvr"]
        real = nvr.get_capture_list

        async def unload_during_the_request(*args):
            data.pop("E2", None)
            return await real(*args)

        nvr.get_capture_list = unload_during_the_request

    connection = asyncio.run(_ws(_span(24), servers, change))
    assert "Driveway" in {c["camera"] for c in connection.result["clips"]}


def test_camera_with_no_name_yet_does_not_break_the_list(_registry):
    """A camera added in SecuritySpy has only event data until the next poll."""

    def change(data):
        entry = data["E1"]
        entry["nvr"].subscribe_websocket(entry["secspy_data"].data.update)
        entry["nvr"]._process_ws_message("20260620182713 43 9 MOTION 760 423 320 296")
        assert "name" not in entry["secspy_data"].data["9"]

    connection = asyncio.run(_ws(_span(24), {"E1": (PASSWORD, {"4": "Driveway"})}, change))
    assert {c["camera"] for c in connection.result["clips"]} == {"Driveway"}


def test_renamed_camera_keeps_its_entity(_registry):
    """The entity keeps the unique ID from setup, so a card with entities set keeps its clips."""

    def change(data):
        data["E1"]["secspy_data"].data["4"]["name"] = "Carport"

    msg = {**_span(24), "entity_ids": ["camera.driveway"]}
    connection = asyncio.run(_ws(msg, {"E1": (PASSWORD, {"4": "Driveway"})}, change))
    clips = connection.result["clips"]
    assert clips
    assert {(c["camera"], c["entity_id"]) for c in clips} == {("Carport", "camera.driveway")}


def _setup_card(monkeypatch, http, static_path_config):
    """Run the card's setup with a stand-in for HA's web server; return the script URLs."""
    urls = []
    monkeypatch.setattr(card, "StaticPathConfig", static_path_config)
    monkeypatch.setattr(card, "add_extra_js_url", lambda hass, url: urls.append(url))
    monkeypatch.setattr(card.websocket_api, "async_register_command", lambda *args: None)

    async def executor(func, *args):
        return func(*args)

    hass = SimpleNamespace(data={}, http=http, async_add_executor_job=executor)
    asyncio.run(card.async_setup_card(hass))
    return urls


def test_card_is_served_on_home_assistant_before_2024_7(monkeypatch):
    """hacs.json allows 2024.4, which has only register_static_path."""
    paths = []
    http = SimpleNamespace(register_static_path=lambda *args: paths.append(args))
    urls = _setup_card(monkeypatch, http, None)
    assert paths == [(card.CARD_URL, str(CARD_FILE), True)]
    assert len(urls) == 1


def test_missing_card_file_does_not_stop_the_cameras(monkeypatch, tmp_path, caplog):
    """A manual install can leave out the frontend folder: only the card is lost."""
    monkeypatch.setattr(card, "CARD_FILE", tmp_path / "missing.js")
    urls = _setup_card(monkeypatch, SimpleNamespace(), None)
    assert urls == []
    assert "missing.js" in caplog.text


def test_time_zone_warning(caplog):
    """A warning only when the server's UTC offset differs from Home Assistant's."""
    local = int(dt_util.now().utcoffset().total_seconds())
    with caplog.at_level(logging.WARNING):
        async_warn_on_time_zone({"utc_offset": local})
        async_warn_on_time_zone({"utc_offset": None})
        assert not caplog.records
        async_warn_on_time_zone({"utc_offset": local + 3600})
    assert len(caplog.records) == 1
    assert "time zone" in caplog.records[0].getMessage()


def test_utc_offset_parsing():
    """0 is a real offset; missing or garbage is unknown."""
    assert _int_or_none("-28800") == -28800
    assert _int_or_none("0") == 0
    assert _int_or_none(None) is None
    assert _int_or_none("abc") is None


def test_card_uses_only_stable_ha_elements():
    """HA removes its internal elements without notice; ha-card and ha-selector have stayed."""
    tags = set(re.findall(r"<(ha-[a-z-]+)", Path(CARD_FILE).read_text()))
    assert tags == {"ha-card", "ha-selector"}


# A stream line as SecuritySpy sends it when it closes a file; the path can hold spaces.
MOTION_FILE = "20260620182713 41 4 FILE /Volumes/My Disk/Driveway/2026-06-20/2026-06-20 18-26-21 M Driveway.m4v"
HOUR_FILE = "20260620190000 42 4 FILE /Volumes/My Disk/Driveway/2026-06-20/2026-06-20 18 C Driveway.m4v"
SNAPSHOT_FILE = "20260620182230 40 4 FILE /Volumes/My Disk/Driveway/2026-06-20/2026-06-20 18-22-30 Driveway.jpg"


def test_stream_sends_closed_files_to_subscribers():
    """The camera number and the whole path, spaces too; other lines are not files."""
    nvr = SecSpyServer(None, "127.0.0.1", 8000, USERNAME, PASSWORD)
    seen = []
    unsubscribe = nvr.subscribe_file_events(lambda *args: seen.append(args))
    nvr._process_ws_message(MOTION_FILE)
    nvr._process_ws_message("20260620182713 43 4 MOTION_END")
    assert seen == [("4", MOTION_FILE.split(" ", 4)[4])]
    unsubscribe()
    nvr._process_ws_message(MOTION_FILE)
    assert len(seen) == 1


async def _closed_clips(lines, cameras):
    """Send stream lines through a real NVR client and HA's dispatcher to a subscribed card."""
    hass = HomeAssistant("/tmp")
    nvr = SecSpyServer(None, "127.0.0.1", 8000, USERNAME, PASSWORD)
    hass.data[DOMAIN] = {
        ENTRY: {
            "nvr": nvr,
            "server_info": {"server_id": "e1"},
            "secspy_data": SimpleNamespace(data={cid: {"name": name} for cid, name in cameras.items()}),
            "camera_slugs": _slugs(cameras),
        }
    }
    stop_forwarding = async_forward_closed_clips(hass, ENTRY, nvr)
    connection = _Connection()
    websocket_subscribe_clips(hass, connection, {"id": 7, "type": "securityspy/clips/subscribe"})
    for line in lines:
        nvr._process_ws_message(line)
    events = [m["event"] for m in connection.messages if m["id"] == 7 and m["type"] == "event"]
    connection.subscriptions[7]()
    nvr._process_ws_message(MOTION_FILE)
    stop_forwarding()
    return connection, events


def test_card_hears_of_closed_motion_clips(_registry):
    """A motion clip gives an event with its camera; an hour of continuous recording does not."""
    connection, events = asyncio.run(_closed_clips([MOTION_FILE, HOUR_FILE], {"4": "Driveway"}))
    assert connection.result is None
    assert events == [{"entity_id": "camera.driveway"}]
    # After the card unsubscribes, nothing more is sent.
    assert len(connection.messages) == 1


def test_snapshot_images_do_not_reach_the_card(_registry):
    """SecuritySpy closes snapshot images too; only the clip after one gives an event."""
    _, events = asyncio.run(_closed_clips([SNAPSHOT_FILE, MOTION_FILE], {"4": "Driveway"}))
    assert events == [{"entity_id": "camera.driveway"}]


def test_clip_of_an_unknown_camera_still_reaches_the_card(_registry):
    """A camera added since setup has no entity yet, but the card lists the clips again."""
    _, events = asyncio.run(_closed_clips([MOTION_FILE.replace(" 4 FILE", " 9 FILE")], {"4": "Driveway"}))
    assert events == [{"entity_id": None}]
