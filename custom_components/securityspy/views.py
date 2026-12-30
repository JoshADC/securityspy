"""Serve SecuritySpy's captured movies and their previews through Home Assistant."""
from __future__ import annotations

from base64 import urlsafe_b64decode, urlsafe_b64encode
import binascii
from hashlib import sha256
from http import HTTPStatus
import logging

from aiohttp import ClientError, web
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant, callback

from .const import DOMAIN
from .pysecspy.errors import CaptureNotFound, SecuritySpyError

_LOGGER = logging.getLogger(__name__)

VIEWS_REGISTERED = f"{DOMAIN}_views_registered"

# Only these headers of a movie response are passed on: SecuritySpy also sends
# hop-by-hop ones such as "Connection: close" that would break the response.
MOVIE_HEADERS = ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges")
# SecuritySpy marks movies "public" for a week. Behind Home Assistant's login
# they must stay out of shared caches, and the start of a movie that is still
# being recorded changes as it grows.
MOVIE_CACHE_CONTROL = "no-store"
PREVIEW_CACHE_CONTROL = "private, max-age=86400"
CHUNK_SIZE = 65536


def encode_name(name: str) -> str:
    """Encode a file name as one URL path segment."""
    return urlsafe_b64encode(name.encode()).decode()


def decode_name(segment: str) -> str:
    """Decode a file name made by encode_name; ValueError if it is not one."""
    try:
        return urlsafe_b64decode(segment.encode()).decode()
    except (binascii.Error, UnicodeDecodeError) as err:
        raise ValueError(f"Invalid file name segment {segment!r}") from err


@callback
def async_generate_movie_url(
    entry_id: str, camera_id: str, date: str, archive: bool, name: str
) -> str:
    """Return the proxy path of a captured movie (no query, so it can be signed)."""
    return MovieProxyView.url.format(
        entry_id=entry_id,
        camera_id=camera_id,
        date=date,
        archive=int(archive),
        name=encode_name(name),
    )


@callback
def async_generate_preview_url(
    entry_id: str, camera_id: str, date: str, archive: bool, name: str
) -> str:
    """Return the proxy path of a captured movie's preview image."""
    return PreviewView.url.format(
        entry_id=entry_id,
        camera_id=camera_id,
        date=date,
        archive=int(archive),
        name=encode_name(name),
    )


@callback
def async_register_views(hass: HomeAssistant) -> None:
    """Register the views once, however many SecuritySpy servers are set up."""
    if hass.data.get(VIEWS_REGISTERED):
        return
    hass.http.register_view(MovieProxyView(hass))
    hass.http.register_view(PreviewView(hass))
    hass.data[VIEWS_REGISTERED] = True


def playback_session_id(request: web.Request) -> str | None:
    """Return a session-id that is the same for all requests of one playback.

    SecuritySpy keeps a movie that is still being recorded consistent across
    the range requests that share one. Each resolve of a media item signs a new
    URL, so the signature identifies one playback.
    """
    signature = request.query.get("authSig")
    if not signature:
        return None
    return sha256(signature.encode()).hexdigest()[:16]


async def stream_movie(
    nvr, request: web.Request, camera_id: str, date: str, archive: bool, name: str
) -> web.StreamResponse:
    """Pass a captured movie, or the requested range of it, to the browser."""
    try:
        upstream = await nvr.open_capture_file(
            camera_id,
            date,
            name,
            archive=archive,
            range_header=request.headers.get("Range"),
            session_id=playback_session_id(request),
        )
    except ValueError:
        return web.Response(status=HTTPStatus.BAD_REQUEST)
    except CaptureNotFound:
        return web.Response(status=HTTPStatus.NOT_FOUND)
    except (SecuritySpyError, ClientError, TimeoutError) as err:
        _LOGGER.warning("Could not open %s from SecuritySpy: %s", name, err)
        return web.Response(status=HTTPStatus.BAD_GATEWAY)

    try:
        headers = {k: upstream.headers[k] for k in MOVIE_HEADERS if k in upstream.headers}
        headers["Cache-Control"] = MOVIE_CACHE_CONTROL
        response = web.StreamResponse(status=upstream.status, headers=headers)
        await response.prepare(request)
        try:
            async for chunk in upstream.content.iter_chunked(CHUNK_SIZE):
                await response.write(chunk)
            await response.write_eof()
        except (ClientError, TimeoutError, ConnectionResetError) as err:
            # Browsers drop range requests they no longer need when the user
            # seeks, so a broken connection on either side is routine.
            _LOGGER.debug("Movie stream of %s ended early: %s", name, err)
            # The headers promised more bytes: on an open connection the player
            # would wait for them, with no error.
            if request.transport is not None:
                request.transport.close()
        return response
    finally:
        upstream.release()


def _nvr(hass: HomeAssistant, entry_id: str):
    entry_data = hass.data.get(DOMAIN, {}).get(entry_id)
    return entry_data["nvr"] if entry_data else None


class MovieProxyView(HomeAssistantView):
    """Serve a captured movie with range requests, so the player can seek."""

    requires_auth = True
    url = "/api/securityspy/movie/{entry_id}/{camera_id}/{date}/{archive}/{name}"
    name = "api:securityspy:movie"

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the view."""
        self.hass = hass

    async def get(
        self,
        request: web.Request,
        entry_id: str,
        camera_id: str,
        date: str,
        archive: str,
        name: str,
    ) -> web.StreamResponse:
        """Stream the movie from SecuritySpy."""
        if (nvr := _nvr(self.hass, entry_id)) is None:
            return web.Response(status=HTTPStatus.NOT_FOUND)
        try:
            file_name = decode_name(name)
        except ValueError:
            return web.Response(status=HTTPStatus.BAD_REQUEST)
        return await stream_movie(
            nvr, request, camera_id, date, archive == "1", file_name
        )


class PreviewView(HomeAssistantView):
    """Serve the preview image of a captured movie."""

    requires_auth = True
    url = "/api/securityspy/preview/{entry_id}/{camera_id}/{date}/{archive}/{name}"
    name = "api:securityspy:preview"

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the view."""
        self.hass = hass

    async def get(
        self,
        request: web.Request,
        entry_id: str,
        camera_id: str,
        date: str,
        archive: str,
        name: str,
    ) -> web.Response:
        """Return the preview from SecuritySpy."""
        if (nvr := _nvr(self.hass, entry_id)) is None:
            return web.Response(status=HTTPStatus.NOT_FOUND)
        try:
            image = await nvr.get_capture_preview(
                camera_id, date, decode_name(name), archive == "1"
            )
        except ValueError:
            return web.Response(status=HTTPStatus.BAD_REQUEST)
        except CaptureNotFound:
            return web.Response(status=HTTPStatus.NOT_FOUND)
        except (SecuritySpyError, ClientError, TimeoutError) as err:
            _LOGGER.warning("Could not get the preview of %s: %s", name, err)
            return web.Response(status=HTTPStatus.BAD_GATEWAY)
        return web.Response(
            body=image,
            content_type="image/jpeg",
            headers={"Cache-Control": PREVIEW_CACHE_CONTROL},
        )
