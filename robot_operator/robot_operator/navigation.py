# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Pose estimate and goal checks for the operator app (no ROS).

The page sends x, y and yaw in the map frame; these helpers validate them
and build what the initial-pose topic and Nav2 need.
"""

from __future__ import annotations

import math

MAX_COORD_M = 500.0

# RViz "2D Pose Estimate" covariance: 0.5 m standard deviation in x and y,
# about 15 deg in yaw. AMCL spreads its particles by it.
POSE_XY_STDDEV_M = 0.5
POSE_YAW_STDDEV_DEG = 15.0


class PoseError(ValueError):
    """The app sent a pose that cannot be used."""


def pose_from_args(args: dict) -> tuple[float, float, float]:
    """Return (x, y, yaw) from {"x", "y", "yaw"}; raise PoseError if invalid."""
    try:
        x, y, yaw = (float(args[k]) for k in ('x', 'y', 'yaw'))
    except (KeyError, TypeError, ValueError) as e:
        raise PoseError('need numbers x, y, yaw') from e
    if not all(math.isfinite(v) for v in (x, y, yaw)):
        raise PoseError('x, y, yaw must be finite')
    if abs(x) > MAX_COORD_M or abs(y) > MAX_COORD_M:
        raise PoseError('pose is far outside any map')
    return x, y, math.remainder(yaw, 2.0 * math.pi)


def yaw_quaternion(yaw: float) -> tuple[float, float, float, float]:
    """Return (x, y, z, w) for a rotation of `yaw` about +z."""
    return 0.0, 0.0, math.sin(yaw / 2.0), math.cos(yaw / 2.0)


def initialpose_covariance(xy_stddev_m: float = POSE_XY_STDDEV_M,
                           yaw_stddev_deg: float = POSE_YAW_STDDEV_DEG) -> list[float]:
    """Return the 6x6 row-major covariance for the initial-pose topic."""
    cov = [0.0] * 36
    cov[0] = cov[7] = xy_stddev_m ** 2
    cov[35] = math.radians(yaw_stddev_deg) ** 2
    return cov
