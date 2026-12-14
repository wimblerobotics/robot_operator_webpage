// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Latest-value TF tree. The fixed frame (config robot.map_frame, usually
// `map`) is the root of the usual ROS tree (map -> odom -> base_link ->
// sensors), so a lookup walks from the frame up to the fixed frame.

import { Matrix4, Quaternion, Vector3 } from 'three';
import type { RosMessage } from './bridge';

export let FIXED_FRAME = 'map';

/** Use the robot's fixed frame (config robot.map_frame). */
export function setFixedFrame(frame: string): void {
  FIXED_FRAME = frame || 'map';
}

const MAX_DEPTH = 32;

interface Edge {
  parent: string;
  matrix: Matrix4; // child pose in the parent frame
}

export function stripSlash(frame: string): string {
  return frame.startsWith('/') ? frame.slice(1) : frame;
}

export function poseMatrix(position: RosMessage, orientation: RosMessage, out = new Matrix4()): Matrix4 {
  return out.compose(
    new Vector3(position.x, position.y, position.z),
    new Quaternion(orientation.x, orientation.y, orientation.z, orientation.w),
    new Vector3(1, 1, 1),
  );
}

export class TfTree {
  private readonly edges = new Map<string, Edge>();

  /** Add a tf2_msgs/TFMessage (from /tf or /tf_static). */
  add(msg: RosMessage): void {
    for (const t of msg.transforms ?? []) {
      const child = stripSlash(t.child_frame_id);
      const edge = this.edges.get(child);
      const matrix = poseMatrix(t.transform.translation, t.transform.rotation, edge?.matrix);
      this.edges.set(child, { parent: stripSlash(t.header.frame_id), matrix });
    }
  }

  /** Pose of `frame` in `map`, or null if the chain does not reach `map`. */
  lookup(frame: string, out = new Matrix4()): Matrix4 | null {
    out.identity();
    let f = stripSlash(frame);
    for (let i = 0; i < MAX_DEPTH; i++) {
      if (f === FIXED_FRAME) return out;
      const edge = this.edges.get(f);
      if (!edge) return null;
      out.premultiply(edge.matrix);
      f = edge.parent;
    }
    return null;
  }
}
