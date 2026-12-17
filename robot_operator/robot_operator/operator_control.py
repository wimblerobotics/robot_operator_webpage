# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Operator app control: lock, teleop dead-man, STOP, E-Stop, pose and goal.

Part of operator_adapter, on top of teleop.py. Topic and service names come
from the config (catalog.py).

Interfaces (pages reach only these through foxglove_bridge):
  /operator/teleop (robot_operator_interfaces/OperatorTeleop, from the page):
      stick and heartbeat; only the controlling client's are used (viewers
      send idle ones so the bridge's publisher is matched before they drive).
  /operator/command (robot_operator_interfaces/OperatorCommand): take_control,
      release_control, rearm, set_pose and set_goal (args {"x", "y", "yaw"}
      in the map frame), behavior and gripper commands (controlling client
      only); stop, estop, snapshot and ping (any client). The page pings on
      connect so the bridge's service client exists before the first real
      command.
  /operator/control_owner (std_msgs/String JSON, latched): who has control.
  /operator/goal (geometry_msgs/PoseStamped, latched): the page's Nav2 goal
      while it runs; an empty frame_id once it ended.
Out:
  teleop.cmd_vel_topic (geometry_msgs/Twist or TwistStamped): the only
      thing here that drives the base. Feed it into your twist_mux.
  navigation.initial_pose_topic (geometry_msgs/PoseWithCovarianceStamped).
  navigation.navigate_action (nav2_msgs/action/NavigateToPose); refused
      while a behavior with blocks_goals runs.
  safety.estop_service / rearm_service (std_srvs/SetBool).
The page sends E-Stop both to the E-Stop service directly (works without
this node) and here (estop), so neither path's first-use delay holds it up;
re-arm comes only here so the lock applies.
"""

from __future__ import annotations

import inspect
import json
import math
import time
from typing import Callable

from action_msgs.msg import GoalStatus
from action_msgs.srv import CancelGoal
from geometry_msgs.msg import PoseStamped, PoseWithCovarianceStamped, Twist, TwistStamped
from rclpy.action import ActionClient
from rclpy.callback_groups import ReentrantCallbackGroup
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from robot_operator.catalog import Catalog
from robot_operator.messages import message_answer
from robot_operator.navigation import (
    initialpose_covariance, pose_from_args, PoseError, yaw_quaternion)
from robot_operator.operator_behaviors import OperatorBehaviors
from robot_operator.teleop import ControlLock, TeleopGate
from robot_operator_interfaces.msg import OperatorTeleop
from robot_operator_interfaces.srv import OperatorCommand
from std_msgs.msg import String
from std_srvs.srv import SetBool

# Checks the dead-man; with heartbeat_timeout_s 0.25 a lost link is zeroed
# within 0.3 s.
TICK_PERIOD_S = 0.05


class OperatorControl:
    """Control lock, teleop and safety commands, attached to a node."""

    def __init__(self, node: Node, catalog: Catalog,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._node = node
        self._log = node.get_logger()
        self._clock = clock  # wall time: timeouts mean the same in simulation
        self._map_frame = catalog.robot['map_frame']
        caps = catalog.teleop.caps
        self.lock = ControlLock()
        self.gate = TeleopGate(
            self.lock,
            max_linear=caps['max_linear_mps'], max_angular=caps['max_angular_rps'],
            heartbeat_timeout_s=caps['heartbeat_timeout_s'],
            owner_timeout_s=caps['owner_timeout_s'])

        latched = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                             durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self._stamped = catalog.teleop.stamped
        self._cmd_pub = node.create_publisher(
            TwistStamped if self._stamped else Twist, catalog.teleop.cmd_vel_topic, 10)
        self._owner_pub = node.create_publisher(String, '/operator/control_owner', latched)
        node.create_subscription(OperatorTeleop, '/operator/teleop', self._on_teleop, 10)
        # Behavior commands await the robot's answer; a reentrant group lets
        # those replies (and further commands) run meanwhile instead of
        # deadlocking behind the waiting command.
        self.group = ReentrantCallbackGroup()
        node.create_service(OperatorCommand, '/operator/command', self._on_command,
                            callback_group=self.group)
        safety = catalog.safety
        self._estop = node.create_client(SetBool, safety.estop_service) \
            if safety.estop_service else None
        self._rearm_client = node.create_client(SetBool, safety.rearm_service) \
            if safety.rearm_service else None
        self.behaviors = OperatorBehaviors(node, self.lock, catalog.behaviors,
                                           catalog.docked_topic, self.group)
        stop_actions = dict.fromkeys([*safety.cancel_actions, *self.behaviors.action_names()])
        self._cancel = {a: node.create_client(CancelGoal, f'{a}/_action/cancel_goal')
                        for a in stop_actions}
        self._navigation = catalog.navigation
        self._goal_pub = node.create_publisher(PoseStamped, '/operator/goal', latched)
        # Messages window answers, forwarded to the robot's notifier.
        self._messages = catalog.messages
        self._answer_pub = node.create_publisher(
            String, catalog.messages.answer_topic, 10) if catalog.messages else None
        self._initialpose_pub = None
        self._nav = None
        if self._navigation is not None:
            from nav2_msgs.action import NavigateToPose  # only needed with navigation
            self._navigate_type = NavigateToPose
            self._initialpose_pub = node.create_publisher(
                PoseWithCovarianceStamped, self._navigation.initial_pose_topic, 10)
            self._nav = ActionClient(node, NavigateToPose, self._navigation.navigate_action)
        self.gripper = None
        if catalog.gripper is not None:
            # Imported here: its message packages are needed only with a gripper.
            from robot_operator.operator_gripper import OperatorGripper
            self.gripper = OperatorGripper(node, self.lock, catalog.gripper, self.group, clock)
        self.snapshots = None
        if catalog.snapshots is not None:
            # Imported here: needs OpenCV, tf2 and vision_msgs only with cameras.
            from robot_operator.operator_snapshot import OperatorSnapshot
            joints = (lambda: self.gripper.jog.status(clock())['joints']) \
                if self.gripper else None
            self.snapshots = OperatorSnapshot(node, catalog.snapshots, joints)
        self._goal_seq = 0
        node.create_timer(TICK_PERIOD_S, self._tick)
        self._publish_owner()

    # -- teleop ---------------------------------------------------------------

    def _on_teleop(self, msg: OperatorTeleop) -> None:
        self._send(self.gate.on_teleop(msg.client_id, msg.linear, msg.angular, msg.held,
                                       self._clock()))

    def _tick(self) -> None:
        owner = self.lock.owner
        self._send(self.gate.tick(self._clock()))
        if owner is not None and self.lock.owner is None:
            self._log.warning(
                f'operator app: {owner.name} went silent; control released')
            self._publish_owner()

    def _send(self, command: tuple[float, float] | None) -> None:
        if command is None:
            return
        if self._stamped:
            msg = TwistStamped()
            msg.header.stamp = self._node.get_clock().now().to_msg()
            twist = msg.twist
        else:
            msg = twist = Twist()
        twist.linear.x, twist.angular.z = command
        self._cmd_pub.publish(msg)

    # -- commands -------------------------------------------------------------

    async def _on_command(self, request: OperatorCommand.Request,
                          response: OperatorCommand.Response) -> OperatorCommand.Response:
        handlers = {
            'take_control': self._take_control,
            'release_control': self._release_control,
            'rearm': self._rearm,
            'stop': self._stop,
            'set_pose': self._set_pose,
            'set_goal': self._set_goal,
            'estop': self._estop_command,
            'ping': self._ping,
            **({'message_answer': self._message_answer} if self._messages else {}),
            **self.behaviors.handlers(),
            **({'gripper_home': self.gripper.home,
                'gripper_reset': self.gripper.reset} if self.gripper else {}),
            # Any client: a snapshot moves nothing.
            **({'snapshot': self.snapshots.take} if self.snapshots else {}),
        }
        handler = handlers.get(request.command)
        if handler is None:
            response.success, response.message = False, f'unknown command {request.command!r}'
            return response
        try:
            args = json.loads(request.args_json) if request.args_json else {}
        except json.JSONDecodeError:
            response.success, response.message = False, 'args_json is not JSON'
            return response
        try:
            result = handler(request.client_id, args)
            if inspect.isawaitable(result):
                result = await result  # behaviors wait for the robot's own answer
            response.success, response.message = result
        except Exception as e:  # noqa: BLE001 - one bad command must not kill the adapter
            self._log.error(f'operator app: {request.command} failed: {e!r}')
            response.success, response.message = False, f'{request.command} failed: {e}'
        return response

    def _message_answer(self, client_id: str, args: dict) -> tuple[bool, str]:
        owner = self.lock.is_owner(client_id)
        ok, message, payload = message_answer(
            self._messages, args, owner, self.lock.owner.name if owner else '')
        if ok:
            self._answer_pub.publish(String(data=payload))
            self._log.info(f'operator app: message answer {payload}')
        return ok, message

    def _take_control(self, client_id: str, args: dict) -> tuple[bool, str]:
        if not client_id:
            return False, 'client_id required'
        name = str(args.get('name', ''))[:40] or client_id[:8]
        previous = self.lock.take(client_id, name, self._clock())
        self._send(self.gate.control_changed())
        if self.gripper:
            self.gripper.release()
        if previous:
            self._log.info(f'operator app: {name} took control from {previous.name}')
        else:
            self._log.info(f'operator app: {name} has control')
        self._publish_owner(previous_name=previous.name if previous else '')
        return True, f'took control from {previous.name}' if previous else 'control taken'

    def _release_control(self, client_id: str, _args: dict) -> tuple[bool, str]:
        if not self.lock.release(client_id):
            return False, 'you do not have control'
        self._send(self.gate.control_changed())
        if self.gripper:
            self.gripper.release()
        self._log.info('operator app: control released')
        self._publish_owner()
        return True, 'control released'

    def _rearm(self, client_id: str, _args: dict) -> tuple[bool, str]:
        if not self.lock.is_owner(client_id):
            return False, 'take control to re-arm'
        if self._estop is None and self._rearm_client is None:
            return False, 'this robot has no E-Stop service configured'
        sent = []
        if self._estop is not None:
            if not self._estop.service_is_ready():
                return False, f'{self._estop.srv_name} is not available'
            self._call(self._estop, SetBool.Request(data=False), 're-arm')
            sent.append('E-Stop')
        # Some drive systems latch a fault separately from the E-Stop; the
        # operator re-arming means "the robot is checked": clear both.
        if self._rearm_client is not None:
            if self._rearm_client.service_is_ready():
                self._call(self._rearm_client, SetBool.Request(data=True), 'drive re-arm')
                sent.append('drive')
            else:
                sent.append(f'not {self._rearm_client.srv_name} (not available)')
        self._log.warning(f'operator app: re-arm by {self.lock.owner.name}')
        return True, 're-arm sent: ' + ', '.join(sent)

    def _pose_stamped(self, x: float, y: float, yaw: float) -> PoseStamped:
        msg = PoseStamped()
        msg.header.frame_id = self._map_frame
        msg.header.stamp = self._node.get_clock().now().to_msg()
        msg.pose.position.x, msg.pose.position.y = x, y
        q = msg.pose.orientation
        q.x, q.y, q.z, q.w = yaw_quaternion(yaw)
        return msg

    def _set_pose(self, client_id: str, args: dict) -> tuple[bool, str]:
        """The operator's pose estimate, as RViz sends it."""
        if self._initialpose_pub is None:
            return False, 'navigation is not configured'
        if not self.lock.is_owner(client_id):
            return False, 'take control to set the pose'
        try:
            x, y, yaw = pose_from_args(args)
        except PoseError as e:
            return False, str(e)
        stamped = self._pose_stamped(x, y, yaw)
        msg = PoseWithCovarianceStamped()
        msg.header = stamped.header
        msg.pose.pose = stamped.pose
        msg.pose.covariance = initialpose_covariance(
            self._navigation.xy_stddev_m, self._navigation.yaw_stddev_deg)
        self._initialpose_pub.publish(msg)
        self._log.info(f'operator app: pose estimate x={x:.2f} y={y:.2f} '
                       f'yaw={math.degrees(yaw):.0f} deg by {self.lock.owner.name}')
        return True, 'pose estimate sent'

    def _set_goal(self, client_id: str, args: dict) -> tuple[bool, str]:
        """A Nav2 goal; STOP cancels it like any other."""
        if self._nav is None:
            return False, 'navigation is not configured'
        if not self.lock.is_owner(client_id):
            return False, 'take control to send a goal'
        busy = self.behaviors.goal_refusal()
        if busy:
            return False, busy
        try:
            x, y, yaw = pose_from_args(args)
        except PoseError as e:
            return False, str(e)
        if not self._nav.server_is_ready():
            return False, f'{self._navigation.navigate_action} is not available'
        goal = self._navigate_type.Goal()
        goal.pose = self._pose_stamped(x, y, yaw)
        self._goal_seq += 1
        seq = self._goal_seq
        self._goal_pub.publish(goal.pose)
        self._log.warning(f'operator app: goal x={x:.2f} y={y:.2f} '
                          f'yaw={math.degrees(yaw):.0f} deg by {self.lock.owner.name}')
        self._nav.send_goal_async(goal).add_done_callback(
            lambda f: self._goal_sent(f, seq))
        return True, 'goal sent'

    def _goal_sent(self, future, seq: int) -> None:
        handle = future.result()
        if handle is None or not handle.accepted:
            self._log.warning('operator app: Nav2 rejected the goal')
            self._goal_ended(seq)
            return
        handle.get_result_async().add_done_callback(lambda f: self._goal_done(f, seq))

    def _goal_done(self, future, seq: int) -> None:
        status = future.result().status if future.result() else GoalStatus.STATUS_UNKNOWN
        words = {GoalStatus.STATUS_SUCCEEDED: 'reached', GoalStatus.STATUS_CANCELED: 'cancelled',
                 GoalStatus.STATUS_ABORTED: 'aborted'}
        self._log.info(f'operator app: goal {words.get(status, f"ended ({status})")}')
        self._goal_ended(seq)

    def _goal_ended(self, seq: int) -> None:
        if seq == self._goal_seq:  # a newer goal keeps its arrow
            self._goal_pub.publish(PoseStamped())

    def _ping(self, _client_id: str, _args: dict) -> tuple[bool, str]:
        owner = self.lock.owner
        return True, f'{owner.name} has control' if owner else 'nobody has control'

    def _estop_command(self, _client_id: str, _args: dict) -> tuple[bool, str]:
        """Any client; the page also calls the E-Stop service directly."""
        if self._estop is None:
            return self._stop(_client_id, _args)  # no E-Stop: do what STOP does
        self._send(self.gate.stop())
        if self.gripper:
            self.gripper.stop_all()
        if not self._estop.service_is_ready():
            self._stop(_client_id, _args)
            return False, f'{self._estop.srv_name} is not available; sent STOP instead'
        self._log.warning('operator app: E-Stop')
        self._call(self._estop, SetBool.Request(data=True), 'E-Stop')
        return True, 'E-Stop sent'

    def _stop(self, client_id: str, _args: dict) -> tuple[bool, str]:
        """Any client may stop; stopping is always safe."""
        self._send(self.gate.stop() or (0.0, 0.0))
        cancelled = []
        if self.gripper:
            self.gripper.stop_all()
            cancelled.append('gripper')
        for action, client in self._cancel.items():
            if client.service_is_ready():
                # An empty request (zero goal id and stamp) cancels every goal.
                self._call(client, CancelGoal.Request(), f'cancel {action}')
                cancelled.append(action.lstrip('/'))
        cancelled += self.behaviors.stop_all()
        self._log.warning(f'operator app: STOP ({", ".join(cancelled) or "teleop only"})')
        return True, 'stopped: ' + (', '.join(cancelled) or 'teleop')

    def _call(self, client, request, what: str) -> None:
        """Call without blocking the executor; log the outcome."""
        future = client.call_async(request)

        def done(f) -> None:
            exc = f.exception()
            if exc is not None:
                self._log.error(f'operator app: {what} failed: {exc}')
            elif hasattr(f.result(), 'success') and not f.result().success:
                self._log.warning(f'operator app: {what}: {f.result().message}')
        future.add_done_callback(done)

    def _publish_owner(self, previous_name: str = '') -> None:
        owner = self.lock.owner
        data = {'client_id': owner.client_id, 'name': owner.name} if owner else {}
        if previous_name:
            data['previous'] = previous_name
        self._owner_pub.publish(String(data=json.dumps(data)))
