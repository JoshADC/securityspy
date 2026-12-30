"""The client's caplist, getpreview and getfile requests."""
import asyncio

import aiohttp
import pytest
from fake_securityspy import FIXTURE, PASSWORD, USERNAME, FakeSecuritySpy

from custom_components.securityspy.pysecspy.errors import (
    CaptureNotFound,
    InvalidCredentials,
)
from custom_components.securityspy.pysecspy.secspy_captures import (
    CAPLIST_MOTION,
    CapturedFile,
    capture_path,
)
from custom_components.securityspy.pysecspy.secspy_server import SecSpyServer

NAME = "2026-06-20 18-26-21 M Driveway 50%.m4v"
MOVIE = bytes(range(256)) * 40


async def _client(fake, password=PASSWORD):
    session = aiohttp.ClientSession()
    return session, SecSpyServer(session, "127.0.0.1", fake.port, USERNAME, password)


def test_caplist_request_and_parsing():
    """The caplist request gets the cameras, dates and filter, with the login in a header."""

    async def run():
        async with FakeSecuritySpy() as fake:
            session, nvr = await _client(fake)
            async with session:
                files = await nvr.get_capture_list(
                    ["4"], "2026-06-20", file_filter=CAPLIST_MOTION
                )
            request = fake.requests[-1]
            assert request.query["cams"] == "4"
            assert request.query["startDate"] == "2026-06-20"
            assert "endDate" not in request.query
            assert request.query["filter"] == "4"
            assert "auth" not in request.query
            return files

    files = asyncio.run(run())
    assert files == [CapturedFile.from_caplist(x) for x in FIXTURE["day_filter4"]]
    assert files[0].camera_id == "4"
    assert files[0].name == FIXTURE["day_filter4"][0]["n"]


def test_caplist_still_recording_file():
    """A file still being written is flagged."""
    item = FIXTURE["recording_now"][0]
    assert CapturedFile.from_caplist(item).recording
    assert not CapturedFile.from_caplist(FIXTURE["day_filter3"][0]).recording


def test_caplist_login_page_is_a_login_failure():
    """SecuritySpy answers a bad login with its login page and status 200."""

    async def run():
        async with FakeSecuritySpy() as fake:
            session, nvr = await _client(fake, password="wrong")
            async with session:
                await nvr.get_capture_list(["4"], "2026-06-20")

    with pytest.raises(InvalidCredentials):
        asyncio.run(run())


def test_preview():
    """A preview request returns the image; an unknown file or bad login raises."""

    async def run():
        async with FakeSecuritySpy({NAME: MOVIE}) as fake:
            session, nvr = await _client(fake)
            bad_session, bad_nvr = await _client(fake, password="wrong")
            async with session, bad_session:
                image = await nvr.get_capture_preview("4", "2026-06-20", NAME)
                assert fake.requests[-1].match_info["name"] == NAME
                with pytest.raises(CaptureNotFound):
                    await nvr.get_capture_preview("4", "2026-06-20", "other.m4v")
                with pytest.raises(InvalidCredentials):
                    await bad_nvr.get_capture_preview("4", "2026-06-20", NAME)
            return image

    assert asyncio.run(run()).startswith(b"\xff\xd8\xff")


def test_movie_range_session_and_errors():
    """A movie request passes the range and session-id; 416 is returned, not raised."""

    async def run():
        async with FakeSecuritySpy({NAME: MOVIE}) as fake:
            session, nvr = await _client(fake)
            bad_session, bad_nvr = await _client(fake, password="wrong")
            async with session, bad_session:
                response = await nvr.open_capture_file(
                    "4", "2026-06-20", NAME, range_header="bytes=100-199", session_id="abc"
                )
                body = await response.read()
                response.release()
                request = fake.requests[-1]
                assert request.match_info["name"] == NAME
                assert request.query["session-id"] == "abc"
                assert request.query["archive"] == "0"
                assert response.status == 206
                assert body == MOVIE[100:200]

                response = await nvr.open_capture_file(
                    "4", "2026-06-20", NAME, range_header=f"bytes={len(MOVIE)}-"
                )
                assert response.status == 416
                response.release()

                with pytest.raises(CaptureNotFound):
                    await nvr.open_capture_file("4", "2026-06-20", "other.m4v")
                with pytest.raises(InvalidCredentials):
                    await bad_nvr.open_capture_file("4", "2026-06-20", NAME)

    asyncio.run(run())


@pytest.mark.parametrize(
    ("camera", "date", "name"),
    [
        ("4", "2026-06-20", ".."),
        ("4", "2026-06-20", "../../systemInfo"),
        ("4", "2026-06-20", ""),
        ("4", "20261220", "a.m4v"),
        ("4/..", "2026-06-20", "a.m4v"),
        ("x", "2026-06-20", "a.m4v"),
    ],
)
def test_capture_path_refuses_other_paths(camera, date, name):
    """Parts that could point elsewhere on the server are refused."""
    with pytest.raises(ValueError):
        capture_path("getfile", camera, date, name)


def test_capture_path_encodes_the_name():
    """Spaces, % and | in a file name are percent-encoded in one segment."""
    assert (
        capture_path("getfile", "4", "2026-06-20", "a b%|c.m4v")
        == "getfile/4/2026-06-20/a%20b%25%7Cc.m4v"
    )
