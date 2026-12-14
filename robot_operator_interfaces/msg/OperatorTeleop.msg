# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
#
# Operator app teleop stick and heartbeat. The app with control sends one at
# 20 Hz whether or not the stick is held; operator_adapter turns held
# messages from the controlling client into the robot's velocity topic
# (clamped to the configured caps) and publishes one zero on release or when
# the messages stop arriving (the dead-man).
string client_id   # random per page load; must match the control owner
float32 linear     # requested forward speed (m/s)
float32 angular    # requested turn rate (rad/s), positive = left
bool held          # true only while a finger or key holds the stick
