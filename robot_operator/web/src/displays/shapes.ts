// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Path, pose arrows, the robot footprint and MarkerArray cube lists.

import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import type { BridgeClient, RosMessage } from '../bridge';
import type { DisplayEntry } from '../catalog';
import { poseMatrix } from '../tf';
import { type Geometry, meshUrl, parseUrdf, type UrdfLink } from '../urdf';
import { ROBOT_FRAME } from '../viewer';
import { Display } from './display';

/** nav_msgs/Path as a line of world-unit width (option `size`). */
export class PathDisplay extends Display {
  private line?: Line2;
  private readonly material = new LineMaterial({ worldUnits: true, transparent: true });

  protected onMessage(msg: RosMessage): void {
    const points: number[] = [];
    for (const p of msg.poses) points.push(p.pose.position.x, p.pose.position.y, 0.04);
    this.clear();
    if (points.length < 6) return; // a line needs two poses
    const geometry = new LineGeometry();
    geometry.setPositions(points);
    this.line = new Line2(geometry, this.material);
    this.applyOptions();
    this.placeInFrame(this.line, msg.header.frame_id);
  }

  protected applyOptions(): void {
    this.material.color.copy(this.color('#20c020'));
    this.material.linewidth = this.options.size ?? 0.03;
  }

  protected clear(): void {
    if (this.line) {
      this.line.geometry.dispose();
      this.forget(this.line);
      this.line = undefined;
    }
  }
}

export function makeArrow(): THREE.Group {
  const g = new THREE.Group();
  const material = new THREE.MeshBasicMaterial({ transparent: true });
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.7, 12), material);
  shaft.rotation.z = -Math.PI / 2; // cylinder along +y -> along +x
  shaft.position.x = 0.35;
  const head = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.3, 16), material);
  head.rotation.z = -Math.PI / 2;
  head.position.x = 0.85;
  g.add(shaft, head);
  return g;
}

/** PoseWithCovarianceStamped, PoseStamped or Odometry as an arrow. */
export class PoseDisplay extends Display {
  private readonly arrowFrame = new THREE.Group();
  private readonly arrow = makeArrow();

  constructor(entry: DisplayEntry, bridge: BridgeClient) {
    super(entry, bridge);
    this.arrow.matrixAutoUpdate = false;
    this.arrowFrame.add(this.arrow);
    this.arrowFrame.visible = false;
    this.applyOptions();
  }

  protected onMessage(msg: RosMessage): void {
    // PoseStamped: msg.pose; the others: msg.pose.pose.
    const pose = msg.pose.pose ?? msg.pose;
    const size = this.options.size ?? 0.3;
    poseMatrix(pose.position, pose.orientation, this.arrow.matrix)
      .multiply(new THREE.Matrix4().makeScale(size, size, size));
    this.placeInFrame(this.arrowFrame, msg.header.frame_id);
  }

  protected applyOptions(): void {
    this.arrow.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
      if (m) m.color.copy(this.color('#ff00ff'));
    });
  }

  protected clear(): void {
    this.forget(this.arrowFrame);
  }
}

/**
 * Robot model from /robot_description. Each URDF link is drawn at
 * its own TF frame, so wheels, elevator and sensors move with their joints;
 * links without TF (e.g. the gripper Pis' frames) stay hidden. Until the
 * URDF arrives, or if it cannot be read, the footprint (Nav2 robot_radius
 * 0.24 m) with a heading mark is drawn at base_link.
 */
export class RobotModelDisplay extends Display {
  static readonly RADIUS = 0.24;
  private readonly footprint = new THREE.Group();
  protected goesStale = false; // the description is latched, sent once
  private readonly links: THREE.Object3D[] = [];
  private readonly materials: THREE.MeshStandardMaterial[] = [];
  private description = '';
  private static readonly meshCache = new Map<string, Promise<THREE.BufferGeometry>>();

  constructor(entry: DisplayEntry, bridge: BridgeClient) {
    super(entry, bridge);
    const material = new THREE.MeshBasicMaterial({ color: 0x3060c0, transparent: true });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(RobotModelDisplay.RADIUS, 40), material);
    disc.position.z = 0.05;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.2, 3),
      new THREE.MeshBasicMaterial({ color: 0xffffff }));
    nose.rotation.z = -Math.PI / 2;
    nose.position.set(0.12, 0, 0.06);
    this.footprint.add(disc, nose);
    this.placeInFrame(this.footprint, ROBOT_FRAME);
    this.applyOptions();
  }

  protected onMessage(msg: RosMessage): void {
    if (msg.data === this.description) return; // latched copy after a reconnect
    this.description = msg.data;
    let links: UrdfLink[];
    try {
      links = parseUrdf(msg.data);
    } catch (e) {
      console.warn('robot_description: cannot parse URDF; showing the footprint', e);
      return;
    }
    this.removeLinks();
    for (const link of links) {
      const group = new THREE.Group();
      for (const v of link.visuals) {
        const visual = new THREE.Group();
        visual.position.set(...v.xyz);
        // URDF rpy: fixed-axis roll, pitch, yaw = Rz(yaw) Ry(pitch) Rx(roll).
        visual.rotation.set(v.rpy[0], v.rpy[1], v.rpy[2], 'ZYX');
        const material = new THREE.MeshStandardMaterial({
          color: v.rgba ? new THREE.Color().setRGB(v.rgba[0], v.rgba[1], v.rgba[2], THREE.SRGBColorSpace)
            : 0x9aa4ad,
          transparent: true, metalness: 0.1, roughness: 0.8,
        });
        material.userData.urdfAlpha = v.rgba ? v.rgba[3] : 1;
        this.materials.push(material);
        this.addGeometry(visual, v.geometry, material);
        group.add(visual);
      }
      this.links.push(group);
      this.placeInFrame(group, link.name);
    }
    this.footprint.visible = false;
    this.forget(this.footprint);
    this.applyOptions();
  }

  private addGeometry(parent: THREE.Group, g: Geometry, material: THREE.Material): void {
    switch (g.kind) {
      case 'box':
        parent.add(new THREE.Mesh(new THREE.BoxGeometry(...g.size), material));
        return;
      case 'cylinder': {
        // three's cylinder runs along y; URDF's along z.
        const m = new THREE.Mesh(new THREE.CylinderGeometry(g.radius, g.radius, g.length, 32), material);
        m.rotation.x = Math.PI / 2;
        parent.add(m);
        return;
      }
      case 'sphere':
        parent.add(new THREE.Mesh(new THREE.SphereGeometry(g.radius, 24, 16), material));
        return;
      case 'mesh': {
        const url = meshUrl(g.filename);
        if (!url || !/\.stl$/i.test(url)) {
          console.warn(`robot model: mesh ${g.filename} not supported (STL only)`);
          return;
        }
        RobotModelDisplay.loadStl(url).then((geometry) => {
          const m = new THREE.Mesh(geometry, material);
          m.scale.set(...g.scale);
          parent.add(m);
        }).catch((e) => {
          // Keep the robot visible: a model missing its bodies shows the disc too.
          console.warn(`robot model: cannot load ${url}`, e);
          this.showFootprint();
        });
      }
    }
  }

  private static loadStl(url: string): Promise<THREE.BufferGeometry> {
    let p = RobotModelDisplay.meshCache.get(url);
    if (!p) {
      p = new STLLoader().loadAsync(url).then((geometry) => {
        geometry.computeVertexNormals();
        return geometry;
      });
      p.catch(() => RobotModelDisplay.meshCache.delete(url)); // retry next time
      RobotModelDisplay.meshCache.set(url, p);
    }
    return p;
  }

  private showFootprint(): void {
    if (!this.footprint.parent) this.placeInFrame(this.footprint, ROBOT_FRAME);
    this.footprint.visible = true;
  }

  private removeLinks(): void {
    for (const l of this.links) this.forget(l);
    for (const m of this.materials) m.dispose();
    this.links.length = 0;
    this.materials.length = 0;
  }

  protected applyOptions(): void {
    const alpha = this.options.alpha ?? 1;
    const disc = (this.footprint.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial;
    disc.opacity = alpha;
    for (const m of this.materials) {
      m.opacity = alpha * (m.userData.urdfAlpha ?? 1);
      m.depthWrite = m.opacity >= 1;
    }
  }

  protected clear(): void {
    // Disabled: drop the model; the latched description rebuilds it.
    this.removeLinks();
    this.description = '';
    this.showFootprint();
  }
}

const MARKER_CUBE = 1;
const MARKER_CUBE_LIST = 6;
const ACTION_DELETE = 2;
const ACTION_DELETEALL = 3;

/** visualization_msgs/MarkerArray: CUBE and CUBE_LIST (the Wi-Fi cells). */
export class MarkerArrayDisplay extends Display {
  private readonly markers = new Map<string, THREE.Object3D>();
  private readonly box = new THREE.BoxGeometry(1, 1, 1);

  protected onMessage(msg: RosMessage): void {
    for (const m of msg.markers) {
      const key = `${m.ns}/${m.id}`;
      if (m.action === ACTION_DELETEALL) {
        this.clear();
        continue;
      }
      this.remove(key);
      if (m.action === ACTION_DELETE) continue;
      const obj = this.build(m);
      if (!obj) continue;
      this.markers.set(key, obj);
      this.placeInFrame(obj, m.header.frame_id);
    }
  }

  private build(m: RosMessage): THREE.Object3D | null {
    if (m.type !== MARKER_CUBE && m.type !== MARKER_CUBE_LIST) return null;
    const points = m.type === MARKER_CUBE ? [{ x: 0, y: 0, z: 0 }] : m.points;
    const colors = m.type === MARKER_CUBE ? [] : m.colors;
    const material = new THREE.MeshBasicMaterial({
      transparent: true, opacity: this.options.alpha ?? 0.5, depthWrite: false,
    });
    const mesh = new THREE.InstancedMesh(this.box, material, Math.max(points.length, 1));
    const scale = new THREE.Vector3(m.scale.x, m.scale.y, m.scale.z);
    const q = new THREE.Quaternion();
    const c = new THREE.Color();
    points.forEach((p: RosMessage, i: number) => {
      mesh.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y, p.z), q, scale));
      const src = colors[i] ?? m.color;
      mesh.setColorAt(i, c.setRGB(src.r, src.g, src.b, THREE.SRGBColorSpace));
    });
    const holder = new THREE.Group();
    const local = new THREE.Group();
    local.matrixAutoUpdate = false;
    poseMatrix(m.pose.position, m.pose.orientation, local.matrix);
    local.add(mesh);
    holder.add(local);
    return holder;
  }

  private remove(key: string): void {
    const obj = this.markers.get(key);
    if (!obj) return;
    obj.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) {
        o.material.dispose();
        o.dispose();
      }
    });
    this.forget(obj);
    this.markers.delete(key);
  }

  protected applyOptions(): void {
    for (const obj of this.markers.values()) {
      obj.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.material.opacity = this.options.alpha ?? 0.5;
      });
    }
  }

  protected clear(): void {
    for (const key of [...this.markers.keys()]) this.remove(key);
  }
}
