# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""operator_launch.py: foxglove_bridge and operator_adapter for the operator app.

Run it beside your robot's own bringup (or include it from there). The
bridge's topic, service and client-publish whitelists are generated from the
configuration (robot_operator/catalog.py), so a page reaches only what the
configuration lists. ROS parameters are not exposed to pages.

Launch arguments:
  config        (package config/example_robot.yaml) The robot configuration.
  address       ('' = the config's network.address) Address the web server and
                the bridge listen on: 127.0.0.1, auto (this machine's address in
                network.subnet, else 127.0.0.1 with a warning), or an address.
  port          ('' = the config's network.bridge_port) foxglove_bridge port.
  web_port      ('' = the config's network.web_port) HTTP port of the web app.
  use_sim_time  (false) Use /clock.
"""

import os

from ament_index_python.packages import (
    get_package_share_directory, PackageNotFoundError)
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument, LogInfo, OpaqueFunction
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node
from launch_ros.parameter_descriptions import ParameterValue
from robot_operator.catalog import load_catalog, MATCH_NOTHING
from robot_operator.network import resolve_bind_address

# No 'parameters'/'parametersSubscribe': a phone must not change node
# parameters. 'assets' serves package:// meshes for the robot model.
BRIDGE_CAPABILITIES = ['clientPublish', 'services', 'connectionGraph', 'assets']


def _setup(context):
    config_path = LaunchConfiguration('config').perform(context)
    catalog = load_catalog(config_path)
    net = catalog.network
    use_sim_time = ParameterValue(LaunchConfiguration('use_sim_time'), value_type=bool)
    address, warning = resolve_bind_address(
        LaunchConfiguration('address').perform(context) or net.address, net.subnet)
    port = int(LaunchConfiguration('port').perform(context) or net.bridge_port)
    web_port = int(LaunchConfiguration('web_port').perform(context) or net.web_port)

    actions = [Node(
        package='robot_operator', executable='operator_adapter',
        name='operator_adapter', output='screen',
        parameters=[{
            'use_sim_time': use_sim_time,
            'config': config_path,
            'web_address': address,
            'web_port': web_port,
            'bridge_port': port,
        }],
    )]
    note = f' (WARNING: {warning})' if warning else ''
    actions.append(LogInfo(msg=f'operator app: http://{address}:{web_port}/{note}'))
    try:
        get_package_share_directory('foxglove_bridge')
    except PackageNotFoundError:
        return actions + [LogInfo(msg=(
            'operator app: foxglove_bridge is not installed; starting the adapter only. '
            'Install with: sudo apt install ros-$ROS_DISTRO-foxglove-bridge'))]

    actions.append(Node(
        package='foxglove_bridge', executable='foxglove_bridge',
        name='foxglove_bridge', output='screen',
        parameters=[{
            'use_sim_time': use_sim_time,
            'port': port,
            'address': address,
            'topic_whitelist': catalog.topic_whitelist(),
            'service_whitelist': catalog.service_whitelist(),
            'client_topic_whitelist': catalog.client_topic_whitelist(),
            'param_whitelist': [MATCH_NOTHING],
            'capabilities': BRIDGE_CAPABILITIES,
        }],
    ))
    return actions


def generate_launch_description() -> LaunchDescription:
    """Declare the arguments and start the bridge and adapter."""
    config = os.path.join(get_package_share_directory('robot_operator'), 'config')
    return LaunchDescription([
        DeclareLaunchArgument('config', default_value=os.path.join(config, 'example_robot.yaml')),
        DeclareLaunchArgument('address', default_value=''),
        DeclareLaunchArgument('port', default_value=''),
        DeclareLaunchArgument('web_port', default_value=''),
        DeclareLaunchArgument('use_sim_time', default_value='false'),
        OpaqueFunction(function=_setup),
    ])
