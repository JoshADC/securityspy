"""Browse and play SecuritySpy's captured movies in Home Assistant's media browser."""
from __future__ import annotations

from datetime import timedelta

from aiohttp import ClientError
from homeassistant.components.media_player import MediaClass, MediaType
from homeassistant.components.media_source import (
    BrowseMediaSource,
    MediaSource,
    MediaSourceItem,
    PlayMedia,
    Unresolvable,
)
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .pysecspy.errors import SecuritySpyError
from .pysecspy.secspy_captures import (
    CAPLIST_ALL_MOVIES,
    CAPLIST_CONTINUOUS,
    CAPLIST_MOTION,
    OBJECT_ANIMAL,
    OBJECT_HUMAN,
    OBJECT_VEHICLE,
    CapturedFile,
)
from .views import async_generate_movie_url, async_generate_preview_url

# How far back to look for days with footage. caplist stops at about 10,000
# files, newest first, so a long window costs at most that one response.
DAYS_BACK = 366

CONTINUOUS = "continuous"
# Folder kind -> (caplist "o" bit, folder title, label in a clip's title).
OBJECT_KINDS = {
    "human": (OBJECT_HUMAN, "Humans", "Human"),
    "vehicle": (OBJECT_VEHICLE, "Vehicles", "Vehicle"),
    "animal": (OBJECT_ANIMAL, "Animals", "Animal"),
}
KIND_TITLES = {kind: title for kind, (_, title, _) in OBJECT_KINDS.items()} | {
    CONTINUOUS: "Continuous"
}


async def async_get_media_source(hass: HomeAssistant) -> SecuritySpyMediaSource:
    """Set up the SecuritySpy media source."""
    return SecuritySpyMediaSource(hass)


def clock(seconds: int) -> str:
    """Format seconds since midnight as HH:MM:SS."""
    hours, rest = divmod(seconds, 3600)
    return f"{hours:02}:{rest // 60:02}:{rest % 60:02}"


def file_title(file: CapturedFile) -> str:
    """Return a clip's title: start time, duration and what was detected."""
    parts = [clock(file.start), str(timedelta(seconds=file.duration))]
    parts += [label for bit, _, label in OBJECT_KINDS.values() if file.objects & bit]
    if file.recording:
        parts.append("(recording)")
    return " ".join(parts)


def days_with_files(files: list[CapturedFile]) -> list[str]:
    """Return the dates that have files, newest first."""
    return sorted({file.date for file in files}, reverse=True)


def files_of_kind(kind: str, files: list[CapturedFile]) -> list[CapturedFile]:
    """Return the motion files with that object detected, in time order."""
    bit = OBJECT_KINDS[kind][0]
    return sorted((f for f in files if f.objects & bit), key=lambda f: f.start)


def file_identifier(entry_id: str, file: CapturedFile) -> str:
    """Return the media source identifier of one captured movie."""
    return "|".join(
        ("FILE", entry_id, file.camera_id, file.date, str(int(file.archive)), file.name)
    )


def file_objects(file: CapturedFile) -> list[str]:
    """Return the kinds of object detected in a file: human, vehicle, animal."""
    return [kind for kind, (bit, _, _) in OBJECT_KINDS.items() if file.objects & bit]


@callback
def camera_entity_id(
    registry: er.EntityRegistry, entry_data: dict, camera_id: str
) -> str | None:
    """Return the entity ID of a server's camera, if it has one."""
    # The slug from setup, not from the name now: a camera renamed in SecuritySpy
    # keeps its entity's unique ID until the integration loads again.
    slug = entry_data["camera_slugs"].get(camera_id)
    if slug is None:
        return None
    server_id = entry_data["server_info"]["server_id"]
    return registry.async_get_entity_id(Platform.CAMERA, DOMAIN, f"{slug}_{server_id}")


def camera_name(entry_data: dict, camera_id: str) -> str:
    """Return a camera's name; a camera that is new in SecuritySpy has none until the next poll."""
    device = entry_data["secspy_data"].data.get(camera_id, {})
    return device.get("name", f"Camera {camera_id}")


def file_item(entry_id: str, file: CapturedFile) -> BrowseMediaSource:
    """Return the playable item of one captured movie."""
    return BrowseMediaSource(
        domain=DOMAIN,
        identifier=file_identifier(entry_id, file),
        media_class=MediaClass.VIDEO,
        media_content_type=MediaType.VIDEO,
        title=file_title(file),
        thumbnail=async_generate_preview_url(
            entry_id, file.camera_id, file.date, file.archive, file.name
        ),
        can_play=True,
        can_expand=False,
    )


def folder_item(identifier: str, title: str, thumbnail: str | None = None) -> BrowseMediaSource:
    """Return a folder."""
    return BrowseMediaSource(
        domain=DOMAIN,
        identifier=identifier,
        media_class=MediaClass.DIRECTORY,
        media_content_type=MediaType.PLAYLIST,
        title=title,
        thumbnail=thumbnail,
        can_play=False,
        can_expand=True,
    )


def day_children(
    entry_id: str,
    camera_id: str,
    date: str,
    motion: list[CapturedFile],
    continuous: list[CapturedFile],
) -> list[BrowseMediaSource]:
    """Return a day's folders, for the kinds that day has, then its motion clips."""
    found = 0
    for file in motion:
        found |= file.objects
    kinds = [kind for kind, (bit, _, _) in OBJECT_KINDS.items() if found & bit]
    if continuous:
        kinds.append(CONTINUOUS)
    children = [
        folder_item(f"KIND|{entry_id}|{camera_id}|{date}|{kind}", KIND_TITLES[kind])
        for kind in kinds
    ]
    children += [
        file_item(entry_id, file) for file in sorted(motion, key=lambda f: f.start)
    ]
    return children


class SecuritySpyMediaSource(MediaSource):
    """Provide SecuritySpy's captured movies as media sources."""

    name = "SecuritySpy"

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the media source."""
        super().__init__(DOMAIN)
        self.hass = hass

    async def async_resolve_media(self, item: MediaSourceItem) -> PlayMedia:
        """Return the proxy URL of a captured movie."""
        parts = (item.identifier or "").split("|", 5)
        if len(parts) != 6 or parts[0] != "FILE":
            raise Unresolvable(f"Unknown SecuritySpy media item {item.identifier!r}")
        _, entry_id, camera_id, date, archive, name = parts
        self._entry_data(entry_id)
        return PlayMedia(
            async_generate_movie_url(entry_id, camera_id, date, archive == "1", name),
            "video/mp4",
        )

    async def async_browse_media(self, item: MediaSourceItem) -> BrowseMediaSource:
        """Return the cameras, a camera's days, a day's footage or a folder."""
        if not item.identifier:
            return self._root()
        parts = item.identifier.split("|")
        try:
            match parts:
                case ["CAM", entry_id, camera_id]:
                    return await self._camera_days(entry_id, camera_id)
                case ["DAY", entry_id, camera_id, date]:
                    return await self._day(entry_id, camera_id, date)
                case ["KIND", entry_id, camera_id, date, kind] if kind in KIND_TITLES:
                    return await self._kind(entry_id, camera_id, date, kind)
        except (SecuritySpyError, ClientError, TimeoutError) as err:
            raise Unresolvable(f"SecuritySpy could not list its footage: {err}") from err
        raise Unresolvable(f"Unknown SecuritySpy media item {item.identifier!r}")

    def _entry_data(self, entry_id: str) -> dict:
        entry_data = self.hass.data.get(DOMAIN, {}).get(entry_id)
        if not entry_data:
            raise Unresolvable("That SecuritySpy server is not set up")
        return entry_data

    def _camera_name(self, entry_id: str, camera_id: str) -> str:
        return camera_name(self._entry_data(entry_id), camera_id)

    def _root(self) -> BrowseMediaSource:
        registry = er.async_get(self.hass)
        children = []
        for entry_id, entry_data in self.hass.data.get(DOMAIN, {}).items():
            for camera_id in sorted(entry_data["secspy_data"].data, key=int):
                entity_id = camera_entity_id(registry, entry_data, camera_id)
                children.append(
                    folder_item(
                        f"CAM|{entry_id}|{camera_id}",
                        camera_name(entry_data, camera_id),
                        f"/api/camera_proxy/{entity_id}" if entity_id else None,
                    )
                )
        return BrowseMediaSource(
            domain=DOMAIN,
            identifier=None,
            media_class=MediaClass.APP,
            media_content_type="",
            title=self.name,
            can_play=False,
            can_expand=True,
            children=children,
            children_media_class=MediaClass.DIRECTORY,
        )

    async def _camera_days(self, entry_id: str, camera_id: str) -> BrowseMediaSource:
        nvr = self._entry_data(entry_id)["nvr"]
        today = dt_util.now().date()
        # The server's date can be a day ahead of Home Assistant's.
        files = await nvr.get_capture_list(
            [camera_id],
            (today - timedelta(days=DAYS_BACK)).isoformat(),
            (today + timedelta(days=1)).isoformat(),
            CAPLIST_ALL_MOVIES,
        )
        return BrowseMediaSource(
            domain=DOMAIN,
            identifier=f"CAM|{entry_id}|{camera_id}",
            media_class=MediaClass.DIRECTORY,
            media_content_type=MediaType.PLAYLIST,
            title=self._camera_name(entry_id, camera_id),
            can_play=False,
            can_expand=True,
            children=[
                folder_item(f"DAY|{entry_id}|{camera_id}|{date}", date)
                for date in days_with_files(files)
            ],
            children_media_class=MediaClass.DIRECTORY,
        )

    async def _day(self, entry_id: str, camera_id: str, date: str) -> BrowseMediaSource:
        nvr = self._entry_data(entry_id)["nvr"]
        motion = await nvr.get_capture_list([camera_id], date, file_filter=CAPLIST_MOTION)
        continuous = await nvr.get_capture_list(
            [camera_id], date, file_filter=CAPLIST_CONTINUOUS
        )
        return BrowseMediaSource(
            domain=DOMAIN,
            identifier=f"DAY|{entry_id}|{camera_id}|{date}",
            media_class=MediaClass.DIRECTORY,
            media_content_type=MediaType.PLAYLIST,
            title=f"{self._camera_name(entry_id, camera_id)} {date}",
            can_play=False,
            can_expand=True,
            children=day_children(entry_id, camera_id, date, motion, continuous),
        )

    async def _kind(
        self, entry_id: str, camera_id: str, date: str, kind: str
    ) -> BrowseMediaSource:
        nvr = self._entry_data(entry_id)["nvr"]
        if kind == CONTINUOUS:
            files = sorted(
                await nvr.get_capture_list([camera_id], date, file_filter=CAPLIST_CONTINUOUS),
                key=lambda f: f.start,
            )
        else:
            files = files_of_kind(
                kind,
                await nvr.get_capture_list([camera_id], date, file_filter=CAPLIST_MOTION),
            )
        return BrowseMediaSource(
            domain=DOMAIN,
            identifier=f"KIND|{entry_id}|{camera_id}|{date}|{kind}",
            media_class=MediaClass.DIRECTORY,
            media_content_type=MediaType.PLAYLIST,
            title=f"{self._camera_name(entry_id, camera_id)} {date} {KIND_TITLES[kind]}",
            can_play=False,
            can_expand=True,
            children=[file_item(entry_id, file) for file in files],
            children_media_class=MediaClass.VIDEO,
        )
