# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Gripper jog sticks for the operator app.

Sticks, each driving up to two joints, with hold-to-move, speed in
proportion to the stick offset, and stop on release. Pure Python, no ROS:
operator_gripper.py feeds it the joints' measured state, the app's stick
messages and the clock, and carries out the commands it returns.

Two joint kinds:
  trajectory  a JointTrajectoryController joint. Every move is a short
              position goal that leads the measured position by at most
              ``max_speed * lead_s``, so if the commands stop (app gone,
              Wi-Fi lost, adapter dead) the joint stops within that lead.
  gripper     a ParallelGripperCommand (claw) joint: a held stick sends one
              goal to the end of travel in its direction; release cancels it.
Limits come from the config and are applied here; the drivers should apply
their own as well.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

from robot_operator.teleop import ControlLock

KINDS = ('trajectory', 'gripper')
# ROS interface names each kind needs (operator_gripper.py).
REQUIRED_ROS = {
    'trajectory': ('joint_states', 'joint', 'topic', 'action'),
    'gripper': ('joint_states', 'joint', 'action'),
}
DEADBAND = 0.15        # stick offset below this is no motion
STOP_LEAD_S = 0.25     # a trajectory stop holds at most this much travel ahead


class GripperConfigError(ValueError):
    """The config's gripper section is malformed."""


@dataclass(frozen=True)
class JointSpec:
    """One jogged joint."""

    id: str                 # noqa: A003 (matches the YAML key)
    name: str
    kind: str               # one of KINDS
    units: str
    minimum: float
    maximum: float
    max_speed: float        # units/s at full stick
    lead_s: float           # target leads the measured position by <= max_speed * lead_s
    plus: str               # label of the positive direction, e.g. 'up'
    minus: str
    ros: dict[str, Any]     # interface names, used by operator_gripper.py
    # Effort readout: units, the level the app colours as an unexpected
    # load, and the full scale when the driver gives none.
    effort_units: str = ''
    effort_warn: float | None = None
    effort_limit: float | None = None

    def public(self) -> dict[str, Any]:
        """Return what the app needs to label and scale the joint."""
        return {'id': self.id, 'name': self.name, 'units': self.units,
                'min': self.minimum, 'max': self.maximum,
                'plus': self.plus, 'minus': self.minus,
                'homeable': bool(self.ros.get('home')),
                'effort_units': self.effort_units, 'effort_warn': self.effort_warn}


@dataclass(frozen=True)
class Axis:
    """One stick axis: the joint it drives and the sign."""

    joint: str
    sign: float


@dataclass(frozen=True)
class StickSpec:
    """One stick: up to two joints, on x (right +) and y (up +)."""

    id: str                 # noqa: A003 (matches the YAML key)
    name: str
    x: Axis | None
    y: Axis | None

    def public(self) -> dict[str, Any]:
        """Return the stick layout for the app."""
        def axis(a: Axis | None) -> dict[str, Any] | None:
            return {'joint': a.joint, 'sign': a.sign} if a else None
        return {'id': self.id, 'name': self.name, 'x': axis(self.x), 'y': axis(self.y)}


@dataclass(frozen=True)
class ResetSpec:
    """Bring a faulted ros2_control stack back: reactivate a component and controllers."""

    id: str                 # noqa: A003 (matches the YAML key)
    name: str
    joints: tuple[str, ...]
    controller_manager: str
    component: str
    controllers: tuple[str, ...]

    def public(self) -> dict[str, Any]:
        """Return what the app shows."""
        return {'id': self.id, 'name': self.name, 'joints': list(self.joints)}


@dataclass(frozen=True)
class GripperConfig:
    """The config's gripper section, validated."""

    joints: dict[str, JointSpec]
    sticks: tuple[StickSpec, ...]
    heartbeat_timeout_s: float = 0.25
    tick_period_s: float = 0.1
    stale_after_s: float = 1.0
    resets: tuple[ResetSpec, ...] = ()
    camera_device: str = ''         # images device shown large while the sticks are open

    def public(self) -> dict[str, Any]:
        """Return the part of the gripper section the app sees."""
        return {'joints': [j.public() for j in self.joints.values()],
                'sticks': [s.public() for s in self.sticks],
                'resets': [r.public() for r in self.resets],
                'camera_device': self.camera_device or None}


def _number(entry: dict[str, Any], key: str, where: str, default: float | None = None) -> float:
    value = entry.get(key, default)
    if value is None:
        raise GripperConfigError(f'{where}: {key} is required')
    try:
        value = float(value)
    except (TypeError, ValueError) as e:
        raise GripperConfigError(f'{where}: {key} must be a number') from e
    if not math.isfinite(value):
        raise GripperConfigError(f'{where}: {key} must be finite')
    return value


def _optional(entry: dict[str, Any], key: str, where: str) -> float | None:
    return None if entry.get(key) is None else _number(entry, key, where)


def parse_gripper(doc: dict[str, Any] | None) -> GripperConfig | None:
    """Validate the config's `gripper` section (None if absent)."""
    if not doc:
        return None
    joints: dict[str, JointSpec] = {}
    for e in doc.get('joints') or []:
        jid = str(e.get('id') or '')
        where = f'gripper joint {jid!r}'
        if not jid or jid in joints:
            raise GripperConfigError(f'{where}: missing or duplicate id')
        kind = e.get('kind')
        if kind not in KINDS:
            raise GripperConfigError(f'{where}: kind must be one of {KINDS}')
        minimum = _number(e, 'min', where)
        maximum = _number(e, 'max', where)
        max_speed = _number(e, 'max_speed', where)
        lead_s = _number(e, 'lead_s', where, 0.5)
        if minimum >= maximum or max_speed <= 0 or lead_s <= 0:
            raise GripperConfigError(f'{where}: need min < max, max_speed > 0, lead_s > 0')
        ros = dict(e.get('ros') or {})
        missing = [k for k in REQUIRED_ROS[kind] if not ros.get(k)]
        if missing:
            raise GripperConfigError(f'{where}: ros needs {missing}')
        joints[jid] = JointSpec(
            id=jid, name=str(e.get('name') or jid), kind=kind, units=str(e.get('units') or ''),
            minimum=minimum, maximum=maximum, max_speed=max_speed, lead_s=lead_s,
            plus=str(e.get('plus') or '+'), minus=str(e.get('minus') or '-'),
            ros=ros, effort_units=str(e.get('effort_units') or ''),
            effort_warn=_optional(e, 'effort_warn', where),
            effort_limit=_optional(e, 'effort_limit', where))
    sticks = []
    used: set[str] = set()
    for e in doc.get('sticks') or []:
        sid = str(e.get('id') or '')
        where = f'gripper stick {sid!r}'
        if not sid or any(s.id == sid for s in sticks):
            raise GripperConfigError(f'{where}: missing or duplicate id')
        axes = []
        for name in ('x', 'y'):
            a = e.get(name)
            if a is None:
                axes.append(None)
                continue
            joint = a.get('joint') if isinstance(a, dict) else None
            if joint not in joints:
                raise GripperConfigError(f'{where}: {name} names unknown joint {joint!r}')
            if joint in used:
                raise GripperConfigError(f'{where}: joint {joint!r} is on two stick axes')
            used.add(joint)
            sign = _number(a, 'sign', where, 1.0)
            if sign not in (1.0, -1.0):
                raise GripperConfigError(f'{where}: {name} sign must be 1 or -1')
            axes.append(Axis(joint, sign))
        if axes == [None, None]:
            raise GripperConfigError(f'{where}: needs an x or y joint')
        sticks.append(StickSpec(sid, str(e.get('name') or sid), axes[0], axes[1]))
    resets = []
    for e in doc.get('resets') or []:
        rid = str(e.get('id') or '')
        where = f'gripper reset {rid!r}'
        if not rid or any(r.id == rid for r in resets):
            raise GripperConfigError(f'{where}: missing or duplicate id')
        unknown = [j for j in e.get('joints') or [] if j not in joints]
        if unknown:
            raise GripperConfigError(f'{where}: unknown joints {unknown}')
        if not e.get('controller_manager') or not e.get('component') or not e.get('controllers'):
            raise GripperConfigError(f'{where}: needs controller_manager, component, controllers')
        resets.append(ResetSpec(
            id=rid, name=str(e.get('name') or rid), joints=tuple(e.get('joints') or ()),
            controller_manager=str(e['controller_manager']), component=str(e['component']),
            controllers=tuple(str(c) for c in e['controllers'])))
    return GripperConfig(
        joints=joints, sticks=tuple(sticks), resets=tuple(resets),
        camera_device=str(doc.get('camera_device') or ''),
        heartbeat_timeout_s=_number(doc, 'heartbeat_timeout_s', 'gripper', 0.25),
        tick_period_s=_number(doc, 'tick_period_s', 'gripper', 0.1),
        stale_after_s=_number(doc, 'stale_after_s', 'gripper', 1.0))


@dataclass
class Measured:
    """A joint's latest measured state, from its driver."""

    position: float | None
    ready: bool
    reason: str
    stamp: float
    effort: float | None = None         # load fraction or motor current
    effort_limit: float | None = None   # where the driver stops it


# ('move', joint id, target, duration_s); ('stop', joint id, hold position or
# None): a trajectory stop holds a little ahead of the joint in its direction
# of travel, so it decelerates onto the hold instead of overshooting it (a
# hold behind a moving servo can trip a servo's runaway guard).
Command = tuple


class GripperJog:
    """Turns the controlling client's gripper sticks into joint commands.

    on_jog() records a stick and returns the stops a release causes; tick()
    returns the moves (and timeout stops) for this period; stop_all() stops
    every moving joint (STOP, E-Stop, control changes hands).
    """

    def __init__(self, config: GripperConfig, lock: ControlLock) -> None:
        self.config = config
        self.lock = lock
        self._sticks: dict[str, tuple[float, float, float]] = {}  # id -> x, y, heard
        self._targets: dict[str, float] = {}  # joints commanded since their last stop
        self._measured: dict[str, Measured] = {}
        self._blocked: dict[str, str] = {}    # joint -> why the last request was refused

    # -- inputs ---------------------------------------------------------------

    def update_joint(self, joint: str, position: float | None, ready: bool, reason: str,
                     now: float, effort: float | None = None,
                     effort_limit: float | None = None) -> None:
        """Record a joint's measured state (position None if unknown)."""
        if position is not None and not math.isfinite(position):
            position = None
        if effort is not None and not math.isfinite(effort):
            effort = None
        self._measured[joint] = Measured(position, ready, reason, now, effort, effort_limit)
        if ready and position is not None:
            # Why the last jog was refused no longer holds (e.g. the data
            # is back after a driver restart); keep showing it would mislead.
            self._blocked.pop(joint, None)

    def on_jog(self, client_id: str, stick: str, x: float, y: float, held: bool,
               now: float) -> list[Command]:
        """Handle one OperatorJog message; return stops for a release."""
        if not self.lock.is_owner(client_id):
            return []  # viewers cannot move the gripper
        spec = self._stick(stick)
        if spec is None:
            return []
        if held:
            x = x if math.isfinite(x) else 0.0
            y = y if math.isfinite(y) else 0.0
            self._sticks[stick] = (max(-1.0, min(1.0, x)), max(-1.0, min(1.0, y)), now)
            return []
        self._sticks.pop(stick, None)
        return self._stop_joints(self._stick_joints(spec))

    def tick(self, now: float) -> list[Command]:
        """Call every tick_period_s: moves for held sticks, stops for lapsed ones."""
        commands: list[Command] = []
        for stick_id, (x, y, heard) in list(self._sticks.items()):
            spec = self._stick(stick_id)
            if now - heard > self.config.heartbeat_timeout_s or self.lock.owner is None:
                del self._sticks[stick_id]
                commands += self._stop_joints(self._stick_joints(spec))
                continue
            for axis, offset in ((spec.x, x), (spec.y, y)):
                if axis is not None:
                    commands += self._jog_joint(axis.joint, axis.sign * offset, now)
        return commands

    def forget(self, joint: str) -> None:
        """Drop a joint's target (after a driver reset)."""
        self._targets.pop(joint, None)

    def stop_all(self) -> list[Command]:
        """Stop every joint commanded since its last stop; forget the sticks."""
        self._sticks.clear()
        return self._stop_joints(list(self._targets))

    # -- status ---------------------------------------------------------------

    def status(self, now: float) -> dict[str, Any]:
        """Return each joint's position, readiness and motion for the app."""
        joints = {}
        for jid in self.config.joints:
            m = self._measured.get(jid)
            stale = m is None or now - m.stamp > self.config.stale_after_s
            if m is None:
                reason = 'no data'
            elif stale:
                reason = 'no recent data'
            else:
                reason = '' if m.ready else (m.reason or 'not ready')
            spec = self.config.joints[jid]
            joints[jid] = {
                'position': None if stale or m.position is None else m.position,
                'ready': not reason,
                'reason': reason or self._blocked.get(jid, ''),
                'moving': jid in self._targets,
                'effort': None if stale else m.effort,
                'effort_limit': (m.effort_limit if m is not None and m.effort_limit
                                 else spec.effort_limit),
            }
        return {'joints': joints}

    # -- internals ------------------------------------------------------------

    def _stick(self, stick_id: str) -> StickSpec | None:
        return next((s for s in self.config.sticks if s.id == stick_id), None)

    @staticmethod
    def _stick_joints(spec: StickSpec) -> list[str]:
        return [a.joint for a in (spec.x, spec.y) if a is not None]

    def _stop_joints(self, joints: list[str]) -> list[Command]:
        commands = []
        for joint in joints:
            target = self._targets.pop(joint, None)
            if target is None:
                continue
            m = self._measured.get(joint)
            hold = m.position if m else None
            spec = self.config.joints[joint]
            if hold is not None and spec.kind == 'trajectory':
                ahead = spec.max_speed * STOP_LEAD_S
                hold += max(-ahead, min(ahead, target - hold))
            commands.append(('stop', joint, hold))
        return commands

    def _jog_joint(self, joint: str, demand: float, now: float) -> list[Command]:
        spec = self.config.joints[joint]
        if abs(demand) < DEADBAND:
            self._blocked.pop(joint, None)
            return self._stop_joints([joint])
        m = self._measured.get(joint)
        if m is None:
            why = 'no data'
        elif now - m.stamp > self.config.stale_after_s:
            why = 'no recent data'
        elif not m.ready:
            why = m.reason or 'not ready'
        elif m.position is None:
            why = 'position unknown'
        else:
            why = ''
        if why:
            self._blocked[joint] = why
            return self._stop_joints([joint])
        self._blocked.pop(joint, None)
        position = m.position
        if spec.kind == 'gripper':
            # One goal to the end of travel in the stick's direction. Not
            # from target - position: a fast claw can outrun a jog target,
            # flip the "direction" and meet a close goal while still opening.
            target = spec.maximum if demand > 0 else spec.minimum
            self._targets[joint] = target
            return [('move', joint, target, 0.0)]
        period = self.config.tick_period_s
        lead = spec.max_speed * spec.lead_s
        base = self._targets.get(joint, position)
        target = base + demand * spec.max_speed * period
        target = max(position - lead, min(position + lead, target))
        target = self._clamp(target, spec)
        self._targets[joint] = target
        # A segment a little longer than the tick keeps the motion smooth
        # when a message arrives late.
        return [('move', joint, target, 2.0 * period)]

    @staticmethod
    def _clamp(value: float, spec: JointSpec) -> float:
        return max(spec.minimum, min(spec.maximum, value))
