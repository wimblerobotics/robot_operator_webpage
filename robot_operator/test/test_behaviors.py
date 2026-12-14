# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Configured behaviors: parsing, argument filling and which commands are allowed."""

import pytest
from robot_operator.behaviors import (
    BehaviorConfigError, goal_refusal, parse_behaviors, refusal, RobotState, summary)

SPECS = parse_behaviors([
    {'id': 'patrol', 'name': 'Patrol',
     'start': {'service': '/patrol/start_loops', 'type': 'my_pkg/srv/StartPatrol',
               'request': {'loops': '$loops', 'note': 'keep'}},
     'args': [{'name': 'loops', 'min': 1, 'max': 20, 'default': 1}],
     'pause': '/patrol/pause', 'resume': '/patrol/resume', 'stop': '/patrol/stop',
     'status': {'topic': '/patrol/state', 'idle_values': ['idle', ''],
                'paused_values': ['paused']},
     'confirm': True, 'blocks_goals': True},
    {'id': 'dock', 'name': 'Dock',
     'start': {'action': '/dock_robot', 'type': 'nav2_msgs/action/DockRobot',
               'goal': {'dock_id': 'home'}},
     'allowed_when': 'undocked', 'blocks_goals': True},
    {'id': 'undock', 'name': 'Undock',
     'start': {'action': '/undock_robot', 'type': 'nav2_msgs/action/UndockRobot'},
     'allowed_when': 'docked'},
    {'id': 'beep', 'name': 'Beep', 'start': {'service': '/beep', 'type': 'std_srvs/srv/Trigger'}},
])
PATROL, DOCK, UNDOCK, BEEP = SPECS


def state(patrol=None, docked=None, dock_goal=False):
    s = RobotState(docked=docked)
    s.of('patrol').status = patrol
    s.of('dock').goal_active = dock_goal
    return s


def allowed(s):
    out = summary(SPECS, s)['behaviors']
    return {(b, c) for b, v in out.items() for c, ok in v['allowed'].items() if ok}


def test_idle_and_docked():
    assert allowed(state('idle', True)) == {('patrol', 'start'), ('undock', 'start'),
                                            ('beep', 'start')}


def test_idle_and_undocked():
    assert allowed(state('idle', False)) == {('patrol', 'start'), ('dock', 'start'),
                                             ('beep', 'start')}


def test_running_patrol_blocks_others_and_goals():
    s = state('loop 1 of 3', False)
    assert allowed(s) == {('patrol', 'pause')}     # nothing else starts meanwhile
    assert refusal('start', BEEP, SPECS, s) == 'Patrol is running; STOP it first'
    assert refusal('start', DOCK, SPECS, s) == 'Patrol is running; STOP it first'
    assert goal_refusal(SPECS, s) == 'Patrol is running; STOP it first'


def test_paused_patrol():
    s = state('paused', False)
    assert allowed(s) == {('patrol', 'resume')}
    assert summary(SPECS, s)['behaviors']['patrol']['paused'] is True


def test_no_status_yet_and_unknown_dock():
    s = state(None, None)
    assert 'no status' in refusal('start', PATROL, SPECS, s)
    assert refusal('start', DOCK, SPECS, s) == 'dock state unknown'
    assert refusal('start', BEEP, SPECS, s) is None
    assert summary(SPECS, s)['behaviors']['patrol']['state'] == 'no status yet'
    assert summary(SPECS, s)['behaviors']['beep']['state'] is None


def test_action_behavior_runs_while_its_goal_does():
    s = state('idle', False, dock_goal=True)
    assert summary(SPECS, s)['behaviors']['dock']['running'] is True
    assert refusal('start', DOCK, SPECS, s) == 'Dock is already running'
    assert goal_refusal(SPECS, s) == 'Dock is running; STOP it first'


def test_cannot_pause_without_services():
    assert refusal('pause', DOCK, SPECS, state('idle', False)) == 'Dock cannot pause'


def test_fill_replaces_arguments_and_checks_them():
    assert PATROL.fill({'loops': 3}) == {'loops': 3, 'note': 'keep'}
    assert PATROL.fill({}) == {'loops': 1, 'note': 'keep'}
    for bad in (0, 21, 2.5, 'x', True, float('nan')):
        with pytest.raises(ValueError):
            PATROL.fill({'loops': bad})


def test_public_part_hides_endpoints():
    public = PATROL.public()
    assert public == {'id': 'patrol', 'name': 'Patrol', 'can_pause': True, 'confirm': True,
                      'allowed_when': None,
                      'args': [{'name': 'loops', 'min': 1, 'max': 20, 'default': 1,
                                'type': 'int'}]}


@pytest.mark.parametrize('doc, message', [
    ([{'id': 'Bad Id', 'start': {'service': '/x', 'type': 'a/srv/B'}}], 'id must'),
    ([{'id': 'a', 'start': {}}], 'service or action'),
    ([{'id': 'a', 'start': {'service': '/x', 'type': 'a/action/B'}}], 'pkg/srv/Name'),
    ([{'id': 'a', 'start': {'service': 'x', 'type': 'a/srv/B'}}], 'absolute ROS name'),
    ([{'id': 'a', 'start': {'service': '/x', 'type': 'a/srv/B'}, 'allowed_when': 'sometimes'}],
     'allowed_when'),
    ([{'id': 'a', 'start': {'service': '/x', 'type': 'a/srv/B'},
       'args': [{'name': 'n', 'min': 5, 'max': 1}]}], 'bad arg'),
    ([{'id': 'a', 'start': {'service': '/x', 'type': 'a/srv/B'}}] * 2, 'unique'),
])
def test_bad_behaviors_are_rejected(doc, message):
    with pytest.raises(BehaviorConfigError, match=message):
        parse_behaviors(doc)
