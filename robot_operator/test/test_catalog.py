# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Configuration loading and bridge whitelist generation."""

import copy
import json
from pathlib import Path
import re

import pytest
from robot_operator.catalog import CatalogError, load_catalog, parse_catalog
import yaml

CONFIG = Path(__file__).resolve().parents[1] / 'config'


@pytest.fixture(scope='module')
def doc():
    with open(CONFIG / 'example_robot.yaml') as f:
        return yaml.safe_load(f)


@pytest.fixture(scope='module')
def catalog():
    return load_catalog(str(CONFIG / 'example_robot.yaml'))


def allowed(patterns, name):
    return any(re.match(p, name) for p in patterns)


def test_example_config_loads(catalog):
    ids = [d.id for d in catalog.displays]
    assert {'map', 'scan', 'plan', 'front_rgb'} <= set(ids)
    assert catalog.display('front_rgb').section == 'images'
    assert catalog.display('front_rgb').device == 'Front camera'
    assert catalog.robot['name'] == 'My Robot'
    assert catalog.network.address == '127.0.0.1'
    assert catalog.teleop.cmd_vel_topic == '/cmd_vel_teleop'
    assert [b.id for b in catalog.behaviors] == ['patrol', 'dock', 'undock']
    assert catalog.gripper is None
    assert catalog.navigation is not None


def test_demo_config_loads():
    c = load_catalog(str(CONFIG / 'demo_robot.yaml'))
    assert c.gripper is not None and c.gripper.camera_device == 'Gripper camera'
    assert c.behaviors[0].args[0].name == 'loops'


def test_rate_capped_topics_only_reach_bridge_as_relay_copies(catalog):
    wl = catalog.topic_whitelist()
    assert allowed(wl, '/operator/scan')
    assert not allowed(wl, '/scan')
    assert allowed(wl, '/operator/camera/image_raw/compressed')
    assert not allowed(wl, '/camera/image_raw/compressed')


def test_uncapped_and_status_topics_are_direct(catalog):
    wl = catalog.topic_whitelist()
    for topic in ('/map', '/map_updates', '/tf', '/tf_static', '/robot_description',
                  '/battery_state', '/estop/state', '/localization/ok', '/operator/catalog',
                  '/operator/behaviors', '/operator/control_owner'):
        assert allowed(wl, topic), topic


def test_whitelist_is_anchored(catalog):
    wl = catalog.topic_whitelist()
    assert not allowed(wl, '/map_extra')
    assert not allowed(wl, '/x/map')


def test_only_estop_and_adapter_services_are_callable(catalog):
    wl = catalog.service_whitelist()
    assert allowed(wl, '/estop')
    assert allowed(wl, '/operator/command')
    for robot_service in ('/patrol/start', '/patrol/stop', '/navigate_to_pose/_action/send_goal'):
        assert not allowed(wl, robot_service), robot_service


def test_clients_publish_only_the_teleop_stick(catalog):
    assert catalog.client_topic_whitelist() == ['^/operator/teleop$']
    demo = load_catalog(str(CONFIG / 'demo_robot.yaml'))
    assert allowed(demo.client_topic_whitelist(), '/operator/gripper_jog')
    assert not allowed(demo.client_topic_whitelist(), '/cmd_vel_teleop')


def test_json_hides_robot_endpoints(catalog):
    data = json.loads(catalog.to_json())
    assert data['version'] == 2
    assert data['robot']['name'] == 'My Robot'
    assert data['estop_service'] == '/estop'
    text = json.dumps(data['behaviors'])
    assert '/patrol/start' not in text and '/dock_robot' not in text
    scan = next(d for d in data['displays'] if d['id'] == 'scan')
    assert scan['topics'] == ['/operator/scan']


def test_maps_and_latched_topics_never_go_stale_unless_configured(doc):
    # Nav2 may send a costmap only when it changes: silence is not staleness.
    d = copy.deepcopy(doc)
    for e in d['displays']:
        e.pop('stale_after_s', None)
    c = parse_catalog(d)
    assert c.display('global_costmap').stale_after_s == 0
    assert c.display('map').stale_after_s == 0
    assert c.display('robot_model').stale_after_s == 0
    assert c.display('robot_pose').stale_after_s == 0  # qos: latched
    assert c.display('scan').stale_after_s == 2.0
    # An explicit value wins (a costmap republished every second).
    for e in d['displays']:
        e['stale_after_s'] = 5.0
    assert parse_catalog(d).display('global_costmap').stale_after_s == 5.0


def test_scan_relay_reads_best_effort_source(catalog):
    # Lidar drivers publish best effort; a reliable subscription gets nothing.
    from rclpy.qos import ReliabilityPolicy
    from robot_operator.operator_adapter import qos_for
    src, dst, kind, rate = next(r for r in catalog.relays() if r[0] == '/scan')
    assert (dst, kind, rate) == ('/operator/scan', 'sensor_data', 5.0)
    sub, _ = qos_for(kind)
    assert sub.reliability == ReliabilityPolicy.BEST_EFFORT


def test_minimal_config_has_safe_defaults():
    c = parse_catalog({})
    assert c.network.address == '127.0.0.1'
    assert c.teleop.caps['heartbeat_timeout_s'] == 0.25
    assert c.behaviors == () and c.gripper is None and c.navigation is None
    assert c.open_services() == []
    assert json.loads(c.to_json())['estop_service'] is None


@pytest.mark.parametrize('change, message', [
    (lambda d: d['displays'].append(dict(d['displays'][0])), 'duplicate display id'),
    (lambda d: d['layouts'].update({'Bad': ['nope']}), 'unknown displays'),
    (lambda d: d['displays'][0].update(qos='fast'), 'qos'),
    (lambda d: d['displays'][0].update(type='Hologram'), 'type'),
    (lambda d: d['displays'][0].update(options={'glow': 1}), 'unknown options'),
    (lambda d: d['images'][0]['types'][0].update(topic='/camera/image_raw'), 'not a compressed'),
    (lambda d: d['teleop'].update(max_linear_mps=-1), 'must be > 0'),
    (lambda d: d['network'].update(address='auto', subnet=''), 'needs a subnet'),
    (lambda d: d.pop('docked_topic'), 'docked_topic'),
    (lambda d: d['status']['items'][0].update(type='float'), 'type must be'),
    (lambda d: d['safety'].update(estop_service='estop'), 'absolute ROS name'),
])
def test_bad_configs_are_rejected(doc, change, message):
    d = copy.deepcopy(doc)
    change(d)
    with pytest.raises(CatalogError, match=message):
        parse_catalog(d)
