// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Shape of /operator/catalog (written by robot_operator/catalog.py,
// Catalog.to_json).

export interface DisplayOptions {
  color?: string;
  size?: number;
  alpha?: number;
  rotate_deg?: number; // images: 180 for a camera mounted upside down
}

export interface DisplayEntry {
  id: string;
  name: string;
  section: 'displays' | 'images';
  type: string;
  device: string | null;
  topics: string[];
  stale_after_s: number;
  max_rate_hz: number | null;
  options: DisplayOptions;
  default_enabled: boolean;
}

export interface BehaviorArg {
  name: string;
  type: 'int' | 'float';
  min: number;
  max: number;
  default: number;
}

export interface BehaviorEntry {
  id: string;
  name: string;
  args: BehaviorArg[];
  can_pause: boolean;
  confirm: boolean;
  allowed_when: 'docked' | 'undocked' | null;
}

export interface StatusItem {
  name: string;
  topic: string;
  type: 'bool' | 'string';
  alert_when?: boolean;
  alert?: string;
}

export interface GripperJoint {
  id: string;
  name: string;
  units: string;
  min: number;
  max: number;
  plus: string;
  minus: string;
  homeable?: boolean;
  effort_units?: string;          // 'A' (motor current) or 'load' (servo, fraction)
  effort_warn?: number | null;    // coloured as an unexpected load from here
}

export interface GripperStick {
  id: string;
  name: string;
  x: { joint: string; sign: number } | null;
  y: { joint: string; sign: number } | null;
}

export interface Catalog {
  version: number;
  robot: { name: string; map_frame: string; base_frame: string };
  displays: DisplayEntry[];
  layouts: Record<string, string[]>;
  status: { battery_topic: string | null; estop_state_topic: string | null; items: StatusItem[] };
  behaviors: BehaviorEntry[];
  docking: boolean;
  estop_service: string | null;
  rearm: boolean;
  navigation: boolean;
  teleop: Record<string, number>;
  gripper: {
    joints: GripperJoint[]; sticks: GripperStick[]; resets?: GripperReset[]; camera_device?: string | null;
  } | null;
  snapshots: { cameras: SnapshotCamera[] } | null;
  messages: {
    history_topic: string;
    view_actions: string[];
    control_actions: string[];
    quick: { label: string; action: string; args: string }[];
  } | null;
}

/** A camera the robot can snapshot; `images` are its widgets' display ids. */
export interface SnapshotCamera {
  id: string;
  name: string;
  images: string[];
  detections: boolean;
  depth: boolean;
}

/** Reactivates a faulted ros2_control stack (e.g. gripper servos); nothing moves. */
export interface GripperReset {
  id: string;
  name: string;
  joints: string[];
}

export const CATALOG_TOPIC = '/operator/catalog';
