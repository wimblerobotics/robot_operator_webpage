// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Map and costmaps (nav_msgs/OccupancyGrid plus map_msgs/OccupancyGridUpdate
// on the `_updates` topic: whole once, then updates).

import * as THREE from 'three';
import type { BridgeClient, RosMessage } from '../bridge';
import type { DisplayEntry } from '../catalog';
import { poseMatrix } from '../tf';
import { Display } from './display';

type Palette = (value: number, out: Uint8Array, i: number) => void;

// Map: unknown grey, free light, occupied black.
const mapPalette: Palette = (v, out, i) => {
  if (v < 0) {
    out.set([110, 120, 130, 90], i);
  } else {
    const g = 240 - Math.round((Math.min(v, 100) / 100) * 240);
    out.set([g, g, g, 255], i);
  }
};

// Costmap (Nav2 scales cost to 0-100: 99 inscribed, 100 lethal).
const costPalette: Palette = (v, out, i) => {
  if (v <= 0) out.set([0, 0, 0, 0], i);
  else if (v >= 100) out.set([200, 0, 200, 255], i);
  else if (v === 99) out.set([0, 220, 255, 255], i);
  else {
    const t = v / 98;
    out.set([Math.round(255 * t), 40, Math.round(255 * (1 - t)), Math.round(90 + 140 * t)], i);
  }
};

export class OccupancyGridDisplay extends Display {
  private mesh?: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private texture?: THREE.DataTexture;
  private width = 0;
  private height = 0;
  private readonly palette: Palette;
  private readonly z: number;
  onFirstGrid?: (centerX: number, centerY: number) => void;
  // Nav2 sends a whole costmap rarely and then updates only where it
  // changed; an unchanged map sends nothing and must not read as stale.
  protected goesStale = false;

  constructor(entry: DisplayEntry, bridge: BridgeClient) {
    super(entry, bridge);
    const costmap = entry.id.includes('costmap');
    this.palette = costmap ? costPalette : mapPalette;
    // Stack layers so they do not z-fight: map, global, local.
    this.z = entry.id === 'local_costmap' ? 0.02 : costmap ? 0.01 : 0;
  }

  protected onMessage(msg: RosMessage, topic: string): void {
    if (topic.endsWith('_updates')) this.applyUpdate(msg);
    else this.applyGrid(msg);
  }

  private applyGrid(msg: RosMessage): void {
    const { width, height, resolution, origin } = msg.info;
    const first = !this.mesh;
    if (!this.mesh || width !== this.width || height !== this.height) {
      this.clear();
      this.width = width;
      this.height = height;
      const pixels = new Uint8Array(width * height * 4);
      this.texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
      this.texture.magFilter = THREE.NearestFilter;
      this.texture.minFilter = THREE.NearestFilter;
      this.texture.colorSpace = THREE.SRGBColorSpace;
      const geometry = new THREE.PlaneGeometry(width * resolution, height * resolution);
      // Plane is centered; the grid origin is its lower-left corner.
      geometry.translate((width * resolution) / 2, (height * resolution) / 2, this.z);
      const material = new THREE.MeshBasicMaterial({
        map: this.texture, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      });
      this.mesh = new THREE.Mesh(geometry, material);
      this.mesh.renderOrder = this.z * 100;
      this.applyOptions();
    }
    if (!this.frameGroup) {
      // Outer group: placed in map by TF. Inner: the grid origin within it.
      this.frameGroup = new THREE.Group();
      this.originGroup = new THREE.Group();
      this.originGroup.matrixAutoUpdate = false;
      this.frameGroup.add(this.originGroup);
    }
    if (this.mesh.parent !== this.originGroup) this.originGroup!.add(this.mesh);
    poseMatrix(origin.position, origin.orientation, this.originGroup!.matrix);
    this.placeInFrame(this.frameGroup, msg.header.frame_id);
    this.paint(msg.data, 0, 0, width, height);
    if (first) {
      this.onFirstGrid?.(origin.position.x + (width * resolution) / 2,
        origin.position.y + (height * resolution) / 2);
    }
  }

  private applyUpdate(msg: RosMessage): void {
    if (!this.texture) return; // wait for the full grid
    this.paint(msg.data, msg.x, msg.y, msg.width, msg.height);
  }

  private paint(data: ArrayLike<number>, x0: number, y0: number, w: number, h: number): void {
    const pixels = this.texture!.image.data as Uint8Array;
    for (let row = 0; row < h; row++) {
      const y = y0 + row;
      if (y >= this.height) break;
      for (let col = 0; col < w; col++) {
        const x = x0 + col;
        if (x >= this.width) break;
        this.palette(data[row * w + col], pixels, (y * this.width + x) * 4);
      }
    }
    this.texture!.needsUpdate = true;
  }

  private frameGroup?: THREE.Group;
  private originGroup?: THREE.Group;

  protected applyOptions(): void {
    if (this.mesh) this.mesh.material.opacity = this.options.alpha ?? 1;
  }

  protected clear(): void {
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.mesh.material.dispose();
      this.texture?.dispose();
      this.mesh.removeFromParent();
    }
    if (this.frameGroup) this.forget(this.frameGroup);
    this.mesh = undefined;
    this.texture = undefined;
    this.frameGroup = this.originGroup = undefined;
    this.width = this.height = 0;
  }
}
