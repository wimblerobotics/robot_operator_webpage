# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Trajectory and claw drivers: goals sent for jog moves and stops (no ROS graph)."""

import pytest
from robot_operator import operator_gripper as og
from robot_operator.gripper import JointSpec


class FakeFuture:

    def __init__(self, result=None):
        self._result = result
        self.callbacks = []

    def add_done_callback(self, cb):
        self.callbacks.append(cb)

    def result(self):
        return self._result


class FakeHandle:

    def __init__(self):
        self.accepted = True
        self.cancelled = False
        self.result_future = FakeFuture()

    def get_result_async(self):
        return self.result_future

    def cancel_goal_async(self):
        self.cancelled = True


class FakeActionClient:

    def __init__(self, _node, _type, _name):
        self.goals = []

    def server_is_ready(self):
        return True

    def send_goal_async(self, goal):
        self.goals.append(goal)
        return FakeFuture()


class FakeServiceClient:

    def __init__(self):
        self.calls = 0

    def service_is_ready(self):
        return True

    def call_async(self, _request):
        self.calls += 1


class FakeNode:

    def create_client(self, *_args, **_kwargs):
        return FakeServiceClient()


def spec(kind, minimum, maximum):
    return JointSpec(id=kind, name=kind, kind=kind, units='m', minimum=minimum,
                     maximum=maximum, max_speed=0.1, lead_s=0.3,
                     plus='+', minus='-',
                     ros={'action': '/a', 'topic': '/t', 'joint': 'j', 'effort': 0.15})


@pytest.fixture
def patched(monkeypatch):
    monkeypatch.setattr(og, 'ActionClient', FakeActionClient)


def test_claw_sends_one_goal_to_the_end_and_cancels_on_release(patched):
    c = og._Claw(FakeNode(), spec('gripper', 0.0, 2.55))
    c.move(2.55, 1.89)                        # open: the jog's target is the end
    c.move(2.55, 2.40)                        # the claw is fast: still opening, no flip
    assert [g.command.position[0] for g in c._client.goals] == [2.55]
    assert c._client.goals[0].command.effort[0] == 0.15
    c.stop()
    assert c._cancel.calls == 1
    c.move(0.0, 1.90)                         # close: to the configured minimum
    assert c._client.goals[-1].command.position[0] == 0.0


class FakePublisher:

    def __init__(self):
        self.messages = []

    def publish(self, msg):
        self.messages.append(msg)


class FakeTrajectoryNode(FakeNode):

    def __init__(self):
        self.pub = FakePublisher()

    def create_publisher(self, *_args, **_kwargs):
        return self.pub


def test_trajectory_moves_by_short_segments_and_holds_on_stop():
    node = FakeTrajectoryNode()
    t = og._Trajectory(node, spec('trajectory', -1.0, 1.0))
    t.move(0.3, 0.2)
    t.stop(0.25)                              # hold where the joint is
    t.stop(None)                              # position unknown: nothing to send
    assert [m.points[0].positions[0] for m in node.pub.messages] == [0.3, 0.25]
    assert node.pub.messages[0].joint_names == ['j']
