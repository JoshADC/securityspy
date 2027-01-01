"""Captured footage: the caplist, getfile and getpreview requests."""
from __future__ import annotations

from dataclasses import dataclass
import re
from urllib.parse import quote

# caplist "filter" values.
CAPLIST_ALL_MOVIES = 2
CAPLIST_CONTINUOUS = 3
CAPLIST_MOTION = 4

# Bits of a caplist file's "o" field.
OBJECT_HUMAN = 1
OBJECT_VEHICLE = 2
OBJECT_ANIMAL = 4

GETFILE = "getfile"
GETPREVIEW = "getpreview"

_DATE = re.compile(r"\d{4}-\d{2}-\d{2}\Z")


@dataclass(frozen=True)
class CapturedFile:
    """One file of a caplist response."""

    camera_id: str
    date: str  # YYYY-MM-DD, the server's local date
    name: str
    start: int  # seconds since the server's local midnight
    duration: int  # seconds
    objects: int  # OBJECT_* bits
    archive: bool
    recording: bool  # still being written

    @classmethod
    def from_caplist(cls, item: dict) -> CapturedFile:
        """Make a CapturedFile from one caplist entry."""
        return cls(
            camera_id=str(item["c"]),
            date=item["f"],
            name=item["n"],
            start=int(item["s"]),
            duration=int(item["d"]),
            objects=int(item.get("o", 0)),
            archive=bool(item.get("a", 0)),
            recording=bool(item.get("u", 0)),
        )


def capture_path(request: str, camera_id: str, date: str, name: str) -> str:
    """Return the percent-encoded getfile or getpreview path of a captured file.

    The parts come from URLs that Home Assistant serves, so refuse anything
    that could make the path point somewhere else on the server.
    """
    if (
        request not in (GETFILE, GETPREVIEW)
        or not camera_id.isdigit()
        or not _DATE.match(date)
        or name in ("", ".", "..")
        or "/" in name
        or "\x00" in name
    ):
        raise ValueError(f"Invalid captured file: {camera_id}/{date}/{name!r}")
    return f"{request}/{camera_id}/{date}/{quote(name, safe='')}"
