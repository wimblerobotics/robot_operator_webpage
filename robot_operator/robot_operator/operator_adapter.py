# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Host-side adapter for the operator web app.

  - Publishes the configuration (the part the page needs) as JSON on
    /operator/catalog (std_msgs/String, transient local), so a page that
    connects late still gets it.
  - For each display topic with max_rate_hz, republishes it as
    /operator<topic> at most that often. Messages are relayed as serialized
    bytes, never deserialized. A source topic is picked up when it first
    appears in the graph, so the adapter can start before the drivers, and
    is subscribed only while something (the bridge, for a page showing it)
    subscribes to the copy: an unwatched camera then uses no Wi-Fi.
  - Control (operator_control.py): control lock, teleop dead-man, STOP,
    E-Stop, set pose / goal, behaviors, gripper and snapshots.
  - Serves the built web app over HTTP (webserver.py).

Parameters:
  config (str): the robot configuration YAML (default: the package's
      config/example_robot.yaml).
  discovery_period_s (float): how often to look for relay sources not yet seen.
  web_root (str): built web app (default: package share web/); '' disables serving.
  web_address (str): address the web server listens on (the launch file
      passes the bridge's).
  web_port (int): web server port (default 8080).
  bridge_port (int): foxglove_bridge port told to the page (0: the config's).
"""

from __future__ import annotations

from dataclasses import dataclass
import os
import time
from typing import Any

from ament_index_python.packages import get_package_share_directory
import rclpy
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import (
    DurabilityPolicy, HistoryPolicy, qos_profile_sensor_data, QoSProfile, ReliabilityPolicy)
from robot_operator.catalog import Catalog, load_catalog
from robot_operator.operator_control import OperatorControl
from robot_operator.webserver import WebServer
from rosidl_runtime_py.utilities import get_message
from std_msgs.msg import String

LAZY_CHECK_S = 1.0   # how often relays check whether an app watches them


def default_config_path() -> str:
    """Return the installed example configuration."""
    return os.path.join(get_package_share_directory('robot_operator'), 'config',
                        'example_robot.yaml')


class RateCap:
    """Pass at most one message per period; drop the rest.

    Uses a monotonic wall clock so the cap means the same in simulation,
    where it limits Wi-Fi bandwidth, not simulated work.
    """

    def __init__(self, max_rate_hz: float, clock=time.monotonic) -> None:
        self._period = 1.0 / max_rate_hz
        self._clock = clock
        self._last: float | None = None

    def allow(self) -> bool:
        """Return True if a message may pass now, and count it as sent."""
        now = self._clock()
        if self._last is not None and now - self._last < self._period:
            return False
        self._last = now
        return True


def qos_for(kind: str) -> tuple[QoSProfile, QoSProfile]:
    """Return (subscription QoS for the source, publisher QoS for the copy)."""
    if kind == 'latched':
        latched = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                             durability=DurabilityPolicy.TRANSIENT_LOCAL)
        return latched, latched
    # Depth 1 on the copy: the bridge needs only the newest message.
    copy = QoSProfile(depth=1, history=HistoryPolicy.KEEP_LAST,
                      reliability=ReliabilityPolicy.RELIABLE)
    if kind == 'sensor_data':
        return qos_profile_sensor_data, copy
    return QoSProfile(depth=10, reliability=ReliabilityPolicy.RELIABLE), copy


class OperatorAdapter(Node):
    """Catalog publisher and rate-capped topic relay."""

    def __init__(self) -> None:
        super().__init__('operator_adapter')
        config_path = self.declare_parameter('config', default_config_path()).value
        period = self.declare_parameter('discovery_period_s', 2.0).value
        web_root = self.declare_parameter(
            'web_root', os.path.join(get_package_share_directory('robot_operator'), 'web')).value
        web_address = self.declare_parameter('web_address', '127.0.0.1').value
        web_port = self.declare_parameter('web_port', 8080).value
        bridge_port = self.declare_parameter('bridge_port', 0).value

        self.catalog: Catalog = load_catalog(config_path)
        latched = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                             durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self._catalog_pub = self.create_publisher(String, '/operator/catalog', latched)
        self._catalog_pub.publish(String(data=self.catalog.to_json()))

        # source topic -> (copy topic, qos kind, rate); removed once subscribed.
        self._pending = {src: (dst, qos, rate) for src, dst, qos, rate in self.catalog.relays()}
        self._relays: list[_Relay] = []
        self._timer = self.create_timer(period, self._discover)
        # A relay subscribes to its source only while an app shows the copy:
        # an unwatched camera on a Pi then costs no Wi-Fi.
        self.create_timer(LAZY_CHECK_S, self._update_relays)
        self._discover()
        self.get_logger().info(
            f'config {config_path}: {len(self.catalog.displays)} displays, '
            f'{len(self.catalog.relays())} rate-capped topics; '
            f'waiting for {len(self._pending)} sources')

        self.control = OperatorControl(self, self.catalog)

        self.web: WebServer | None = None
        if web_root:
            try:
                info = {'bridge_port': bridge_port or self.catalog.network.bridge_port}
                self.web = WebServer(web_root, web_address, web_port, info=info)
                self.web.start()
                self.get_logger().info(f'web app at http://{web_address}:{web_port}/')
            except (FileNotFoundError, OSError) as e:
                self.get_logger().error(f'web app not served: {e}')

    def _discover(self) -> None:
        if not self._pending:
            self._timer.cancel()
            return
        types = dict(self.get_topic_names_and_types())
        for src in [s for s in self._pending if s in types]:
            dst, kind, rate = self._pending.pop(src)
            type_name = types[src][0]
            try:
                msg_type = get_message(type_name)
            except (AttributeError, ModuleNotFoundError, ValueError) as e:
                self.get_logger().error(f'{src}: cannot load {type_name}: {e}')
                continue
            sub_qos, pub_qos = qos_for(kind)
            pub = self.create_publisher(msg_type, dst, pub_qos)
            self._relays.append(_Relay(src, msg_type, sub_qos, pub, RateCap(rate)))
            self.get_logger().info(f'relay {src} -> {dst} ({type_name}, {rate:g} Hz, '
                                   'while watched)')
        self._update_relays()

    def _update_relays(self) -> None:
        for r in self._relays:
            watched = self.count_subscribers(r.pub.topic_name) > 0
            if watched and r.sub is None:
                def relay(data: bytes, r=r) -> None:
                    if r.cap.allow():
                        r.pub.publish(data)
                r.sub = self.create_subscription(r.msg_type, r.src, relay, r.qos, raw=True)
            elif not watched and r.sub is not None:
                self.destroy_subscription(r.sub)
                r.sub = None


@dataclass
class _Relay:
    src: str
    msg_type: Any
    qos: QoSProfile
    pub: Any
    cap: RateCap
    sub: Any = None


def main(args=None) -> None:
    """Run the adapter."""
    rclpy.init(args=args)
    node = OperatorAdapter()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass
    finally:
        if node.web:
            node.web.stop()
        node.destroy_node()
        rclpy.try_shutdown()
