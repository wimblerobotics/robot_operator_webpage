# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Operator app behaviors, ROS side (part of operator_adapter).

Built on behaviors.py. Commands arrive through /operator/command
(operator_control.py) and need control:

  behavior {"id": <behavior id>, "command": "start" | "pause" | "resume",
            "args": {<arg>: <number>, ...}}

  start   calls the configured service (request fields from the config, with
          "$<arg>" replaced) or sends the configured action goal.
  pause, resume  call the configured std_srvs/Trigger services.
STOP (operator_control.py) calls each behavior's `stop` service and cancels
its action goals.

State in: each behavior's optional status topic (std_msgs/String) and the
optional docked topic (std_msgs/Bool). State out: /operator/behaviors
(std_msgs/String JSON, latched): each behavior's state and which commands
are allowed now (the page greys the rest).
"""

from __future__ import annotations

import json
from typing import Any, Awaitable, Callable

from rclpy.action import ActionClient
from rclpy.callback_groups import CallbackGroup
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from robot_operator.behaviors import (
    BehaviorSpec, goal_refusal, refusal, RobotState, summary)
from robot_operator.teleop import ControlLock
from rosidl_runtime_py.set_message import set_message_fields
from rosidl_runtime_py.utilities import get_action, get_service
from std_msgs.msg import Bool, String
from std_srvs.srv import Trigger

Result = tuple[bool, str]


class OperatorBehaviors:
    """Behavior commands and the /operator/behaviors summary."""

    def __init__(self, node: Node, lock: ControlLock, specs: tuple[BehaviorSpec, ...],
                 docked_topic: str, group: CallbackGroup) -> None:
        self._node = node
        self._log = node.get_logger()
        self._lock = lock
        self.specs = specs
        self.state = RobotState()
        self._start: dict[str, Any] = {}
        self._types: dict[str, Any] = {}
        self._triggers: dict[tuple[str, str], Any] = {}
        for s in specs:
            try:
                if s.kind == 'service':
                    self._types[s.id] = get_service(s.type)
                    self._start[s.id] = node.create_client(
                        self._types[s.id], s.endpoint, callback_group=group)
                else:
                    self._types[s.id] = get_action(s.type)
                    self._start[s.id] = ActionClient(
                        node, self._types[s.id], s.endpoint, callback_group=group)
            except (AttributeError, ModuleNotFoundError, ValueError) as e:
                self._log.error(f'behavior {s.id}: cannot load {s.type}: {e}')
            for which in ('pause', 'resume', 'stop'):
                name = getattr(s, which)
                if name:
                    self._triggers[(s.id, which)] = node.create_client(
                        Trigger, name, callback_group=group)
            if s.status_topic:
                node.create_subscription(
                    String, s.status_topic, lambda m, i=s.id: self._on_status(i, m), 10)

        latched = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                             durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self._pub = node.create_publisher(String, '/operator/behaviors', latched)
        self._last = ''
        if docked_topic:
            node.create_subscription(Bool, docked_topic, self._on_docked, 10)
        self._publish()

    def handlers(self) -> dict[str, Callable[[str, dict], Awaitable[Result]]]:
        """Commands for /operator/command."""
        return {'behavior': self._command}

    def goal_refusal(self) -> str | None:
        """Why a hand-placed Nav2 goal is refused now, or None."""
        return goal_refusal(self.specs, self.state)

    def stop_all(self) -> list[str]:
        """STOP: call every behavior's stop service; return what was stopped."""
        stopped = []
        for s in self.specs:
            client = self._triggers.get((s.id, 'stop'))
            if client is not None and client.service_is_ready():
                client.call_async(Trigger.Request())
                stopped.append(s.id)
        return stopped

    def action_names(self) -> list[str]:
        """Action behaviors' names, for STOP to cancel."""
        return [s.endpoint for s in self.specs if s.kind == 'action']

    # -- state ----------------------------------------------------------------

    def _on_status(self, behavior_id: str, msg: String) -> None:
        self.state.of(behavior_id).status = msg.data
        self._publish()

    def _on_docked(self, msg: Bool) -> None:
        self.state.docked = bool(msg.data)
        self._publish()

    def _publish(self) -> None:
        text = json.dumps(summary(self.specs, self.state), sort_keys=True)
        if text != self._last:
            self._last = text
            self._pub.publish(String(data=text))

    # -- commands -------------------------------------------------------------

    async def _command(self, client_id: str, args: dict) -> Result:
        spec = next((s for s in self.specs if s.id == args.get('id')), None)
        if spec is None:
            return False, f'unknown behavior {args.get("id")!r}'
        command = str(args.get('command', 'start'))
        if not self._lock.is_owner(client_id):
            return False, 'take control first'
        why = refusal(command, spec, self.specs, self.state)
        if why:
            return False, why
        if command in ('pause', 'resume'):
            client = self._triggers[(spec.id, command)]
            if not client.service_is_ready():
                return False, f'{client.srv_name} is not available'
            result = await client.call_async(Trigger.Request())
            self._log.warning(f'operator app: {spec.name} {command} by {self._owner()}: '
                              f'{result.message}')
            return result.success, result.message or f'{spec.name}: {command}'
        try:
            fields = spec.fill(args.get('args') or {})
        except ValueError as e:
            return False, str(e)
        if spec.id not in self._start:
            return False, f'{spec.name}: {spec.type} is not available on this machine'
        if spec.kind == 'service':
            return await self._call_service(spec, fields)
        return await self._send_goal(spec, fields)

    async def _call_service(self, spec: BehaviorSpec, fields: dict) -> Result:
        client = self._start[spec.id]
        if not client.service_is_ready():
            return False, f'{spec.endpoint} is not available'
        request = self._types[spec.id].Request()
        set_message_fields(request, fields)
        result = await client.call_async(request)
        message = getattr(result, 'message', '') or f'{spec.name} started'
        ok = bool(getattr(result, 'success', True))
        self._log.warning(f'operator app: {spec.name} by {self._owner()}: {message}')
        return ok, message

    async def _send_goal(self, spec: BehaviorSpec, fields: dict) -> Result:
        client = self._start[spec.id]
        if not client.server_is_ready():
            return False, f'{spec.endpoint} is not available'
        goal = self._types[spec.id].Goal()
        set_message_fields(goal, fields)
        handle = await client.send_goal_async(goal)
        if handle is None or not handle.accepted:
            return False, f'{spec.name} was rejected'
        self.state.of(spec.id).goal_active = True
        self._publish()
        self._log.warning(f'operator app: {spec.name} by {self._owner()}')

        def ended(f, s=spec) -> None:
            self.state.of(s.id).goal_active = False
            self._publish()
            status = f.result().status if f.result() else '?'
            self._log.info(f'operator app: {s.name} ended, status {status}')
        handle.get_result_async().add_done_callback(ended)
        return True, f'{spec.name} started'

    def _owner(self) -> str:
        return self._lock.owner.name if self._lock.owner else '?'
