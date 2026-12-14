// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// The 3D view: ROS axes (x forward, y left,
// z up), fixed frame `map`, grid always on.
//
// Views: Top down (default), Orbit, Follow robot. Touch: one finger pans,
// pinch zooms, two fingers pan; Orbit adds two-finger rotate.

import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import type { TfTree } from './tf';

export type ViewMode = 'top' | 'orbit' | 'follow';
/** Vertical field of view of the view's camera (degrees). */
export const FOV_DEG = 50;
export let ROBOT_FRAME = 'base_link';

/** Use the robot's body frame (config robot.base_frame). */
export function setRobotFrame(frame: string): void {
  ROBOT_FRAME = frame || 'base_link';
}
const KEY_VIEW = 'robotOperator.view';

/** View mode and camera, kept on this device across page reloads. */
interface SavedView {
  mode: ViewMode;
  position: [number, number, number];
  target: [number, number, number];
}

function readSavedView(): SavedView | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY_VIEW) ?? 'null') as SavedView | null;
    const ok = v && ['top', 'orbit', 'follow'].includes(v.mode)
      && [...v.position, ...v.target].every(Number.isFinite);
    return ok ? v : null;
  } catch {
    return null;
  }
}

export interface FrameListener {
  /** Called every frame before rendering. */
  update(tf: TfTree, now: number): void;
}

export class Viewer {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly controls: MapControls | null;
  private readonly listeners = new Set<FrameListener>();
  private mode: ViewMode = 'top';
  private readonly robotPose = new THREE.Matrix4();
  private readonly lastRobot = new THREE.Vector3();
  private haveRobot = false;
  /** True when the camera came from a saved view (do not re-center on the map). */
  readonly restoredView: boolean;

  constructor(private readonly container: HTMLElement, private readonly tf: TfTree) {
    this.camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.05, 500);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(0, 0, 12);

    this.renderer = Viewer.createRenderer();
    if (!this.renderer) {
      // No WebGL: keep the rest of the app (status, panels, images) working.
      const note = document.createElement('p');
      note.className = 'no-webgl muted';
      note.textContent = '3D view unavailable: this browser could not start WebGL.';
      container.appendChild(note);
      this.controls = null;
      this.restoredView = false;
      setInterval(() => this.tick(), 200);
      return;
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(this.renderer.domElement);

    this.controls = new MapControls(this.camera, this.renderer.domElement);
    this.controls.screenSpacePanning = true;
    this.controls.maxDistance = 120;
    this.controls.minDistance = 0.5;

    const grid = new THREE.GridHelper(40, 40, 0x808080, 0x505050);
    grid.rotation.x = Math.PI / 2; // GridHelper lies in XZ; ROS ground is XY
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.35;
    this.scene.add(grid);
    // Lit for the robot model's shaded meshes; the 2D layers are unlit.
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(3, -4, 8);
    this.scene.add(sun);

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const saved = readSavedView();
    // Not saved here: that wrote the default camera over the saved view
    // before it was restored, so every other reload came up at the
    // default origin and scale.
    this.setMode(saved?.mode ?? 'top', false);
    if (saved) {
      this.controls.target.set(...saved.target);
      this.camera.position.set(...saved.position);
      this.controls.update();
    }
    this.restoredView = saved !== null;
    // Save when a gesture (pan, zoom, rotate; wheel too) ends.
    this.controls.addEventListener('end', () => this.saveView());
    // And on leaving, in case a gesture's end was missed (e.g. a reload mid-pinch).
    window.addEventListener('pagehide', () => this.saveView());
    this.renderer.setAnimationLoop(() => this.frame());
  }

  private static createRenderer(): THREE.WebGLRenderer | null {
    try {
      return new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch (e) {
      console.error('WebGL unavailable', e);
      return null;
    }
  }

  addListener(l: FrameListener): void {
    this.listeners.add(l);
  }

  removeListener(l: FrameListener): void {
    this.listeners.delete(l);
  }

  get viewMode(): ViewMode {
    return this.mode;
  }

  setMode(mode: ViewMode, save = true): void {
    this.mode = mode;
    const c = this.controls;
    if (!c) return;
    const target = c.target.clone();
    if (mode === 'orbit') {
      c.enableRotate = true;
      c.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
      // Tilt the camera so the orbit is visible.
      const dist = this.camera.position.distanceTo(target);
      this.camera.position.set(target.x - dist * 0.6, target.y, target.z + dist * 0.8);
    } else {
      c.enableRotate = false;
      c.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
      const dist = this.camera.position.distanceTo(target);
      // Straight down, +x up the screen as in RViz's top-down view.
      this.camera.position.set(target.x, target.y - 1e-3, target.z + dist);
    }
    c.update();
    this.haveRobot = false;
    if (save) this.saveView();
  }

  private saveView(): void {
    if (!this.controls) return;
    const v: SavedView = {
      mode: this.mode,
      position: this.camera.position.toArray() as [number, number, number],
      target: this.controls.target.toArray() as [number, number, number],
    };
    localStorage.setItem(KEY_VIEW, JSON.stringify(v));
  }

  /** Center the view on a map point (used when the first map arrives). */
  centerOn(x: number, y: number): void {
    if (!this.controls) return;
    const offset = this.camera.position.clone().sub(this.controls.target);
    this.controls.target.set(x, y, 0);
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
    if (this.mode !== 'follow') this.saveView();
  }

  private resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0 || !this.renderer) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Update displays (TF placement, staleness) without drawing. */
  /** The map-frame point on the ground (z = 0) under a screen position. */
  groundPoint(clientX: number, clientY: number): THREE.Vector3 | null {
    if (!this.renderer) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1,
      -((clientY - r.top) / r.height) * 2 + 1);
    const caster = new THREE.Raycaster();
    caster.setFromCamera(ndc, this.camera);
    return caster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
  }

  /**
   * Route one-finger input on the view to `handler` instead of the camera
   * until the returned function is called. Null without WebGL.
   */
  capturePointer(handler: (kind: 'down' | 'move' | 'up', e: PointerEvent) => void): (() => void) | null {
    if (!this.renderer || !this.controls) return null;
    const canvas = this.renderer.domElement;
    this.controls.enabled = false;
    let active = -1;
    const down = (e: PointerEvent) => {
      if (active !== -1) return;
      active = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      handler('down', e);
    };
    const move = (e: PointerEvent) => { if (e.pointerId === active) handler('move', e); };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== active) return;
      active = -1;
      handler('up', e);
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.classList.add('picking');
    return () => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.classList.remove('picking');
      if (this.controls) this.controls.enabled = true;
    };
  }

  private tick(): void {
    const now = performance.now();
    for (const l of this.listeners) l.update(this.tf, now);
  }

  private frame(): void {
    if (!this.renderer || !this.controls) return;
    this.tick();
    if (this.mode === 'follow' && this.tf.lookup(ROBOT_FRAME, this.robotPose)) {
      const p = new THREE.Vector3().setFromMatrixPosition(this.robotPose);
      if (this.haveRobot) {
        const d = p.clone().sub(this.lastRobot);
        this.controls.target.add(d);
        this.camera.position.add(d);
      } else {
        this.centerOn(p.x, p.y);
      }
      this.lastRobot.copy(p);
      this.haveRobot = true;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
