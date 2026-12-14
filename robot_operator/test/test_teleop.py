# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Control lock and teleop dead-man."""

import pytest
from robot_operator.teleop import ControlLock, TeleopGate, ZERO


@pytest.fixture
def gate():
    lock = ControlLock()
    lock.take('ipad', 'iPad', now=0.0)
    return TeleopGate(lock, max_linear=0.4, max_angular=1.0)


def test_viewer_cannot_drive(gate):
    assert gate.on_teleop('phone', 0.3, 0.0, True, 0.1) is None
    assert not gate.driving


def test_held_stick_drives_and_is_clamped(gate):
    assert gate.on_teleop('ipad', 0.2, 0.5, True, 0.1) == (0.2, 0.5)
    assert gate.on_teleop('ipad', 2.0, -9.0, True, 0.15) == (0.4, -1.0)


def test_non_finite_values_become_zero(gate):
    assert gate.on_teleop('ipad', float('nan'), float('inf'), True, 0.1) == (0.0, 0.0)


def test_release_sends_one_zero(gate):
    gate.on_teleop('ipad', 0.2, 0.0, True, 0.1)
    assert gate.on_teleop('ipad', 0.0, 0.0, False, 0.15) == ZERO
    assert gate.on_teleop('ipad', 0.0, 0.0, False, 0.2) is None   # heartbeats only
    assert gate.tick(0.3) is None


def test_heartbeat_gap_stops_within_timeout(gate):
    gate.on_teleop('ipad', 0.2, 0.0, True, 1.0)
    assert gate.tick(1.24) is None
    assert gate.tick(1.26) == ZERO              # plus one 50 ms tick, < 300 ms
    assert gate.tick(1.4) is None               # zero once, then nothing
    assert not gate.driving


def test_owner_times_out_and_must_retake(gate):
    gate.on_teleop('ipad', 0.0, 0.0, False, 1.0)
    gate.tick(10.9)
    assert gate.lock.owner is not None
    gate.tick(11.1)                             # 10 s without a heartbeat
    assert gate.lock.owner is None
    assert gate.on_teleop('ipad', 0.2, 0.0, True, 11.2) is None  # never restored on its own


def test_short_stall_keeps_control_but_stops_driving(gate):
    # An iPad screenshot can pause Safari for about 3 s, and Wi-Fi can stall
    # as long; neither should cost control (the dead-man still stops driving).
    gate.on_teleop('ipad', 0.2, 0.0, True, 1.0)
    assert gate.tick(1.3) == ZERO               # the 0.25 s dead-man still stops
    gate.tick(4.4)
    assert gate.lock.owner is not None
    assert gate.on_teleop('ipad', 0.2, 0.0, True, 4.5) == (0.2, 0.0)


def test_owner_that_never_sends_times_out():
    lock = ControlLock()
    lock.take('mac', 'Mac', now=10.0)
    gate = TeleopGate(lock, 0.4, 1.0)
    gate.tick(20.1)
    assert lock.owner is None


def test_stop_zeroes_but_keeps_control(gate):
    gate.on_teleop('ipad', 0.2, 0.0, True, 10.0)
    assert gate.stop() == ZERO
    gate.tick(10.1)
    assert gate.lock.is_owner('ipad')     # STOP is not a release
    assert gate.on_teleop('ipad', 0.1, 0.0, True, 10.2) == (0.1, 0.0)


def test_take_over_stops_previous_driver(gate):
    gate.on_teleop('ipad', 0.2, 0.0, True, 0.1)
    previous = gate.lock.take('mac', 'Mac', 0.2)
    assert previous is not None and previous.client_id == 'ipad'
    assert gate.control_changed() == ZERO
    assert gate.on_teleop('ipad', 0.2, 0.0, True, 0.25) is None
    assert gate.on_teleop('mac', 0.1, 0.0, True, 0.3) == (0.1, 0.0)


def test_retake_by_same_client_reports_no_previous():
    lock = ControlLock()
    lock.take('ipad', 'iPad', 0.0)
    assert lock.take('ipad', 'iPad', 1.0) is None


def test_release_only_by_owner():
    lock = ControlLock()
    lock.take('ipad', 'iPad', 0.0)
    assert not lock.release('mac')
    assert not lock.release('')
    assert lock.release('ipad') and lock.owner is None
