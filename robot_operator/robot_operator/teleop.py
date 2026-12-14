# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Control lock and teleop dead-man for the operator app.

One controlling client at a time, a heartbeat timeout that stops the robot
when the page goes quiet, and control that is never restored on its own.
Pure Python, no ROS: operator_adapter feeds it messages and the
clock and publishes what it returns.
"""

from __future__ import annotations

from dataclasses import dataclass
import math

ZERO = (0.0, 0.0)


@dataclass(frozen=True)
class Owner:
    """The controlling client."""

    client_id: str
    name: str
    since: float


class ControlLock:
    """At most one controlling client; taking control is explicit."""

    def __init__(self) -> None:
        self.owner: Owner | None = None

    def take(self, client_id: str, name: str, now: float) -> Owner | None:
        """Give control to `client_id`; return the previous owner, if another."""
        previous = self.owner
        self.owner = Owner(client_id, name, now)
        return previous if previous and previous.client_id != client_id else None

    def release(self, client_id: str) -> bool:
        """Release control if `client_id` holds it."""
        if self.is_owner(client_id):
            self.owner = None
            return True
        return False

    def is_owner(self, client_id: str) -> bool:
        """Return True if `client_id` holds control."""
        return bool(client_id) and self.owner is not None and self.owner.client_id == client_id


class TeleopGate:
    """Turns the controlling client's stick messages into velocity commands.

    Every method returns the (linear, angular) command to publish now, or
    None to publish nothing. A zero is returned exactly once when driving
    ends: on release, on a heartbeat gap longer than `heartbeat_timeout_s`,
    or when control is lost; the mux timeout is the second layer.
    """

    def __init__(self, lock: ControlLock, max_linear: float, max_angular: float,
                 heartbeat_timeout_s: float = 0.25, owner_timeout_s: float = 10.0) -> None:
        self.lock = lock
        self.max_linear = max_linear
        self.max_angular = max_angular
        self.heartbeat_timeout_s = heartbeat_timeout_s
        self.owner_timeout_s = owner_timeout_s
        self.driving = False
        self._last_heard: float | None = None

    def on_teleop(self, client_id: str, linear: float, angular: float, held: bool,
                  now: float) -> tuple[float, float] | None:
        """Handle one OperatorTeleop message."""
        if not self.lock.is_owner(client_id):
            return None  # viewers cannot drive
        self._last_heard = now
        if held:
            self.driving = True
            return (self._clamp(linear, self.max_linear), self._clamp(angular, self.max_angular))
        return self._stop()

    def tick(self, now: float) -> tuple[float, float] | None:
        """Call periodically: enforce the heartbeat and owner timeouts."""
        heard = self._last_heard
        if self.lock.owner is not None:
            since = heard if heard is not None else self.lock.owner.since
            if now - since > self.owner_timeout_s:
                # The controlling app is gone; others may take control.
                self.lock.owner = None
        if self.driving and (heard is None or now - heard > self.heartbeat_timeout_s):
            return self._stop()
        return None

    def stop(self) -> tuple[float, float] | None:
        """STOP pressed: zero if driving; control and its timer are kept."""
        return self._stop()

    def control_changed(self) -> tuple[float, float] | None:
        """Call after take/release: whoever was driving stops."""
        self._last_heard = None
        return self._stop()

    def _stop(self) -> tuple[float, float] | None:
        if self.driving:
            self.driving = False
            return ZERO
        return None

    @staticmethod
    def _clamp(value: float, cap: float) -> float:
        if not math.isfinite(value):
            return 0.0
        return max(-cap, min(cap, value))
