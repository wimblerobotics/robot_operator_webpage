# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Camera snapshots: config, file names, records.

Pure logic, no ROS: operator_snapshot.py subscribes, waits and writes; this
module parses the config's `snapshots` section, names the files and
turns messages (already reduced to plain values) into the JSON record saved
next to each picture.

Files, all in <directory>/<YYYY-MM-DD>/ and named after the camera and the
image's own capture time (local time, milliseconds):
  <camera>_<YYYYmmdd-HHMMSS.fff>.jpg            the camera image
  <camera>_<...>_annotated.jpg                  detections drawn (if any)
  <camera>_<...>_depth.png                      16-bit depth (if any)
  <camera>_<...>.json                           the record (pose, detections, ...)
  index.jsonl                                   one line per snapshot
"""

from __future__ import annotations

from dataclasses import dataclass
import datetime as dt
import math
import os
import re
import struct
from typing import Any

DEFAULT_DIRECTORY = '~/robot_operator/snapshots'
# compressedDepth (image_transport): a 12-byte config header, then a PNG.
COMPRESSED_DEPTH_HEADER = 12
PNG_MAGIC = b'\x89PNG\r\n\x1a\n'
TOPIC_KEYS = ('image', 'camera_info', 'annotated', 'detections', 'depth', 'depth_info')
_ID = re.compile(r'^[a-z0-9_]+$')


class SnapshotConfigError(ValueError):
    """The config's snapshots section is malformed."""


@dataclass(frozen=True)
class SnapshotCamera:
    """One camera that can be snapshotted."""

    id: str                         # noqa: A003 (matches the YAML key)
    name: str
    image: str                      # CompressedImage (JPEG) or raw Image topic
    camera_info: str | None = None
    annotated: str | None = None    # CompressedImage with detections drawn
    detections: str | None = None   # vision_msgs/Detection2DArray
    class_names: tuple[str, ...] | None = None  # index -> name for numeric class ids
    depth: str | None = None        # CompressedImage, compressedDepth (16UC1 PNG)
    depth_info: str | None = None
    images: tuple[str, ...] = ()    # display ids of this camera's widgets

    def topics(self) -> dict[str, str]:
        """Return the configured topics by role."""
        return {k: getattr(self, k) for k in TOPIC_KEYS if getattr(self, k)}

    def public(self) -> dict[str, Any]:
        """What the app needs: no topic names."""
        return {'id': self.id, 'name': self.name, 'images': list(self.images),
                'detections': self.detections is not None, 'depth': self.depth is not None}


@dataclass(frozen=True)
class SnapshotConfig:
    """The config's snapshots section."""

    cameras: tuple[SnapshotCamera, ...]
    directory: str = DEFAULT_DIRECTORY
    wait_s: float = 2.0             # how long to wait for each camera's frames
    min_interval_s: float = 0.5     # per camera, between snapshots
    map_frame: str = 'map'
    robot_frame: str = 'base_link'

    def camera(self, camera_id: str) -> SnapshotCamera | None:
        """Return the camera with this id, or None."""
        return next((c for c in self.cameras if c.id == camera_id), None)

    def public(self) -> dict[str, Any]:
        """The part published to the app in /operator/catalog."""
        return {'cameras': [c.public() for c in self.cameras]}


def parse_snapshots(doc: dict[str, Any] | None,
                    display_ids: set[str] | None = None, map_frame: str = 'map',
                    robot_frame: str = 'base_link') -> SnapshotConfig | None:
    """Validate the `snapshots` section (None when absent)."""
    if not doc:
        return None
    cameras = []
    for e in doc.get('cameras') or []:
        cid = str(e.get('id') or '')
        where = f'snapshot camera {cid!r}'
        if not _ID.match(cid):
            raise SnapshotConfigError(f'{where}: id must be lower-case letters, digits, _')
        if not e.get('name') or not e.get('image'):
            raise SnapshotConfigError(f'{where}: needs name and image')
        topics = {k: e.get(k) for k in TOPIC_KEYS}
        for k, t in topics.items():
            if t is not None and not (isinstance(t, str) and t.startswith('/')):
                raise SnapshotConfigError(f'{where}: {k} must be an absolute topic')
        class_names = e.get('class_names')
        if class_names is not None and (not isinstance(class_names, list) or not all(
                isinstance(n, str) for n in class_names)):
            raise SnapshotConfigError(f'{where}: class_names must be a list of names')
        images = tuple(str(i) for i in e.get('images') or [])
        if display_ids is not None:
            unknown = [i for i in images if i not in display_ids]
            if unknown:
                raise SnapshotConfigError(f'{where}: unknown image displays {unknown}')
        cameras.append(SnapshotCamera(
            id=cid, name=str(e['name']), images=images,
            class_names=tuple(class_names) if class_names else None, **topics))
    ids = [c.id for c in cameras]
    if not ids or len(set(ids)) != len(ids):
        raise SnapshotConfigError('snapshots: cameras must be a non-empty list of unique ids')
    try:
        wait_s = float(doc.get('wait_s', 2.0))
        min_interval_s = float(doc.get('min_interval_s', 0.5))
    except (TypeError, ValueError) as e:
        raise SnapshotConfigError(f'snapshots: {e}') from e
    if not 0.2 <= wait_s <= 10.0 or not 0.0 <= min_interval_s <= 60.0:
        raise SnapshotConfigError('snapshots: wait_s 0.2-10, min_interval_s 0-60')
    return SnapshotConfig(
        cameras=tuple(cameras), directory=str(doc.get('directory') or DEFAULT_DIRECTORY),
        wait_s=wait_s, min_interval_s=min_interval_s,
        map_frame=str(doc.get('map_frame') or map_frame),
        robot_frame=str(doc.get('robot_frame') or robot_frame))


def stamp_seconds(sec: int, nanosec: int) -> float:
    """Return a ROS time as float seconds."""
    return sec + nanosec * 1e-9


def file_stem(camera_id: str, stamp_s: float) -> tuple[str, str]:
    """Return (day directory name, file stem) for an image taken at stamp_s."""
    t = dt.datetime.fromtimestamp(stamp_s)
    return t.strftime('%Y-%m-%d'), f'{camera_id}_{t:%Y%m%d-%H%M%S}.{t.microsecond // 1000:03d}'


def unique_stem(directory: str, stem: str) -> str:
    """Add _2, _3, ... if a snapshot of the same frame was already saved."""
    candidate, n = stem, 1
    while os.path.exists(os.path.join(directory, candidate + '.json')):
        n += 1
        candidate = f'{stem}_{n}'
    return candidate


def depth_png(fmt: str, data: bytes) -> tuple[bytes, dict[str, Any]]:
    """Extract the PNG from a compressedDepth message; return it and its description.

    A 16UC1 image is depth in millimetres (0 = no data). A 32FC1 image is
    stored quantized as inverse depth; the two header floats are kept so it
    can be decoded, but the PNG alone is not metres.
    """
    start = data.find(PNG_MAGIC)
    if start < 0:
        raise ValueError(f'no PNG in compressedDepth data (format {fmt!r})')
    info: dict[str, Any] = {'format': fmt}
    if start >= COMPRESSED_DEPTH_HEADER:
        header = data[start - COMPRESSED_DEPTH_HEADER:start]
        _, a, b = struct.unpack('<iff', header)
        info['quantization'] = [a, b]
    info['encoding'] = fmt.split(';')[0].strip()
    info['units'] = 'mm' if info['encoding'] == '16UC1' else 'see format'
    return data[start:], info


def detection_items(detections: list[dict[str, Any]],
                    class_names: tuple[str, ...] | None) -> list[dict[str, Any]]:
    """Return the record's detections, with the class index when known.

    Each input is {class_id, score, cx, cy, w, h} from one Detection2D's best
    hypothesis; the box is in the image's pixels (center and size).
    """
    items = []
    for d in detections:
        name = str(d['class_id'])
        index: int | None = None
        if name.isdigit():
            index = int(name)
            if class_names and index < len(class_names):
                name = class_names[index]
        elif class_names and name in class_names:
            index = class_names.index(name)
        items.append({
            'class_index': index, 'class_name': name, 'score': round(float(d['score']), 4),
            'bbox': {'center_x': d['cx'], 'center_y': d['cy'],
                     'width': d['w'], 'height': d['h']},
        })
    return items


def pose_json(translation: tuple[float, float, float],
              rotation_xyzw: tuple[float, float, float, float],
              frame: str, child: str, at: str) -> dict[str, Any]:
    """Return a pose (child in frame) for the record; `at` says which time was used."""
    x, y, z, w = rotation_xyzw
    yaw = math.atan2(2.0 * (w * z + x * y), 1.0 - 2.0 * (y * y + z * z))
    return {
        'frame': frame, 'child_frame': child, 'time': at,
        'position': [round(v, 4) for v in translation],
        'orientation_xyzw': [round(v, 6) for v in rotation_xyzw],
        'yaw_deg': round(math.degrees(yaw), 2),
    }


def nearest(stamped: list[tuple[float, Any]], target: float,
            max_offset_s: float) -> tuple[float, Any] | None:
    """Return the (stamp, value) closest to target within max_offset_s, or None."""
    best = min(stamped, key=lambda sv: abs(sv[0] - target), default=None)
    if best is None or abs(best[0] - target) > max_offset_s:
        return None
    return best
