# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Operator app gripper sticks, ROS side (part of operator_adapter).

Built on gripper.py. Joints and their interfaces come from the config's
``gripper`` section; without one this module is not loaded.

Interfaces:
  /operator/gripper_jog (robot_operator_interfaces/OperatorJog, from the app):
      one message per stick at 20 Hz; only the controlling client's are used.
  /operator/gripper (std_msgs/String JSON, 5 Hz): each joint's position,
      readiness and motion, for the app.
In: sensor_msgs/JointState on each joint's ``joint_states`` topic.
Out, per joint kind:
  trajectory: trajectory_msgs/JointTrajectory one-point segments on the
      controller's joint_trajectory topic; a stop holds at the measured
      position; STOP also cancels the controller's action goals.
  gripper: control_msgs/ParallelGripperCommand goals; release and STOP
      cancel them (the controller then holds where the claw is).
Homing (``gripper_home`` command) calls the joint's optional ``home``
service (std_srvs/Trigger). ``gripper_reset`` reactivates a faulted
ros2_control hardware component and its controllers.
"""

from __future__ import annotations

import json
import time
from typing import Any, Callable

from action_msgs.srv import CancelGoal
from control_msgs.action import ParallelGripperCommand
from controller_manager_msgs.srv import SetHardwareComponentState, SwitchController
from lifecycle_msgs.msg import State
from rclpy.action import ActionClient
from rclpy.duration import Duration
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from robot_operator.gripper import GripperConfig, GripperJog, JointSpec
from robot_operator.teleop import ControlLock
from robot_operator_interfaces.msg import OperatorJog
from sensor_msgs.msg import JointState
from std_msgs.msg import String
from std_srvs.srv import Trigger
from trajectory_msgs.msg import JointTrajectory, JointTrajectoryPoint

STATUS_PERIOD_S = 0.2
HOLD_S = 0.2   # a stop's hold segment: short, to brake hard


class _Trajectory:
    """Short one-point segments on a JointTrajectoryController's topic."""

    def __init__(self, node: Node, spec: JointSpec) -> None:
        self._joint = spec.ros['joint']
        self._pub = node.create_publisher(JointTrajectory, spec.ros['topic'], 10)
        self._cancel = node.create_client(CancelGoal, spec.ros['action'] + '/_action/cancel_goal')

    def move(self, target: float, duration_s: float) -> None:
        point = JointTrajectoryPoint(positions=[target])
        point.time_from_start = Duration(seconds=duration_s).to_msg()
        self._pub.publish(JointTrajectory(joint_names=[self._joint], points=[point]))

    def stop(self, measured: float | None = None) -> None:
        # Hold where the joint is: the last goal may lead it by lead_s.
        if measured is not None:
            self.move(measured, HOLD_S)

    def stop_now(self) -> None:
        if self._cancel.service_is_ready():
            self._cancel.call_async(CancelGoal.Request())  # empty request: every goal


class _Claw:
    """A held stick sends one goal to the end of travel; release cancels it.

    Small goals just ahead of the claw barely moved it: at the low grip
    effort the servo's position loop does not overcome friction for a small
    error. Fully closed is the configured minimum; the effort cap still
    applies.
    """

    def __init__(self, node: Node, spec: JointSpec) -> None:
        self._joint = spec.ros['joint']
        self._effort = float(spec.ros.get('effort', 0.15))
        self._min, self._max = spec.minimum, spec.maximum
        self._client = ActionClient(node, ParallelGripperCommand, spec.ros['action'])
        self._cancel = node.create_client(CancelGoal, spec.ros['action'] + '/_action/cancel_goal')
        self._direction = 0.0

    def move(self, target: float, _position: float) -> None:
        # The jog's target is the end of travel in the stick's direction.
        direction = 1.0 if target >= (self._min + self._max) / 2 else -1.0
        if direction == self._direction or not self._client.server_is_ready():
            return
        self._direction = direction
        goal = ParallelGripperCommand.Goal()
        end = self._max if direction > 0 else self._min
        goal.command = JointState(name=[self._joint], position=[end], effort=[self._effort])
        self._client.send_goal_async(goal)

    def stop(self, _measured: float | None = None) -> None:
        # Cancelling makes the controller hold where the claw is.
        self._direction = 0.0
        if self._cancel.service_is_ready():
            self._cancel.call_async(CancelGoal.Request())

    stop_now = stop


class OperatorGripper:
    """Gripper sticks, joint state and homing, attached to a node."""

    def __init__(self, node: Node, lock: ControlLock, config: GripperConfig, group,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._node = node
        self._log = node.get_logger()
        self._clock = clock
        self.jog = GripperJog(config, lock)
        self._specs = config.joints
        self._drivers: dict[str, Any] = {}
        self._homes: dict[str, Any] = {}
        joint_state_topics: dict[str, list[str]] = {}
        for jid, spec in config.joints.items():
            if spec.kind == 'trajectory':
                self._drivers[jid] = _Trajectory(node, spec)
            else:
                self._drivers[jid] = _Claw(node, spec)
            joint_state_topics.setdefault(spec.ros['joint_states'], []).append(jid)
            if spec.ros.get('home'):
                self._homes[jid] = node.create_client(Trigger, spec.ros['home'],
                                                      callback_group=group)
        for topic, jids in joint_state_topics.items():
            node.create_subscription(
                JointState, topic, lambda m, js=jids: self._on_joint_states(js, m),
                qos_profile_sensor_data)
        self._reset_specs = config.resets
        self._reset_clients = {
            r.id: (node.create_client(SetHardwareComponentState,
                                      r.controller_manager + '/set_hardware_component_state',
                                      callback_group=group),
                   node.create_client(SwitchController,
                                      r.controller_manager + '/switch_controller',
                                      callback_group=group))
            for r in config.resets}
        node.create_subscription(OperatorJog, '/operator/gripper_jog', self._on_jog, 10)
        self._status_pub = node.create_publisher(String, '/operator/gripper', 10)
        node.create_timer(config.tick_period_s, self._tick)
        node.create_timer(STATUS_PERIOD_S, self._publish_status)

    # -- joint state ----------------------------------------------------------

    def _on_joint_states(self, joints: list[str], msg: JointState) -> None:
        now = self._clock()
        for jid in joints:
            name = self._specs[jid].ros['joint']
            if name in msg.name:
                i = msg.name.index(name)
                if i < len(msg.position):
                    effort = abs(msg.effort[i]) if i < len(msg.effort) else None
                    self.jog.update_joint(jid, msg.position[i], True, '', now, effort=effort)

    # -- sticks ---------------------------------------------------------------

    def _on_jog(self, msg: OperatorJog) -> None:
        self._run(self.jog.on_jog(msg.client_id, msg.stick, msg.x, msg.y, msg.held,
                                  self._clock()))

    def _tick(self) -> None:
        self._run(self.jog.tick(self._clock()))

    def _run(self, commands: list[tuple]) -> None:
        for command in commands:
            jid = command[1]
            driver = self._drivers[jid]
            spec = self._specs[jid]
            if command[0] == 'stop':
                driver.stop(command[2])
            elif spec.kind == 'trajectory':
                driver.move(command[2], command[3])
            else:
                measured = self.jog.status(self._clock())['joints'][jid]['position']
                if measured is not None:
                    driver.move(command[2], measured)

    def stop_all(self) -> None:
        """STOP, E-Stop and control changes: stop every gripper joint."""
        self._run(self.jog.stop_all())
        for driver in self._drivers.values():
            driver.stop_now()

    def release(self) -> None:
        """Control changed hands: stop what the last owner was jogging."""
        self._run(self.jog.stop_all())

    # -- commands -------------------------------------------------------------

    async def home(self, client_id: str, args: dict) -> tuple[bool, str]:
        """Run the named joint's home service; the joint moves.

        Handles the app's gripper_home command, args {"joint": <joint id>}.
        """
        if not self.jog.lock.is_owner(client_id):
            return False, 'take control to home the gripper'
        joint = str(args.get('joint', ''))
        client = self._homes.get(joint)
        if client is None:
            return False, f'{joint!r} has no home'
        if not client.service_is_ready():
            return False, f'{self._specs[joint].name} home service is not available'
        self._log.warning(f'operator app: {self._specs[joint].name} home by '
                          f'{self.jog.lock.owner.name}')
        result = await client.call_async(Trigger.Request())
        return result.success, f'{self._specs[joint].name}: {result.message}'

    async def reset(self, client_id: str, args: dict) -> tuple[bool, str]:
        """Reactivate a faulted driver stack (the app's gripper_reset, {"reset": id}).

        Activation turns servo torque on holding the present positions, so
        nothing moves.
        """
        if not self.jog.lock.is_owner(client_id):
            return False, 'take control to reset the gripper'
        spec = next((r for r in self._reset_specs if r.id == args.get('reset')), None)
        if spec is None:
            return False, f'unknown reset {args.get("reset")!r}'
        component, switch = self._reset_clients[spec.id]
        if not component.service_is_ready() or not switch.service_is_ready():
            return False, f'{spec.name}: {spec.controller_manager} is not available'
        self._log.warning(f'operator app: {spec.name} by {self.jog.lock.owner.name}')
        ok = False
        # A component left unconfigured by the fault goes through inactive.
        for state in ((State.PRIMARY_STATE_ACTIVE,),
                      (State.PRIMARY_STATE_INACTIVE, State.PRIMARY_STATE_ACTIVE)):
            for target in state:
                result = await component.call_async(SetHardwareComponentState.Request(
                    name=spec.component, target_state=State(id=target)))
                ok = result.ok and result.state.id == target
                if not ok:
                    break
            if ok:
                break
        if not ok:
            return False, f'{spec.name}: {spec.component} did not activate'
        request = SwitchController.Request(
            activate_controllers=list(spec.controllers),
            strictness=SwitchController.Request.BEST_EFFORT)
        request.timeout.sec = 5
        result = await switch.call_async(request)
        for joint in spec.joints:
            self.jog.forget(joint)
        if not result.ok:
            return False, f'{spec.name}: controllers did not start: {result.message}'
        return True, f'{spec.name}: done; holding where they are'

    def _publish_status(self) -> None:
        self._status_pub.publish(String(data=json.dumps(self.jog.status(self._clock()))))
