// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Base class for one display element: subscribes while enabled
// (a disabled element costs no bandwidth), tracks staleness
// and keeps its objects placed in `map` from TF every frame.

import * as THREE from 'three';
import type { BridgeClient, RosMessage } from '../bridge';
import type { DisplayEntry, DisplayOptions } from '../catalog';
import { stripSlash, type TfTree } from '../tf';
import type { FrameListener } from '../viewer';

export type DataState = 'off' | 'waiting' | 'ok' | 'stale';
const STALE_GREY = new THREE.Color(0x777777);

export abstract class Display implements FrameListener {
  readonly root = new THREE.Group();
  options: DisplayOptions;
  onStateChange?: (state: DataState) => void;

  private unsubscribe: (() => void)[] = [];
  private lastMessageMs = 0;
  private stateValue: DataState = 'off';
  /** Objects in a ROS frame, re-placed from TF each frame. */
  private readonly framed = new Map<THREE.Object3D, string>();
  private readonly scratch = new THREE.Matrix4();

  constructor(readonly entry: DisplayEntry, protected readonly bridge: BridgeClient) {
    this.options = { ...entry.options };
    this.root.visible = false;
  }

  get state(): DataState {
    return this.stateValue;
  }

  get enabled(): boolean {
    return this.unsubscribe.length > 0;
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    if (on) {
      for (const topic of this.entry.topics) {
        this.unsubscribe.push(this.bridge.subscribe(topic, (msg, t) => {
          this.lastMessageMs = performance.now();
          this.onMessage(msg, t);
        }));
      }
      this.root.visible = true;
      this.setState('waiting');
    } else {
      for (const u of this.unsubscribe) u();
      this.unsubscribe = [];
      this.root.visible = false;
      this.lastMessageMs = 0;
      this.clear();
      this.setState('off');
    }
  }

  setOptions(options: DisplayOptions): void {
    this.options = { ...this.options, ...options };
    this.applyOptions();
  }

  update(tf: TfTree, now: number): void {
    if (!this.enabled) return;
    if (this.lastMessageMs > 0) {
      const stale = this.goesStale && this.entry.stale_after_s > 0
        && now - this.lastMessageMs > this.entry.stale_after_s * 1000;
      this.setState(stale ? 'stale' : 'ok');
    }
    for (const [obj, frame] of this.framed) {
      const m = tf.lookup(frame, this.scratch);
      obj.visible = m !== null;
      if (m) {
        obj.matrix.copy(m);
        if (this.floorZ !== null) obj.matrix.elements[14] = this.floorZ;
      }
    }
  }

  dispose(): void {
    this.setEnabled(false);
    this.root.removeFromParent();
  }

  /**
   * Draw at this height instead of the frame's own (null: real height). The
   * view is a perspective camera, so data well above the map is drawn
   * displaced and enlarged around the view centre: the top lidar (1.82 m)
   * looked half a metre off and mis-scaled.
   */
  protected floorZ: number | null = null;

  /**
   * False for data published only when it changes (maps, costmaps, the
   * robot description): a quiet topic is unchanged, not stale.
   */
  protected goesStale = true;

  protected abstract onMessage(msg: RosMessage, topic: string): void;

  /** Drop drawn data (called when disabled). */
  protected clear(): void {}

  /** Re-apply this.options to materials. */
  protected applyOptions(): void {}

  /** Keep `obj` (a child of root) at the pose of `frame` in map. */
  protected placeInFrame(obj: THREE.Object3D, frame: string): void {
    obj.matrixAutoUpdate = false;
    this.framed.set(obj, stripSlash(frame));
    if (!obj.parent) this.root.add(obj);
  }

  protected forget(obj: THREE.Object3D): void {
    this.framed.delete(obj);
    obj.removeFromParent();
  }

  protected color(fallback = '#ffffff'): THREE.Color {
    return new THREE.Color(this.options.color ?? fallback);
  }

  private setState(state: DataState): void {
    if (state === this.stateValue) return;
    const wasStale = this.stateValue === 'stale';
    this.stateValue = state;
    if (state === 'stale' || wasStale) this.greyOut(state === 'stale');
    this.onStateChange?.(state);
  }

  /** draw stale data grey; restore when data returns. */
  private greyOut(grey: boolean): void {
    this.root.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material & { color?: THREE.Color };
      if (!mat || !mat.color) return;
      if (grey) {
        mat.userData.liveColor ??= mat.color.clone();
        mat.color.copy(STALE_GREY);
      } else if (mat.userData.liveColor) {
        mat.color.copy(mat.userData.liveColor);
        delete mat.userData.liveColor;
      }
    });
    if (!grey) this.applyOptions();
  }
}
