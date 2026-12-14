// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Point displays: sensor_msgs/LaserScan (lidars, OAK-D slices) and
// sensor_msgs/PointCloud2 (ToF). One point set per topic, each in its own
// sensor frame.

import * as THREE from 'three';
import type { RosMessage } from '../bridge';
import { FOV_DEG } from '../viewer';
import { Display } from './display';

const FLOAT32 = 7;
// three.js sizes attenuated points as `size * (viewport height / 2) / depth`,
// which is tan(fov / 2) of a true world size: with the viewer's 50 deg
// field of view a 9 cm option drew 4 cm dots. Scale so `size` is metres.
const POINT_SCALE = 1 / Math.tan((FOV_DEG / 2) * (Math.PI / 180));
// Drawn after the (transparent) map and costmap layers, so they never cover
// the points: opaque points without a depth write were painted over.
const POINTS_RENDER_ORDER = 10;

abstract class PointsDisplay extends Display {
  private readonly clouds = new Map<string, THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>>();

  protected abstract toPositions(msg: RosMessage): Float32Array;

  protected onMessage(msg: RosMessage, topic: string): void {
    let cloud = this.clouds.get(topic);
    if (!cloud) {
      const material = new THREE.PointsMaterial({
        sizeAttenuation: true, depthWrite: false, transparent: true,
      });
      cloud = new THREE.Points(new THREE.BufferGeometry(), material);
      cloud.renderOrder = POINTS_RENDER_ORDER;
      this.clouds.set(topic, cloud);
      this.applyOptions();
    }
    const positions = this.toPositions(msg);
    cloud.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    cloud.geometry.computeBoundingSphere();
    this.placeInFrame(cloud, msg.header.frame_id);
  }

  protected applyOptions(): void {
    for (const c of this.clouds.values()) {
      c.material.color.copy(this.color('#ff4040'));
      c.material.size = (this.options.size ?? 0.03) * POINT_SCALE;
    }
  }

  protected clear(): void {
    for (const c of this.clouds.values()) {
      c.geometry.dispose();
      c.material.dispose();
      this.forget(c);
    }
    this.clouds.clear();
  }
}

export class LaserScanDisplay extends PointsDisplay {
  // A scan is a horizontal slice: draw it on the floor, over the map.
  protected floorZ: number | null = 0.04;

  protected toPositions(msg: RosMessage): Float32Array {
    const ranges: ArrayLike<number> = msg.ranges;
    const out = new Float32Array(ranges.length * 3);
    let n = 0;
    for (let i = 0; i < ranges.length; i++) {
      const r = ranges[i];
      if (!(r >= msg.range_min && r <= msg.range_max)) continue; // also drops NaN/inf
      const a = msg.angle_min + i * msg.angle_increment;
      out[n++] = r * Math.cos(a);
      out[n++] = r * Math.sin(a);
      out[n++] = 0;
    }
    return out.subarray(0, n);
  }
}

export class PointCloud2Display extends PointsDisplay {
  protected toPositions(msg: RosMessage): Float32Array {
    const field = (name: string) => msg.fields.find(
      (f: RosMessage) => f.name === name && f.datatype === FLOAT32);
    const [fx, fy, fz] = [field('x'), field('y'), field('z')];
    const count = msg.width * msg.height;
    if (!fx || !fy || !fz || msg.is_bigendian || count === 0) return new Float32Array(0);
    const data: Uint8Array = msg.data;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const out = new Float32Array(count * 3);
    let n = 0;
    for (let row = 0; row < msg.height; row++) {
      for (let col = 0; col < msg.width; col++) {
        const base = row * msg.row_step + col * msg.point_step;
        const x = view.getFloat32(base + fx.offset, true);
        const y = view.getFloat32(base + fy.offset, true);
        const z = view.getFloat32(base + fz.offset, true);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        out[n++] = x;
        out[n++] = y;
        out[n++] = z;
      }
    }
    return out.subarray(0, n);
  }
}
