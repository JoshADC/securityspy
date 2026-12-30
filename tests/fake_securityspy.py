"""A stand-in SecuritySpy web server for the captured-footage requests.

Its answers have the form of those of a real SecuritySpy 6.24: caplist JSON
(tests/fixtures, with invented names, times and sizes), the login page with status 200 for a caplist
without valid credentials, a 303 to reload.html (a page served with status
200) for getfile/getpreview without them, ranges
with 206/416, and a plain-text 404 for a file it does not have.
"""
from base64 import b64encode
import json
from pathlib import Path

from aiohttp import web
from aiohttp.test_utils import TestServer

USERNAME = "viewer"
PASSWORD = "secret"
TOKEN = b64encode(f"{USERNAME}:{PASSWORD}".encode()).decode()

FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures" / "caplist_driveway.json").read_text()
)
LOGIN_PAGE = "<!doctype html><html><head><title>SecuritySpy</title></head></html>"


def _login_redirect(request: web.Request) -> web.Response:
    if request.match_info["name"] == "reload.html":
        return web.Response(text=LOGIN_PAGE, content_type="text/html")
    return web.Response(status=303, headers={"Location": "reload.html"})


def _not_found() -> web.Response:
    return web.Response(
        status=404,
        text="404 Resource not found",
        headers={"Cache-Control": "max-age=0, must-revalidate", "Connection": "close"},
    )


class FakeSecuritySpy:
    """Serve caplist, getfile and getpreview the way SecuritySpy does."""

    def __init__(self, movies: dict[str, bytes] | None = None) -> None:
        """Set up with the movies getfile can serve, by file name."""
        self.movies = movies or {}
        self.requests: list[web.Request] = []
        app = web.Application()
        app.router.add_get("/caplist", self.caplist)
        app.router.add_get("/getfile/{camera}/{date}/{name}", self.getfile)
        app.router.add_get("/getpreview/{camera}/{date}/{name}", self.getpreview)
        self.server = TestServer(app)

    async def __aenter__(self):
        """Start serving."""
        await self.server.start_server()
        return self

    async def __aexit__(self, *exc):
        """Stop serving."""
        await self.server.close()

    @property
    def port(self) -> int:
        """Return the port the server listens on."""
        return self.server.port

    def _authorised(self, request: web.Request) -> bool:
        self.requests.append(request)
        return request.headers.get("Authorization") == f"Basic {TOKEN}"

    async def caplist(self, request: web.Request) -> web.Response:
        """List files from the fixture."""
        if not self._authorised(request):
            return web.Response(text=LOGIN_PAGE, content_type="text/html")
        file_filter = request.query["filter"]
        start = request.query["startDate"]
        end = request.query.get("endDate", start)
        cams = request.query["cams"].split(",")
        if file_filter == "2":
            files = FIXTURE["days_filter2"]
        else:
            files = FIXTURE.get(f"day_filter{file_filter}", [])
        files = [f for f in files if str(f["c"]) in cams and start <= f["f"] <= end]
        return web.Response(
            text=json.dumps(files),
            content_type="application/json",
            headers={"Cache-Control": "max-age=0, must-revalidate"},
        )

    async def getfile(self, request: web.Request) -> web.Response:
        """Serve a movie, or a range of it."""
        if not self._authorised(request):
            return _login_redirect(request)
        body = self.movies.get(request.match_info["name"])
        if body is None:
            return _not_found()
        size = len(body)
        range_header = request.headers.get("Range")
        if not range_header:
            return web.Response(
                body=body,
                content_type="video/mp4",
                headers={
                    "Accept-Ranges": "bytes",
                    "Cache-Control": "public, max-age=604800",
                    "Connection": "close",
                },
            )
        first, _, last = range_header.removeprefix("bytes=").partition("-")
        first = int(first)
        last = int(last) if last else size - 1
        if first >= size:
            return web.Response(
                status=416,
                text="The requested range is not satisfiable",
                headers={
                    "Content-Range": f"bytes */{size}",
                    "Cache-Control": "max-age=0, must-revalidate",
                    "Connection": "close",
                },
            )
        last = min(last, size - 1)
        return web.Response(
            status=206,
            body=body[first : last + 1],
            content_type="video/mp4",
            headers={
                "Content-Range": f"bytes {first}-{last}/{size}",
                "Accept-Ranges": "bytes",
                "Cache-Control": "public, max-age=604800",
                "Connection": "close",
            },
        )

    async def getpreview(self, request: web.Request) -> web.Response:
        """Serve a preview image for a known movie."""
        if not self._authorised(request):
            return _login_redirect(request)
        if request.match_info["name"] not in self.movies:
            return _not_found()
        return web.Response(
            body=b"\xff\xd8\xff preview of " + request.match_info["name"].encode(),
            content_type="image/jpeg",
            headers={"Cache-Control": "max-age=0, must-revalidate"},
        )
