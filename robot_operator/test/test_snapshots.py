# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Snapshot config, file names and record pieces."""

import os
import struct

import pytest
from robot_operator.catalog import CatalogError, load_catalog
from robot_operator.snapshots import (
    depth_png, detection_items, file_stem, nearest, parse_snapshots, pose_json,
    SnapshotConfigError, unique_stem)

CONFIG = os.path.join(os.path.dirname(__file__), '..', 'config')
PNG = b'\x89PNG\r\n\x1a\n' + b'rest-of-png'


def catalog():
    return load_catalog(os.path.join(CONFIG, 'demo_robot.yaml'))


def test_catalog_cameras_and_public_part():
    snap = catalog().snapshots
    assert [c.id for c in snap.cameras] == ['front', 'gripper']
    assert snap.camera('front').images == ('front_rgb',)
    assert snap.map_frame == 'map' and snap.robot_frame == 'base_link'
    public = snap.public()['cameras'][1]
    assert public == {'id': 'gripper', 'name': 'Gripper camera', 'detections': False,
                      'depth': False, 'images': ['gripper_rgb']}


def test_class_names_are_a_list():
    snap = parse_snapshots({'cameras': [{'id': 'a', 'name': 'A', 'image': '/i',
                                         'class_names': ['person', 'cup']}]})
    assert snap.camera('a').class_names == ('person', 'cup')
    with pytest.raises(SnapshotConfigError):
        parse_snapshots({'cameras': [{'id': 'a', 'name': 'A', 'image': '/i',
                                      'class_names': 'coco'}]})


def test_bad_sections_are_refused():
    with pytest.raises(SnapshotConfigError):
        parse_snapshots({'cameras': [{'id': 'Bad Id', 'name': 'x', 'image': '/i'}]})
    with pytest.raises(SnapshotConfigError):
        parse_snapshots({'cameras': [{'id': 'a', 'name': 'x', 'image': 'relative'}]})
    with pytest.raises(SnapshotConfigError):
        parse_snapshots({'cameras': [{'id': 'a', 'name': 'x', 'image': '/i',
                                      'images': ['nope']}]}, display_ids={'cam'})
    with pytest.raises(SnapshotConfigError):
        parse_snapshots({'cameras': [{'id': 'a', 'name': 'x', 'image': '/i'}] * 2})
    assert parse_snapshots(None) is None


def test_catalog_wraps_snapshot_errors(tmp_path):
    config = tmp_path / 'robot.yaml'
    config.write_text('snapshots:\n  cameras:\n    - {id: a, name: A}\n')
    with pytest.raises(CatalogError):
        load_catalog(str(config))


def test_file_names_follow_camera_and_capture_time(tmp_path):
    day, stem = file_stem('front', 1796779125.4189)
    assert len(day) == 10 and day[4] == '-'
    assert stem.startswith('front_') and stem.endswith('.418')
    (tmp_path / (stem + '.json')).write_text('{}')
    assert unique_stem(str(tmp_path), stem) == stem + '_2'


def test_depth_png_strips_the_compressed_depth_header():
    data = struct.pack('<iff', 0, 0.0, 0.0) + PNG
    png, info = depth_png('16UC1; compressedDepth png', data)
    assert png == PNG
    assert info['encoding'] == '16UC1' and info['units'] == 'mm'
    with pytest.raises(ValueError):
        depth_png('16UC1; compressedDepth png', b'not a png')


def test_detections_keep_name_index_score_and_box():
    names = ('person', 'bicycle', 'car')
    items = detection_items(
        [{'class_id': 'car', 'score': 0.91234, 'cx': 10.0, 'cy': 20.0, 'w': 4.0, 'h': 6.0},
         {'class_id': '1', 'score': 0.5, 'cx': 1, 'cy': 2, 'w': 3, 'h': 4},
         {'class_id': 'tag36h11:7', 'score': 1.0, 'cx': 0, 'cy': 0, 'w': 1, 'h': 1}], names)
    assert items[0] == {'class_index': 2, 'class_name': 'car', 'score': 0.9123,
                        'bbox': {'center_x': 10.0, 'center_y': 20.0, 'width': 4.0,
                                 'height': 6.0}}
    assert (items[1]['class_index'], items[1]['class_name']) == (1, 'bicycle')
    assert (items[2]['class_index'], items[2]['class_name']) == (None, 'tag36h11:7')


def test_nearest_pairs_by_capture_time():
    stamped = [(10.0, 'a'), (10.2, 'b'), (11.0, 'c')]
    assert nearest(stamped, 10.15, 0.5) == (10.2, 'b')
    assert nearest(stamped, 12.0, 0.5) is None
    assert nearest([], 1.0, 0.5) is None


def test_pose_record_has_yaw():
    p = pose_json((1.0, 2.0, 0.5), (0.0, 0.0, 0.7071068, 0.7071068), 'map', 'cam', 'image')
    assert p['yaw_deg'] == pytest.approx(90.0, abs=0.01)
    assert p['time'] == 'image' and p['position'] == [1.0, 2.0, 0.5]
