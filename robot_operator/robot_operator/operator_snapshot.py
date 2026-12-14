# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Camera snapshots taken by the robot when an app asks.

The app sends the `snapshot` command ({"cameras": [ids] or [] for all,
"label": str, "name": str}); any client may, since nothing moves. For each
camera this subscribes to its topics only for the snapshot, takes the first
image that arrives, pairs it with the annotated image, detections and depth
nearest in time, looks up the camera's and the robot's map pose in TF at the
image's own stamp, and writes the files described in snapshots.py.

A camera's map pose is recorded only when TF connects its frame to the map;
otherwise the record carries the TF error (and, with a gripper, its joint
positions) instead.
"""

from __future__ import annotations

import json
import os
import time
from typing import Any, Callable

import cv2
from geometry_msgs.msg import PoseWithCovarianceStamped
import numpy as np
from rclpy.callback_groups import ReentrantCallbackGroup
from rclpy.duration import Duration
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, qos_profile_sensor_data, QoSProfile, ReliabilityPolicy
from rclpy.task import Future
from rclpy.time import Time
from robot_operator.snapshots import (
    depth_png, detection_items, file_stem, nearest, pose_json, SnapshotCamera, SnapshotConfig,
    stamp_seconds, unique_stem)
from sensor_msgs.msg import CameraInfo, CompressedImage, Image
import tf2_ros
from vision_msgs.msg import Detection2DArray

POLL_S = 0.05
PAIR_WINDOW_S = 0.5     # detections/annotated/depth further than this from the image: none
MAX_LABEL = 200


class _Capture:
    """Messages gathered for one camera during one snapshot."""

    def __init__(self, camera: SnapshotCamera) -> None:
        self.camera = camera
        self.image: Any = None
        self.camera_info: CameraInfo | None = None
        self.depth_info: CameraInfo | None = None
        self.stamped: dict[str, list[tuple[float, Any]]] = {
            'annotated': [], 'detections': [], 'depth': []}
        self.subs: list[Any] = []

    @property
    def image_stamp(self) -> float | None:
        return None if self.image is None else _stamp(self.image)

    def complete(self) -> bool:
        """Image in, and each optional stream has caught up with it."""
        t = self.image_stamp
        if t is None:
            return False
        for role, items in self.stamped.items():
            if getattr(self.camera, role) and not any(s >= t - 0.02 for s, _ in items):
                return False
        if self.camera.camera_info and self.camera_info is None:
            return False
        return not (self.camera.depth_info and self.depth_info is None)


def _stamp(msg: Any) -> float:
    return stamp_seconds(msg.header.stamp.sec, msg.header.stamp.nanosec)


class OperatorSnapshot:
    """Take and save snapshots for the operator app."""

    def __init__(self, node: Node, config: SnapshotConfig,
                 joints: Callable[[], dict[str, Any]] | None = None) -> None:
        self._node = node
        self._config = config
        self._joints = joints
        self._log = node.get_logger()
        self._group = ReentrantCallbackGroup()
        self._tf = tf2_ros.Buffer(cache_time=Duration(seconds=30))
        self._tf_listener = tf2_ros.TransformListener(self._tf, node)
        self._amcl: PoseWithCovarianceStamped | None = None
        # AMCL publishes only on an update; latched, so the last pose is known.
        latched = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL,
                             reliability=ReliabilityPolicy.RELIABLE)
        node.create_subscription(PoseWithCovarianceStamped, '/amcl_pose',
                                 lambda m: setattr(self, '_amcl', m), latched)
        self._last: dict[str, float] = {}
        self._busy = False

    # -- command --------------------------------------------------------------

    async def take(self, client_id: str, args: dict) -> tuple[bool, str]:
        """Handle the app's `snapshot` command; reply with what was saved."""
        if self._busy:
            return False, 'a snapshot is already being taken'
        wanted = args.get('cameras') or [c.id for c in self._config.cameras]
        cameras = [self._config.camera(str(c)) for c in wanted]
        if None in cameras:
            return False, f'unknown camera in {wanted}'
        now = time.monotonic()
        too_soon = [c.id for c in cameras
                    if now - self._last.get(c.id, -1e9) < self._config.min_interval_s]
        if too_soon:
            return False, f'too soon for {", ".join(too_soon)}'
        label = str(args.get('label') or '')[:MAX_LABEL]
        who = {'name': str(args.get('name') or '')[:60], 'client_id': client_id[:80]}
        self._busy = True
        try:
            captures = await self._gather(cameras)
            saved, failed = [], []
            for cap in captures:
                if cap.image is None:
                    continue
                self._last[cap.camera.id] = time.monotonic()
                try:
                    saved.append(self._save(cap, label, who))
                except Exception as e:  # noqa: BLE001 - report it, keep the others
                    failed.append(f'{cap.camera.name}: {e}')
            for cap in captures:
                if cap.image is None:
                    failed.append(f'{cap.camera.name}: no image within '
                                  f'{self._config.wait_s:g} s')
        finally:
            self._busy = False
        if saved:
            self._log.info(f'operator app: snapshot {", ".join(saved)} by {who["name"]}')
        text = '; '.join(filter(None, [
            f'saved {", ".join(saved)}' if saved else '', *failed]))
        return bool(saved), text or 'nothing saved'

    # -- gathering --------------------------------------------------------------

    async def _gather(self, cameras: list[SnapshotCamera]) -> list[_Capture]:
        types = dict(self._node.get_topic_names_and_types())
        captures = [_Capture(c) for c in cameras]
        for cap in captures:
            self._subscribe(cap, types)
        done = Future()
        deadline = time.monotonic() + self._config.wait_s

        def poll() -> None:
            if done.done():
                return
            if all(c.complete() or not c.subs for c in captures) \
                    or time.monotonic() >= deadline:
                done.set_result(True)

        timer = self._node.create_timer(POLL_S, poll, callback_group=self._group)
        try:
            await done
        finally:
            timer.cancel()
            self._node.destroy_timer(timer)
            for cap in captures:
                for sub in cap.subs:
                    self._node.destroy_subscription(sub)
                cap.subs.clear()
        return captures

    def _subscribe(self, cap: _Capture, types: dict[str, list[str]]) -> None:
        cam = cap.camera
        image_type = types.get(cam.image, [''])[0]
        if image_type not in ('sensor_msgs/msg/CompressedImage', 'sensor_msgs/msg/Image'):
            return  # not publishing: reported as no image
        msg_type = CompressedImage if image_type.endswith('CompressedImage') else Image

        def on_image(m: Any) -> None:
            if cap.image is None:
                cap.image = m

        def keep(role: str) -> Callable[[Any], None]:
            return lambda m: cap.stamped[role].append((_stamp(m), m))

        sub = self._node.create_subscription
        qos = qos_profile_sensor_data
        cap.subs.append(sub(msg_type, cam.image, on_image, qos, callback_group=self._group))
        if cam.camera_info:
            cap.subs.append(sub(CameraInfo, cam.camera_info,
                                lambda m: setattr(cap, 'camera_info', m), qos,
                                callback_group=self._group))
        if cam.depth_info:
            cap.subs.append(sub(CameraInfo, cam.depth_info,
                                lambda m: setattr(cap, 'depth_info', m), qos,
                                callback_group=self._group))
        if cam.annotated:
            cap.subs.append(sub(CompressedImage, cam.annotated, keep('annotated'), qos,
                                callback_group=self._group))
        if cam.detections:
            cap.subs.append(sub(Detection2DArray, cam.detections, keep('detections'), qos,
                                callback_group=self._group))
        if cam.depth:
            cap.subs.append(sub(CompressedImage, cam.depth, keep('depth'), qos,
                                callback_group=self._group))

    # -- saving ---------------------------------------------------------------

    def _save(self, cap: _Capture, label: str, who: dict[str, str]) -> str:
        if cap.image is None:
            raise ValueError('no image')
        cam = cap.camera
        stamp = cap.image_stamp
        day, stem = file_stem(cam.id, stamp)
        directory = os.path.join(os.path.expanduser(self._config.directory), day)
        os.makedirs(directory, exist_ok=True)
        stem = unique_stem(directory, stem)

        jpeg, bgr = _jpeg(cap.image)
        _write(directory, stem + '.jpg', jpeg)
        record: dict[str, Any] = {
            'camera': cam.id, 'camera_name': cam.name, 'label': label, 'taken_by': who,
            'saved_at': time.time(),
            'image': {'file': stem + '.jpg', 'topic': cam.image,
                      'frame_id': cap.image.header.frame_id, 'stamp': stamp,
                      'width': int(bgr.shape[1]), 'height': int(bgr.shape[0])},
            'camera_info': _info(cap.camera_info),
        }

        dets = nearest(cap.stamped['detections'], stamp, PAIR_WINDOW_S)
        items = []
        if dets is not None:
            items = detection_items(_detections(dets[1]),
                                    cam.class_names)
            record['detections'] = {'topic': cam.detections, 'stamp': dets[0],
                                    'offset_s': round(dets[0] - stamp, 4), 'items': items}
        elif cam.detections:
            record['detections'] = {'topic': cam.detections, 'items': None,
                                    'error': f'none within {PAIR_WINDOW_S} s of the image'}

        annotated = nearest(cap.stamped['annotated'], stamp, PAIR_WINDOW_S)
        if annotated is not None:
            _write(directory, stem + '_annotated.jpg', bytes(annotated[1].data))
            record['annotated'] = {'file': stem + '_annotated.jpg', 'topic': cam.annotated,
                                   'stamp': annotated[0],
                                   'offset_s': round(annotated[0] - stamp, 4)}
        elif items and not cam.annotated:  # nothing detected: the image says it all
            drawn = _draw(bgr, items)
            if drawn is not None:
                _write(directory, stem + '_annotated.jpg', drawn)
                record['annotated'] = {'file': stem + '_annotated.jpg',
                                       'source': 'drawn by operator_adapter from detections'}

        depth = nearest(cap.stamped['depth'], stamp, PAIR_WINDOW_S)
        if depth is not None:
            png, info = depth_png(depth[1].format, bytes(depth[1].data))
            _write(directory, stem + '_depth.png', png)
            record['depth'] = {'file': stem + '_depth.png', 'topic': cam.depth,
                               'frame_id': depth[1].header.frame_id, 'stamp': depth[0],
                               'offset_s': round(depth[0] - stamp, 4), **info,
                               'camera_info': _info(cap.depth_info)}
        elif cam.depth:
            record['depth'] = {'topic': cam.depth, 'error': 'no depth image near the image'}

        record['camera_pose'] = self._pose(cap.image.header.frame_id, stamp)
        record['robot_pose'] = self._pose(self._config.robot_frame, stamp)
        if self._amcl is not None:
            record['amcl'] = {'stamp': _stamp(self._amcl),
                              'covariance': [round(v, 6) for v in self._amcl.pose.covariance]}
        if self._joints is not None:
            record['gripper_joints'] = self._joints()

        _write(directory, stem + '.json',
               json.dumps(record, indent=2, sort_keys=True).encode())
        with open(os.path.join(directory, 'index.jsonl'), 'a') as f:
            f.write(json.dumps({'file': stem + '.jpg', 'camera': cam.id, 'stamp': stamp,
                                'label': label, 'detections': len(items),
                                'by': who['name']}) + '\n')
        return stem + '.jpg'

    def _pose(self, child: str, stamp: float) -> dict[str, Any]:
        frame = self._config.map_frame
        sec = int(stamp)
        at = Time(seconds=sec, nanoseconds=int(round((stamp - sec) * 1e9)))
        for when, label in ((at, 'image'), (Time(), 'latest')):
            try:
                t = self._tf.lookup_transform(frame, child, when)
            except tf2_ros.TransformException as e:
                error = str(e)
                continue
            tr, q = t.transform.translation, t.transform.rotation
            return pose_json((tr.x, tr.y, tr.z), (q.x, q.y, q.z, q.w), frame, child, label)
        return {'frame': frame, 'child_frame': child, 'error': error}


def _write(directory: str, name: str, data: bytes) -> None:
    with open(os.path.join(directory, name), 'wb') as f:
        f.write(data)


def _jpeg(msg: Any) -> tuple[bytes, np.ndarray]:
    """Return the image as JPEG bytes and decoded BGR pixels."""
    if isinstance(msg, CompressedImage):
        data = bytes(msg.data)
        bgr = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if bgr is None:
            raise ValueError(f'cannot decode {msg.format!r} image')
        if 'jpeg' in msg.format.lower() or 'jpg' in msg.format.lower():
            return data, bgr
    else:
        from cv_bridge import CvBridge
        bgr = CvBridge().imgmsg_to_cv2(msg, desired_encoding='bgr8')
    ok, encoded = cv2.imencode('.jpg', bgr, [cv2.IMWRITE_JPEG_QUALITY, 95])
    if not ok:
        raise ValueError('JPEG encode failed')
    return encoded.tobytes(), bgr


def _info(msg: CameraInfo | None) -> dict[str, Any] | None:
    if msg is None:
        return None
    return {'frame_id': msg.header.frame_id, 'width': msg.width, 'height': msg.height,
            'distortion_model': msg.distortion_model, 'd': list(msg.d), 'k': list(msg.k),
            'r': list(msg.r), 'p': list(msg.p)}


def _detections(msg: Detection2DArray) -> list[dict[str, Any]]:
    out = []
    for d in msg.detections:
        if not d.results:
            continue
        best = max(d.results, key=lambda r: r.hypothesis.score)
        out.append({'class_id': best.hypothesis.class_id, 'score': best.hypothesis.score,
                    'cx': round(d.bbox.center.position.x, 2),
                    'cy': round(d.bbox.center.position.y, 2),
                    'w': round(d.bbox.size_x, 2), 'h': round(d.bbox.size_y, 2)})
    return out


def _draw(bgr: np.ndarray, items: list[dict[str, Any]]) -> bytes | None:
    """Boxes and 'name score' on a copy; None if a box does not fit the image."""
    h, w = bgr.shape[:2]
    out = bgr.copy()
    for it in items:
        b = it['bbox']
        x0, y0 = b['center_x'] - b['width'] / 2, b['center_y'] - b['height'] / 2
        x1, y1 = x0 + b['width'], y0 + b['height']
        if x0 < -2 or y0 < -2 or x1 > w + 2 or y1 > h + 2:
            return None  # boxes in another frame (e.g. the network input): do not guess
        p0, p1 = (int(x0), int(y0)), (int(x1), int(y1))
        cv2.rectangle(out, p0, p1, (0, 255, 0), 2)
        cv2.putText(out, f"{it['class_name']} {it['score']:.2f}", (p0[0], max(12, p0[1] - 4)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 0), 1, cv2.LINE_AA)
    ok, encoded = cv2.imencode('.jpg', out, [cv2.IMWRITE_JPEG_QUALITY, 95])
    return encoded.tobytes() if ok else None
