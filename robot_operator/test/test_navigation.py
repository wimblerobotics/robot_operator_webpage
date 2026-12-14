# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Pose estimate and goal checks."""

import math

import pytest
from robot_operator.navigation import (
    initialpose_covariance, pose_from_args, PoseError, yaw_quaternion)


def test_pose_from_args_normalizes_yaw():
    x, y, yaw = pose_from_args({'x': 1, 'y': '-2.5', 'yaw': 3 * math.pi / 2})
    assert (x, y) == (1.0, -2.5)
    assert yaw == pytest.approx(-math.pi / 2)


@pytest.mark.parametrize('args', [
    {}, {'x': 1, 'y': 2}, {'x': 'a', 'y': 0, 'yaw': 0}, {'x': None, 'y': 0, 'yaw': 0},
    {'x': float('nan'), 'y': 0, 'yaw': 0}, {'x': 0, 'y': float('inf'), 'yaw': 0},
    {'x': 1e6, 'y': 0, 'yaw': 0},
])
def test_bad_poses_rejected(args):
    with pytest.raises(PoseError):
        pose_from_args(args)


def test_yaw_quaternion():
    assert yaw_quaternion(0.0) == pytest.approx((0, 0, 0, 1))
    assert yaw_quaternion(math.pi / 2) == pytest.approx((0, 0, math.sqrt(0.5), math.sqrt(0.5)))


def test_covariance_matches_rviz():
    cov = initialpose_covariance()
    assert len(cov) == 36 and cov[0] == cov[7] == 0.25
    assert cov[35] == pytest.approx(0.0685, abs=1e-4)
    assert sum(cov) == pytest.approx(0.5 + cov[35])


def test_covariance_follows_the_config():
    cov = initialpose_covariance(1.0, 90.0)
    assert cov[0] == cov[7] == 1.0
    assert cov[35] == pytest.approx((math.pi / 2) ** 2)
