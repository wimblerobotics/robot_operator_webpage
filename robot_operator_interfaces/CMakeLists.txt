# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
cmake_minimum_required(VERSION 3.22)
project(robot_operator_interfaces)

find_package(ament_cmake REQUIRED)
find_package(rosidl_default_generators REQUIRED)

rosidl_generate_interfaces(${PROJECT_NAME}
  msg/OperatorJog.msg
  msg/OperatorTeleop.msg
  srv/OperatorCommand.srv
)

ament_export_dependencies(rosidl_default_runtime)
ament_package()
