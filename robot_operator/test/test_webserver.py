# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Static web server for the app: serves files, no listings, cache headers."""

import urllib.error
import urllib.request

import pytest
from robot_operator.webserver import resolve_package_file, WebServer


@pytest.fixture
def share(tmp_path):
    """A fake package share with a mesh and a file that must not be served."""
    root = tmp_path / 'share' / 'description'
    (root / 'meshes').mkdir(parents=True)
    (root / 'meshes' / 'chassis.stl').write_bytes(b'solid x')
    (root / 'launch.py').write_text('secret')
    (tmp_path / 'outside.stl').write_bytes(b'solid y')
    # colcon --symlink-install: the installed mesh is a link into src/.
    (tmp_path / 'src_wheel.stl').write_bytes(b'solid wheel')
    (root / 'meshes' / 'wheel.stl').symlink_to(tmp_path / 'src_wheel.stl')
    return {'description': str(root)}.get


@pytest.fixture
def server(tmp_path, share):
    (tmp_path / 'index.html').write_text('<!DOCTYPE html><title>t</title>')
    (tmp_path / 'assets').mkdir()
    (tmp_path / 'assets' / 'app-1.js').write_text('console.log(1)')
    (tmp_path / 'manifest.webmanifest').write_text('{}')
    web = tmp_path / 'web'
    web.mkdir()
    for f in ('index.html', 'manifest.webmanifest'):
        (tmp_path / f).rename(web / f)
    (tmp_path / 'assets').rename(web / 'assets')
    s = WebServer(str(web), '127.0.0.1', 0, resolve_share=share, info={'bridge_port': 9876})
    s.start()
    yield f'http://127.0.0.1:{s.port}'
    s.stop()


def get(url):
    with urllib.request.urlopen(url, timeout=5) as r:
        return r.status, r.headers, r.read()


def test_index_not_cached(server):
    status, headers, body = get(server + '/')
    assert status == 200 and b'<title>t</title>' in body
    assert headers['Cache-Control'] == 'no-cache'


def test_assets_revalidated_with_js_type(server):
    status, headers, _ = get(server + '/assets/app-1.js')
    assert status == 200
    assert headers['Content-Type'].startswith('text/javascript')
    assert headers['Cache-Control'] == 'no-cache'
    assert headers['Last-Modified']


def test_unchanged_file_gives_304(server):
    _, headers, _ = get(server + '/assets/app-1.js')
    req = urllib.request.Request(server + '/assets/app-1.js',
                                 headers={'If-Modified-Since': headers['Last-Modified']})
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(req, timeout=5)
    assert e.value.code == 304


def test_manifest_type(server):
    _, headers, _ = get(server + '/manifest.webmanifest')
    assert headers['Content-Type'] == 'application/manifest+json'


def test_no_directory_listing(server):
    with pytest.raises(urllib.error.HTTPError) as e:
        get(server + '/assets/')
    assert e.value.code == 404


def test_missing_build_is_reported(tmp_path):
    with pytest.raises(FileNotFoundError):
        WebServer(str(tmp_path), '127.0.0.1', 0)


def test_mesh_served_from_package_share(server):
    status, headers, body = get(server + '/package/description/meshes/chassis.stl')
    assert status == 200 and body == b'solid x'
    assert headers['Content-Type'] == 'model/stl'


@pytest.mark.parametrize('path', [
    '/package/description/launch.py',           # not a mesh
    '/package/description/../outside.stl',      # leaves the share
    '/package/description/%2e%2e/outside.stl',  # same, encoded
    '/package/nope/meshes/chassis.stl',         # unknown package
    '/package/description/meshes/missing.stl',
])
def test_package_route_refuses(server, path):
    with pytest.raises(urllib.error.HTTPError) as e:
        get(server + path)
    assert e.value.code == 404


def test_symlinked_mesh_served(server):
    status, _, body = get(server + '/package/description/meshes/wheel.stl')
    assert status == 200 and body == b'solid wheel'


def test_resolve_package_file_rejects_traversal(share):
    assert resolve_package_file('/package/description/meshes/chassis.stl', share)
    assert resolve_package_file('/package/description/meshes/../../outside.stl', share) is None


def test_server_json_names_the_bridge_port(server):
    status, headers, body = get(server + '/server.json')
    assert status == 200 and headers['Content-Type'] == 'application/json'
    assert body == b'{"bridge_port": 9876}'
