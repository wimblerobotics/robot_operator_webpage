# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Bind address: the configured subnet only, else loopback."""

from robot_operator.network import LOOPBACK, resolve_bind_address

HOME = '192.168.1.0/24'
ROBOT = ['127.0.0.1', '192.168.7.18', '192.168.1.38', '172.17.0.1']


def test_auto_picks_home_address_not_usb_or_docker():
    assert resolve_bind_address('auto', HOME, ROBOT) == ('192.168.1.38', None)


def test_explicit_address_is_kept():
    assert resolve_bind_address('0.0.0.0', HOME, ROBOT) == ('0.0.0.0', None)


def test_no_home_address_falls_back_to_loopback_with_warning():
    addr, warning = resolve_bind_address('auto', HOME, ['127.0.0.1', '10.211.55.4'])
    assert addr == LOOPBACK
    assert warning and HOME in warning
