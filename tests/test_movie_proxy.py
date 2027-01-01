"""The movie proxy passes ranges through so the browser's player can seek."""
import asyncio

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from fake_securityspy import PASSWORD, USERNAME, FakeSecuritySpy
import pytest

from custom_components.securityspy.pysecspy.secspy_server import SecSpyServer
from custom_components.securityspy.views import (
    MOVIE_CACHE_CONTROL,
    decode_name,
    encode_name,
    playback_session_id,
    stream_movie,
)

NAME = "2026-06-21 19 C Driveway.m4v"
# More than a few chunks, so the copy loop runs more than once.
MOVIE = bytes(range(251)) * 2000


async def _proxy(fake, password=PASSWORD):
    """Return a client of an app that serves stream_movie for camera 4."""
    session = aiohttp.ClientSession()
    nvr = SecSpyServer(session, "127.0.0.1", fake.port, USERNAME, password)

    async def handler(request):
        return await stream_movie(
            nvr, request, "4", "2026-06-21", False, decode_name(request.match_info["name"])
        )

    app = web.Application()
    app.router.add_get("/movie/{name}", handler)
    client = TestClient(TestServer(app))
    await client.start_server()
    return session, client


def _run(check, password=PASSWORD, movies=None):
    async def run():
        async with FakeSecuritySpy({NAME: MOVIE} if movies is None else movies) as fake:
            session, client = await _proxy(fake, password)
            try:
                return await check(fake, client)
            finally:
                await client.close()
                await session.close()

    return asyncio.run(run())


def test_range_request_passes_through():
    """A range comes back as 206 with SecuritySpy's Content-Range and bytes."""

    async def check(fake, client):
        response = await client.get(
            f"/movie/{encode_name(NAME)}?authSig=sig1", headers={"Range": "bytes=1000-"}
        )
        assert response.status == 206
        assert response.headers["Content-Range"] == f"bytes 1000-{len(MOVIE) - 1}/{len(MOVIE)}"
        assert response.headers["Accept-Ranges"] == "bytes"
        # SecuritySpy says "public, max-age=604800"; behind a login that must not stay.
        assert response.headers["Cache-Control"] == MOVIE_CACHE_CONTROL
        assert await response.read() == MOVIE[1000:]
        assert fake.requests[-1].headers["Range"] == "bytes=1000-"

    _run(check)


def test_whole_movie_without_range():
    """Without a range the whole movie comes back with status 200."""

    async def check(fake, client):
        response = await client.get(f"/movie/{encode_name(NAME)}")
        assert response.status == 200
        assert response.headers["Content-Type"] == "video/mp4"
        assert await response.read() == MOVIE
        assert "session-id" not in fake.requests[-1].query

    _run(check)


def test_unsatisfiable_range_passes_through():
    """A range past the end gets SecuritySpy's 416, which tells the player the size."""

    async def check(fake, client):
        response = await client.get(
            f"/movie/{encode_name(NAME)}", headers={"Range": f"bytes={len(MOVIE)}-"}
        )
        assert response.status == 416
        assert response.headers["Content-Range"] == f"bytes */{len(MOVIE)}"

    _run(check)


def test_one_playback_shares_one_session_id():
    """Requests with the same signed URL send SecuritySpy the same session-id."""

    async def check(fake, client):
        ids = []
        for sig in ("sig1", "sig1", "sig2"):
            response = await client.get(
                f"/movie/{encode_name(NAME)}?authSig={sig}", headers={"Range": "bytes=0-9"}
            )
            await response.read()
            ids.append(fake.requests[-1].query["session-id"])
        return ids

    first, again, other = _run(check)
    assert first == again != other
    assert "sig1" not in first


def test_upstream_that_breaks_off_ends_the_response():
    """The headers promise the whole movie: the player must get an error, not wait for the rest."""

    class BreaksOff(FakeSecuritySpy):
        async def getfile(self, request):
            response = web.StreamResponse(headers={"Content-Length": str(len(MOVIE))})
            await response.prepare(request)
            await response.write(MOVIE[:100_000])
            request.transport.close()
            return response

    async def run():
        async with BreaksOff() as fake:
            session, client = await _proxy(fake)
            try:
                response = await client.get(f"/movie/{encode_name(NAME)}")
                assert response.status == 200
                with pytest.raises(aiohttp.ClientPayloadError):
                    await asyncio.wait_for(response.read(), 5)
            finally:
                await client.close()
                await session.close()

    asyncio.run(run())


def test_errors():
    """Unknown file: 404. Bad login: 502, and no login page reaches the player."""

    async def missing(fake, client):
        return (await client.get(f"/movie/{encode_name('other.m4v')}")).status

    async def bad_login(fake, client):
        return (await client.get(f"/movie/{encode_name(NAME)}")).status

    async def bad_name(fake, client):
        return (await client.get(f"/movie/{encode_name('../systemInfo')}")).status

    assert _run(missing) == 404
    assert _run(bad_login, password="wrong") == 502
    assert _run(bad_name) == 400


def test_name_segment_round_trip():
    """File names survive the URL segment, whatever they contain."""
    for name in (NAME, "a|b c%.m4v", "Café 2026-06-21 07-00-00 M Gärten.m4v"):
        segment = encode_name(name)
        assert "/" not in segment and "?" not in segment and "#" not in segment
        assert decode_name(segment) == name


def test_session_id_needs_a_signature():
    """No signature, no session-id."""

    class Request:
        query = {}

    assert playback_session_id(Request()) is None
