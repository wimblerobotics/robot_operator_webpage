# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Gripper jog sticks: hold to move, bounded lead, stop on release or silence."""

import os

import pytest
from robot_operator.gripper import GripperConfigError, GripperJog, parse_gripper
from robot_operator.teleop import ControlLock
import yaml

CONFIG = os.path.join(os.path.dirname(__file__), '..', 'config', 'demo_robot.yaml')


@pytest.fixture
def config():
    with open(CONFIG, encoding='utf-8') as f:
        return parse_gripper(yaml.safe_load(f)['gripper'])


@pytest.fixture
def jog(config):
    lock = ControlLock()
    lock.take('ipad', 'iPad', now=0.0)
    j = GripperJog(config, lock)
    for joint, position in (('lift', 0.2), ('wrist', 0.0), ('claw', 0.6)):
        j.update_joint(joint, position, True, '', 0.0)
    return j


def moves(commands):
    return {c[1]: c[2] for c in commands if c[0] == 'move'}


def stops(commands):
    return sorted(c[1] for c in commands if c[0] == 'stop')


def test_demo_config_pairs_three_joints(config):
    assert set(config.joints) == {'lift', 'wrist', 'claw'}
    pairs = {s.id: (s.x.joint if s.x else None, s.y.joint if s.y else None)
             for s in config.sticks}
    assert pairs == {'arm': ('wrist', 'lift'), 'claw': (None, 'claw')}
    assert config.public()['camera_device'] == 'Gripper camera'


def test_viewer_cannot_move(jog):
    assert jog.on_jog('phone', 'arm', 1.0, 1.0, True, 0.0) == []
    assert jog.tick(0.1) == []


def test_held_stick_moves_both_joints_in_proportion(jog):
    jog.on_jog('ipad', 'arm', 0.5, 1.0, True, 0.0)
    m = moves(jog.tick(0.1))
    assert m['lift'] == pytest.approx(0.2 + 0.1 * 0.1)      # full stick, one tick
    assert m['wrist'] == pytest.approx(0.5 * 0.6 * 0.1)     # half stick


def test_release_stops_at_once(jog):
    jog.on_jog('ipad', 'arm', 0.0, 1.0, True, 0.0)
    jog.tick(0.1)
    assert stops(jog.on_jog('ipad', 'arm', 0.0, 0.0, False, 0.15)) == ['lift']
    assert jog.tick(0.2) == []


def test_lost_messages_stop_within_timeout(jog):
    jog.on_jog('ipad', 'arm', 0.0, 1.0, True, 0.0)
    assert moves(jog.tick(0.1))
    assert stops(jog.tick(0.3)) == ['lift']       # 0.3 s since the last message
    assert jog.tick(0.4) == []


def test_target_never_leads_measured_by_more_than_the_lead(jog, config):
    jog.on_jog('ipad', 'arm', 0.0, 1.0, True, 0.0)
    lead = config.joints['lift'].max_speed * config.joints['lift'].lead_s
    for k in range(1, 30):                         # the joint does not move
        jog.on_jog('ipad', 'arm', 0.0, 1.0, True, k * 0.1)
        target = moves(jog.tick(k * 0.1))['lift']
        jog.update_joint('lift', 0.2, True, '', k * 0.1)
        assert target <= 0.2 + lead + 1e-9


def test_limits_clamp_targets(jog):
    jog.update_joint('lift', 0.495, True, '', 0.0)
    jog.on_jog('ipad', 'arm', 0.0, 1.0, True, 0.0)
    assert moves(jog.tick(0.1))['lift'] == pytest.approx(0.5)


def test_unready_or_stale_joint_does_not_move(jog):
    jog.update_joint('wrist', 0.0, False, 'driver fault', 0.0)
    jog.on_jog('ipad', 'arm', 1.0, 0.0, True, 0.0)
    assert 'wrist' not in moves(jog.tick(0.1))
    assert jog.status(0.1)['joints']['wrist']['reason'] == 'driver fault'
    jog.on_jog('ipad', 'arm', 0.0, 1.0, True, 2.0)
    assert 'lift' not in moves(jog.tick(2.1))      # last state at 0.0: stale


def test_stop_all_and_lost_control(jog):
    jog.on_jog('ipad', 'arm', 1.0, 1.0, True, 0.0)
    jog.tick(0.1)
    assert stops(jog.stop_all()) == ['lift', 'wrist']
    jog.on_jog('ipad', 'arm', 1.0, 1.0, True, 0.2)
    jog.lock.release('ipad')
    assert stops(jog.tick(0.25)) == []             # nothing moved since stop_all
    assert jog.tick(0.3) == []


def test_non_finite_stick_is_no_motion(jog):
    jog.on_jog('ipad', 'arm', float('nan'), float('inf'), True, 0.0)
    assert moves(jog.tick(0.1)) == {}


def test_stop_holds_just_ahead_of_a_moving_trajectory_joint(jog):
    jog.on_jog('ipad', 'arm', 0.0, 1.0, True, 0.0)
    for k in range(1, 6):
        jog.on_jog('ipad', 'arm', 0.0, 1.0, True, k * 0.1)
        jog.tick(k * 0.1)
    stop = jog.on_jog('ipad', 'arm', 0.0, 0.0, False, 0.6)
    hold = next(c[2] for c in stop if c[1] == 'lift')
    assert 0.2 < hold <= 0.2 + 0.1 * 0.25 + 1e-9


def test_claw_target_is_the_end_of_travel(jog):
    jog.on_jog('ipad', 'claw', 0.0, 1.0, True, 0.0)
    assert moves(jog.tick(0.1)) == {'claw': 1.2}
    jog.update_joint('claw', 1.1, True, '', 0.1)   # a fast claw: still the end, no flip
    jog.on_jog('ipad', 'claw', 0.0, 1.0, True, 0.15)
    assert moves(jog.tick(0.2)) == {'claw': 1.2}
    jog.on_jog('ipad', 'claw', 0.0, -1.0, True, 0.25)
    assert moves(jog.tick(0.3)) == {'claw': 0.0}


def test_refusal_reason_clears_when_the_joint_is_ready_again(jog):
    jog.update_joint('wrist', 0.0, True, '', 0.0)
    jog.on_jog('ipad', 'arm', 1.0, 0.0, True, 3.0)
    jog.tick(3.1)                                  # stale: refused
    assert jog.status(3.1)['joints']['wrist']['reason'] == 'no recent data'
    jog.update_joint('wrist', 0.0, True, '', 3.1)
    assert jog.status(3.1)['joints']['wrist'] == {
        'position': 0.0, 'ready': True, 'reason': '', 'moving': False,
        'effort': None, 'effort_limit': 0.3}


def test_effort_and_its_scale_reach_the_app(jog, config):
    jog.update_joint('claw', 0.5, True, '', 0.0, effort=0.1)
    status = jog.status(0.0)['joints']['claw']
    assert status['effort'] == 0.1 and status['effort_limit'] == 0.2
    assert config.joints['lift'].public()['homeable'] is True
    assert config.joints['claw'].public()['homeable'] is False


@pytest.mark.parametrize('doc, message', [
    ({'joints': [{'id': 'a', 'kind': 'elevator', 'min': 0, 'max': 1, 'max_speed': 1}]},
     'kind must be'),
    ({'joints': [{'id': 'a', 'kind': 'trajectory', 'min': 1, 'max': 0, 'max_speed': 1,
                  'ros': {'joint_states': '/js', 'joint': 'a', 'topic': '/t', 'action': '/a'}}]},
     'min < max'),
    ({'joints': [{'id': 'a', 'kind': 'trajectory', 'min': 0, 'max': 1, 'max_speed': 1,
                  'ros': {'joint_states': '/js'}}]}, 'ros needs'),
    ({'joints': [], 'sticks': [{'id': 's', 'x': {'joint': 'nope'}}]}, 'unknown joint'),
])
def test_bad_gripper_sections_are_rejected(doc, message):
    with pytest.raises(GripperConfigError, match=message):
        parse_gripper(doc)


def test_reset_spec(config):
    assert config.resets == ()
    g = parse_gripper({
        'joints': [{'id': 'w', 'kind': 'gripper', 'min': 0, 'max': 1, 'max_speed': 1,
                    'ros': {'joint_states': '/js', 'joint': 'w', 'action': '/a'}}],
        'resets': [{'id': 'servos', 'name': 'Reset servos', 'joints': ['w'],
                    'controller_manager': '/controller_manager', 'component': 'Servos',
                    'controllers': ['claw_controller']}]})
    assert g.public()['resets'] == [{'id': 'servos', 'name': 'Reset servos', 'joints': ['w']}]
