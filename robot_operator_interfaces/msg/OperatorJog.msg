# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
#
# Operator app gripper stick. The app with control sends one per stick at
# 20 Hz while the Gripper panel is open, held or not; operator_adapter turns
# held messages from the controlling client into short, bounded position
# goals for the stick's two joints and stops them on release or when the
# messages stop arriving.
string client_id   # random per page load; must match the control owner
string stick       # stick id from the config's gripper section
float32 x          # -1..1, right positive
float32 y          # -1..1, up positive
bool held          # true only while a finger holds the stick
