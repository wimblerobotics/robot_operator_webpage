# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Configured behaviors and which commands are allowed now (no ROS).

A behavior is anything the robot can be asked to do with one button: start
a patrol, dock, undock, go home. Each starts with a service call or an
action goal named in the config; pause, resume and stop are optional
std_srvs/Trigger services. The adapter publishes summary() on
/operator/behaviors so the page greys out what is not allowed, and checks
refusal() again when a command arrives.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import math
import re
from typing import Any

COMMANDS = ('start', 'pause', 'resume')
ALLOWED_WHEN = ('', 'docked', 'undocked')
_ID = re.compile(r'^[a-z0-9_]+$')
_TYPE = re.compile(r'^[A-Za-z0-9_]+/(srv|action)/[A-Za-z0-9_]+$')
_TOPIC = re.compile(r'^(/[A-Za-z_][A-Za-z0-9_]*)+$')


class BehaviorConfigError(ValueError):
    """The config's behaviors section is malformed."""


@dataclass(frozen=True)
class ArgSpec:
    """A number the page asks for before starting (e.g. a loop count)."""

    name: str
    minimum: float
    maximum: float
    default: float
    integer: bool = True

    def public(self) -> dict[str, Any]:
        """Return what the page needs to draw the input."""
        return {'name': self.name, 'min': self.minimum, 'max': self.maximum,
                'default': self.default, 'type': 'int' if self.integer else 'float'}

    def value(self, raw: Any) -> int | float:
        """Validate one value from the page; raise ValueError if unusable."""
        if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
            raise ValueError(f'{self.name} must be a number')
        if self.integer and raw != int(raw):
            raise ValueError(f'{self.name} must be a whole number')
        if not self.minimum <= raw <= self.maximum:
            raise ValueError(f'{self.name} must be from {self.minimum:g} to {self.maximum:g}')
        return int(raw) if self.integer else float(raw)


@dataclass(frozen=True)
class BehaviorSpec:
    """One behavior from the config."""

    id: str                         # noqa: A003 (matches the YAML key)
    name: str
    kind: str                       # 'service' or 'action'
    endpoint: str                   # service or action name
    type: str                       # noqa: A003 (pkg/srv/Type or pkg/action/Type)
    template: dict[str, Any] = field(default_factory=dict)   # request or goal fields
    args: tuple[ArgSpec, ...] = ()
    pause: str = ''
    resume: str = ''
    stop: str = ''
    status_topic: str = ''
    idle_values: tuple[str, ...] = ('idle', '')
    paused_values: tuple[str, ...] = ('paused',)
    allowed_when: str = ''
    confirm: bool = False
    blocks_goals: bool = False

    @property
    def can_pause(self) -> bool:
        """True when both pause and resume are configured."""
        return bool(self.pause and self.resume)

    def public(self) -> dict[str, Any]:
        """Return what the page may know: never the robot's endpoints."""
        return {'id': self.id, 'name': self.name, 'args': [a.public() for a in self.args],
                'can_pause': self.can_pause, 'confirm': self.confirm,
                'allowed_when': self.allowed_when or None}

    def fill(self, args: dict[str, Any]) -> dict[str, Any]:
        """Return the request/goal fields with each "$<arg>" replaced.

        Raises:
            ValueError: an argument is missing or out of range.
        """
        values = {}
        for a in self.args:
            values[a.name] = a.value(args.get(a.name, a.default))
        return _substitute(self.template, values)


def _substitute(value: Any, values: dict[str, Any]) -> Any:
    if isinstance(value, dict):
        return {k: _substitute(v, values) for k, v in value.items()}
    if isinstance(value, list):
        return [_substitute(v, values) for v in value]
    if isinstance(value, str) and value.startswith('$') and value[1:] in values:
        return values[value[1:]]
    return value


def _topic(value: Any, where: str) -> str:
    if not value:
        return ''
    if not isinstance(value, str) or not _TOPIC.match(value):
        raise BehaviorConfigError(f'{where}: not an absolute ROS name: {value!r}')
    return value


def parse_behaviors(doc: list[dict[str, Any]] | None) -> tuple[BehaviorSpec, ...]:
    """Validate the config's `behaviors` list (empty when absent)."""
    specs: list[BehaviorSpec] = []
    for e in doc or []:
        bid = str(e.get('id') or '') if isinstance(e, dict) else ''
        where = f'behavior {bid!r}'
        if not _ID.match(bid) or any(s.id == bid for s in specs):
            raise BehaviorConfigError(f'{where}: id must be unique lower-case letters, digits, _')
        start = e.get('start')
        if not isinstance(start, dict):
            raise BehaviorConfigError(f'{where}: start must be a mapping')
        kind = 'service' if 'service' in start else 'action' if 'action' in start else ''
        if not kind:
            raise BehaviorConfigError(f'{where}: start needs service or action')
        type_name = str(start.get('type') or '')
        if not _TYPE.match(type_name) or f'/{"srv" if kind == "service" else "action"}/' \
                not in type_name:
            raise BehaviorConfigError(f'{where}: start type must be pkg/'
                                      f'{"srv" if kind == "service" else "action"}/Name')
        template = start.get('request' if kind == 'service' else 'goal') or {}
        if not isinstance(template, dict):
            raise BehaviorConfigError(f'{where}: request/goal must be a mapping')
        args = []
        for a in e.get('args') or []:
            try:
                integer = a.get('type', 'int') == 'int'
                minimum, maximum = float(a['min']), float(a['max'])
                default = float(a.get('default', minimum))
                if not minimum <= default <= maximum:
                    raise ValueError('default outside min..max')
                if integer:
                    minimum, maximum, default = int(minimum), int(maximum), int(default)
                args.append(ArgSpec(str(a['name']), minimum, maximum, default, integer))
            except (KeyError, TypeError, ValueError, AttributeError) as err:
                raise BehaviorConfigError(f'{where}: bad arg {a!r}: {err}') from err
        status = e.get('status') or {}
        allowed_when = str(e.get('allowed_when') or '')
        if allowed_when not in ALLOWED_WHEN:
            raise BehaviorConfigError(f'{where}: allowed_when must be docked or undocked')
        specs.append(BehaviorSpec(
            id=bid, name=str(e.get('name') or bid), kind=kind,
            endpoint=_topic(start[kind], where), type=type_name, template=template,
            args=tuple(args), pause=_topic(e.get('pause'), where),
            resume=_topic(e.get('resume'), where), stop=_topic(e.get('stop'), where),
            status_topic=_topic(status.get('topic'), where),
            idle_values=tuple(str(v) for v in status.get('idle_values', ('idle', ''))),
            paused_values=tuple(str(v) for v in status.get('paused_values', ('paused',))),
            allowed_when=allowed_when, confirm=bool(e.get('confirm', False)),
            blocks_goals=bool(e.get('blocks_goals', False))))
    return tuple(specs)


@dataclass
class BehaviorState:
    """What the adapter last heard about one behavior."""

    status: str | None = None       # status topic text; None = not heard yet
    goal_active: bool = False       # an action behavior's goal is running


@dataclass
class RobotState:
    """Every behavior's state and the dock state (None = not heard yet)."""

    behaviors: dict[str, BehaviorState] = field(default_factory=dict)
    docked: bool | None = None

    def of(self, behavior_id: str) -> BehaviorState:
        """Return (creating if needed) one behavior's state."""
        return self.behaviors.setdefault(behavior_id, BehaviorState())


def running(spec: BehaviorSpec, state: RobotState) -> bool:
    """True while the behavior runs (paused counts as running)."""
    st = state.of(spec.id)
    if spec.status_topic:
        return st.status is not None and st.status not in spec.idle_values
    return st.goal_active


def paused(spec: BehaviorSpec, state: RobotState) -> bool:
    """True while the status topic says the behavior is paused."""
    st = state.of(spec.id)
    return bool(spec.status_topic) and st.status in spec.paused_values


def refusal(command: str, spec: BehaviorSpec, specs: tuple[BehaviorSpec, ...],
            state: RobotState) -> str | None:
    """Return why `command` ('start', 'pause', 'resume') is not allowed now, or None."""
    if command == 'start':
        if spec.status_topic and state.of(spec.id).status is None:
            return f'no status from {spec.name} yet (is it running on the robot?)'
        if running(spec, state):
            return f'{spec.name} is already running'
        busy = next((s for s in specs if s.id != spec.id and s.blocks_goals
                     and running(s, state)), None)
        if busy is not None:
            return f'{busy.name} is running; STOP it first'
        if spec.allowed_when:
            if state.docked is None:
                return 'dock state unknown'
            if spec.allowed_when == 'docked' and not state.docked:
                return 'not docked'
            if spec.allowed_when == 'undocked' and state.docked:
                return 'already docked'
        return None
    if command == 'pause':
        if not spec.can_pause:
            return f'{spec.name} cannot pause'
        if not running(spec, state):
            return f'{spec.name} is not running'
        return f'{spec.name} is already paused' if paused(spec, state) else None
    if command == 'resume':
        if not spec.can_pause:
            return f'{spec.name} cannot pause'
        return None if paused(spec, state) else f'{spec.name} is not paused'
    return f'unknown command {command!r}'


def goal_refusal(specs: tuple[BehaviorSpec, ...], state: RobotState) -> str | None:
    """Return why a hand-placed goal is refused now (a behavior is driving), or None."""
    busy = next((s for s in specs if s.blocks_goals and running(s, state)), None)
    return f'{busy.name} is running; STOP it first' if busy else None


def summary(specs: tuple[BehaviorSpec, ...], state: RobotState) -> dict[str, Any]:
    """The JSON the page shows: each behavior's state and which buttons are live."""
    out = {}
    for s in specs:
        st = state.of(s.id)
        if s.status_topic:
            text = 'no status yet' if st.status is None else st.status
        else:
            text = 'running' if st.goal_active else None
        out[s.id] = {
            'state': text, 'running': running(s, state), 'paused': paused(s, state),
            'allowed': {c: refusal(c, s, specs, state) is None for c in COMMANDS},
        }
    return {'behaviors': out, 'docked': state.docked}
