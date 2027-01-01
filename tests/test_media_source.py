"""The media browser tree built from caplist responses."""
import asyncio
from types import SimpleNamespace

from fake_securityspy import FIXTURE
from yarl import URL

from custom_components.securityspy.const import DOMAIN
from custom_components.securityspy.media_source import (
    SecuritySpyMediaSource,
    day_children,
    days_with_files,
    file_item,
    file_title,
    files_of_kind,
)
from custom_components.securityspy.pysecspy.secspy_captures import CapturedFile
from custom_components.securityspy.views import decode_name

ENTRY = "01KENTRY"
MOTION = [CapturedFile.from_caplist(x) for x in FIXTURE["day_filter4"]]
CONT = [CapturedFile.from_caplist(x) for x in FIXTURE["day_filter3"]]


def _file(**changes):
    item = {"c": 4, "t": 3, "s": 66381, "d": 52, "i": 0, "g": 0, "m": 1.0,
            "f": "2026-06-20", "n": "2026-06-20 18-26-21 M Driveway.m4v",
            "a": 0, "u": 0, "z": 1.0, "o": 0} | changes
    return CapturedFile.from_caplist(item)


def test_titles():
    """Start time, duration, then what was detected."""
    assert file_title(_file(o=2)) == "18:26:21 0:00:52 Vehicle"
    assert file_title(_file(o=7)) == "18:26:21 0:00:52 Human Vehicle Animal"
    assert file_title(_file(s=3605, d=3598, o=0, u=1)) == "01:00:05 0:59:58 (recording)"


def test_days_newest_first():
    """Every day in the response, once, newest first."""
    days = days_with_files([CapturedFile.from_caplist(x) for x in FIXTURE["days_filter2"]])
    assert days == sorted({x["f"] for x in FIXTURE["days_filter2"]}, reverse=True)
    assert days[0] == "2026-06-21"


def test_folders_match_securityspys_own_filters():
    """A kind folder holds exactly what caplist's own filter 5, 6 or 7 returns."""
    for kind, server_filter in (("human", 5), ("vehicle", 6), ("animal", 7)):
        local = [f.name for f in files_of_kind(kind, MOTION)]
        server = sorted(FIXTURE[f"day_filter{server_filter}"], key=lambda x: x["s"])
        assert local == [x["n"] for x in server], kind
        assert local, f"fixture has no {kind} clips, so this would prove nothing"


def test_day_lists_folders_then_clips_in_time_order():
    """Folders for the kinds present that day, then every motion clip by time."""
    children = day_children(ENTRY, "4", "2026-06-20", MOTION, CONT)
    folders = [c for c in children if c.can_expand]
    clips = [c for c in children if c.can_play]
    assert [f.title for f in folders] == ["Humans", "Vehicles", "Animals", "Continuous"]
    assert children[: len(folders)] == folders
    assert len(clips) == len(MOTION)
    starts = [int(c.title[:2]) * 3600 + int(c.title[3:5]) * 60 + int(c.title[6:8]) for c in clips]
    assert starts == sorted(f.start for f in MOTION)


def test_day_without_detections_or_continuous_has_no_folders():
    """Only kinds that occur get a folder."""
    plain = [_file(o=0)]
    assert [c.title for c in day_children(ENTRY, "4", "2026-06-20", plain, []) if c.can_expand] == []
    assert [
        c.title for c in day_children(ENTRY, "4", "2026-06-20", plain, CONT) if c.can_expand
    ] == ["Continuous"]


def test_preview_url_is_a_plain_path():
    """Thumbnails are fetched with the login header, so the URL needs no query."""
    item = file_item(ENTRY, _file(n="a b|c%.m4v"))
    url = URL(item.thumbnail)
    assert not url.query_string and not url.fragment
    assert decode_name(url.parts[-1]) == "a b|c%.m4v"


def test_resolve_gives_a_signable_movie_url():
    """The movie URL has no query, because HA signs only plain paths."""
    hass = SimpleNamespace(data={DOMAIN: {ENTRY: {"nvr": object()}}})
    source = SecuritySpyMediaSource(hass)
    item = file_item(ENTRY, _file(n="2026-06-20 18-26-21 M Drive|way.m4v", a=1))
    identifier = item.media_content_id.split("/", 3)[3]
    play = asyncio.run(source.async_resolve_media(SimpleNamespace(identifier=identifier)))
    url = URL(play.url)
    assert play.mime_type == "video/mp4"
    assert not url.query_string
    assert url.parts[-6:-1] == ("movie", ENTRY, "4", "2026-06-20", "1")
    assert decode_name(url.parts[-1]) == "2026-06-20 18-26-21 M Drive|way.m4v"
