# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Static file server for the operator web app.

Serves the built app (share/robot_operator/web) on a background thread,
robot-model meshes under /package/<pkg>/<path> (from that package's share
directory) so the browser can cache them, and /server.json, which tells the
page where foxglove_bridge listens. Read-only, no directory listings; the
page itself talks to foxglove_bridge.
"""

from __future__ import annotations

import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import threading
from typing import Callable
from urllib.parse import unquote, urlsplit

PACKAGE_PREFIX = '/package/'
SERVER_INFO = '/server.json'
# Only mesh and texture files; never launch files, configs or scripts.
MESH_EXTENSIONS = frozenset({'.stl', '.dae', '.obj', '.mtl', '.glb', '.gltf', '.png', '.jpg'})

# Package name -> share directory, or None if unknown.
ShareResolver = Callable[[str], 'str | None']


def resolve_package_file(url_path: str, resolve_share: ShareResolver) -> str | None:
    """Map /package/<pkg>/<rel> to a mesh file in pkg's share directory.

    Returns None for anything else: unknown package, other file types, or a
    path that leaves the share directory.
    """
    path = unquote(urlsplit(url_path).path)
    if not path.startswith(PACKAGE_PREFIX):
        return None
    package, _, rel = path[len(PACKAGE_PREFIX):].partition('/')
    if not package or not rel or os.path.splitext(rel)[1].lower() not in MESH_EXTENSIONS:
        return None
    share = resolve_share(package)
    if not share:
        return None
    # Containment is checked on the path as written, which stops '..'
    # escapes. Symlinks are followed: under colcon --symlink-install every
    # installed mesh is a link back into src/.
    share = os.path.normpath(os.path.abspath(share))
    full = os.path.normpath(os.path.join(share, rel))
    if os.path.commonpath([share, full]) != share or not os.path.isfile(full):
        return None
    return full


def ament_share(package: str) -> str | None:
    """Return a package's share directory from the ament index, or None."""
    from ament_index_python.packages import get_package_share_directory, PackageNotFoundError
    try:
        return get_package_share_directory(package)
    except (PackageNotFoundError, ValueError):
        return None


class _Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript',
        '.webmanifest': 'application/manifest+json',
        '.svg': 'image/svg+xml',
        '.stl': 'model/stl',
    }
    resolve_share: ShareResolver = staticmethod(ament_share)
    server_info: bytes = b'{}'

    def do_GET(self) -> None:  # noqa: D102, N802 (adds /server.json)
        if unquote(urlsplit(self.path).path) == SERVER_INFO:
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(self.server_info)))
            self.end_headers()
            self.wfile.write(self.server_info)
            return
        super().do_GET()

    def translate_path(self, path: str) -> str:  # noqa: D102 (adds /package/)
        if unquote(urlsplit(path).path).startswith(PACKAGE_PREFIX):
            # A path that does not exist gives a 404.
            return resolve_package_file(path, self.resolve_share) or '/nonexistent'
        return super().translate_path(path)

    def list_directory(self, path):  # noqa: D102 (no directory listings)
        self.send_error(404)
        return None

    def end_headers(self) -> None:
        # Revalidate every file (If-Modified-Since -> 304): asset names are
        # stable, so a phone must not keep an old app after a rebuild.
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def log_message(self, format, *args) -> None:  # noqa: A002 (base signature)
        pass  # quiet: the ROS log is for robot events


class WebServer:
    """ThreadingHTTPServer on its own daemon thread."""

    def __init__(self, root: str, address: str, port: int,
                 resolve_share: ShareResolver = ament_share,
                 info: dict | None = None) -> None:
        if not os.path.isfile(os.path.join(root, 'index.html')):
            raise FileNotFoundError(f'no index.html in {root} (web app not built?)')
        handler_class = type('Handler', (_Handler,), {
            'resolve_share': staticmethod(resolve_share),
            'server_info': json.dumps(info or {}).encode()})
        handler = functools.partial(handler_class, directory=root)
        self._server = ThreadingHTTPServer((address, port), handler)
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True,
                                        name='operator-web')

    @property
    def port(self) -> int:
        """Return the bound TCP port; differs from the requested one when that was 0."""
        return self._server.server_address[1]

    def start(self) -> None:
        """Start serving."""
        self._thread.start()

    def stop(self) -> None:
        """Stop serving and close the socket."""
        self._server.shutdown()
        self._server.server_close()
