# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""RateCap passes at most one message per period.

Clock steps are binary fractions (0.125 s) so the sums are exact.
"""

from robot_operator.operator_adapter import RateCap


class FakeClock:

    def __init__(self) -> None:
        self.t = 100.0

    def __call__(self) -> float:
        return self.t


def test_first_message_passes_then_capped():
    clock = FakeClock()
    cap = RateCap(4.0, clock)       # 0.25 s period
    assert cap.allow()
    clock.t += 0.125
    assert not cap.allow()
    clock.t += 0.125
    assert cap.allow()


def test_dropped_messages_do_not_delay_next():
    clock = FakeClock()
    cap = RateCap(2.0, clock)       # 0.5 s period
    assert cap.allow()
    for _ in range(3):
        clock.t += 0.125
        assert not cap.allow()
    clock.t += 0.125                # 0.5 s after the last pass
    assert cap.allow()
