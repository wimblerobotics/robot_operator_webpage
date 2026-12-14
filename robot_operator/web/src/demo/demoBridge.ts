// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Demo mode (?demo=1): a stand-in for foxglove_bridge + operator_adapter +
// a robot, all inside the page, so the app can be tried (and photographed
// for the manual) without ROS. It speaks the same small API as
// BridgeClient: topics arrive as already-decoded messages, service calls
// are answered here.
//
// The simulated robot drives with the teleop stick (with the same dead-man
// as the adapter), goes to goals in straight lines, patrols a fixed route,
// docks and undocks, and has a battery, an E-Stop, a lidar, a front camera
// and a small gripper with its own camera. Rules (control lock, what is
// allowed when) follow the adapter's.
//
// For screenshots and tests, window.demo offers a few extra controls, e.g.
// window.demo.otherDeviceTakesControl('iPad').

import { BridgeClient, type LinkState, type MessageHandler, type RosMessage } from '../bridge';
import type { Catalog } from '../catalog';
import demoCatalog from './demoCatalog.json';
import {
  bodyHits, costmap, DOCK, free, HEIGHT, occupancy, occupied, ORIGIN, PATROL_ROUTE, planPath, raycast, RESOLUTION, WIDTH,
} from './world';

const CATALOG = demoCatalog as unknown as Catalog;
const TICK_MS = 50;
const DEADMAN_S = 0.25;
const OWNER_TIMEOUT_S = 10;
const NAV_SPEED = 0.35;
const NAV_TURN = 1.0;
const LASER_BEAMS = 360;
const LASER_MAX = 8;

type Point = { x: number; y: number };

/** Where the dock approach starts: in front of the dock, facing it backwards. */
const DOCK_APPROACH = { x: DOCK.x + 0.6, y: DOCK.y };

// Every drive to a place follows `path`, planned around obstacles by
// planPath (A* on the map), never a straight line through a wall.
type Mode =
  | { kind: 'idle' }
  | { kind: 'goal'; x: number; y: number; yaw: number; path: Point[] }
  | { kind: 'patrol'; index: number; loop: number; loops: number; paused: boolean; path: Point[] | null }
  | { kind: 'dock'; stage: 'approach' | 'back'; path: Point[] }
  | { kind: 'undock'; fromX: number; fromY: number };

interface Joint { position: number; min: number; max: number; target: number | null; speed: number }

function stamp(): { sec: number; nanosec: number } {
  const t = Date.now();
  return { sec: Math.floor(t / 1000), nanosec: (t % 1000) * 1e6 };
}

function header(frame: string): RosMessage {
  return { stamp: stamp(), frame_id: frame };
}

function quat(yaw: number): RosMessage {
  return { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) };
}

function wrap(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function topicOf(id: string): string {
  return CATALOG.displays.find((d) => d.id === id)?.topics[0] ?? `/unused/${id}`;
}

const URDF = `<?xml version="1.0"?>
<robot name="demo_robot">
  <material name="body"><color rgba="0.20 0.45 0.80 1"/></material>
  <material name="dark"><color rgba="0.15 0.15 0.15 1"/></material>
  <material name="light"><color rgba="0.85 0.85 0.85 1"/></material>
  <link name="base_link">
    <visual><origin xyz="0 0 0.16"/><geometry><cylinder radius="0.22" length="0.24"/></geometry><material name="body"/></visual>
    <visual><origin xyz="0.16 0 0.29"/><geometry><box size="0.06 0.16 0.02"/></geometry><material name="light"/></visual>
  </link>
  <link name="laser_link">
    <visual><geometry><cylinder radius="0.05" length="0.05"/></geometry><material name="dark"/></visual>
  </link>
  <link name="camera_link">
    <visual><geometry><box size="0.03 0.10 0.03"/></geometry><material name="dark"/></visual>
  </link>
  <link name="left_wheel"><visual><origin rpy="1.5708 0 0"/><geometry><cylinder radius="0.07" length="0.04"/></geometry><material name="dark"/></visual></link>
  <link name="right_wheel"><visual><origin rpy="1.5708 0 0"/><geometry><cylinder radius="0.07" length="0.04"/></geometry><material name="dark"/></visual></link>
</robot>`;

export class DemoBridge extends BridgeClient {
  private readonly subs = new Map<string, Set<MessageHandler>>();
  private readonly latest = new Map<string, RosMessage>();
  private readonly channels = new Map<number, string>();
  private nextChannel = 1;
  private link: LinkState = 'connecting';

  // Robot
  private x = DOCK.x;
  private y = DOCK.y;
  private yaw = DOCK.yaw;
  private v = 0;
  private w = 0;
  private teleop = { linear: 0, angular: 0, heard: 0, held: false };
  private mode: Mode = { kind: 'idle' };
  private estop = false;
  private battery = 0.82;
  private localized = true;
  private owner: { client_id: string; name: string; heard: number } | null = null;
  private gripperSticks = new Map<string, { x: number; y: number; held: boolean; heard: number }>();
  private readonly joints: Record<string, Joint> = {
    lift: { position: 0.12, min: 0, max: 0.5, target: null, speed: 0.1 },
    wrist: { position: 0, min: -1.5, max: 1.5, target: null, speed: 0.6 },
    claw: { position: 0.3, min: 0, max: 1.2, target: null, speed: 0.4 },
  };
  private tick = 0;
  /** Moves refused because the body would hit an obstacle (for tests). */
  bumps = 0;

  constructor() {
    super('demo:');
    (window as unknown as { demo: unknown }).demo = {
      bridge: this,
      /** Another device takes control (this page becomes a viewer). */
      otherDeviceTakesControl: (name = 'iPad') => {
        this.owner = { client_id: 'other-device', name, heard: Infinity };
        this.zeroTeleop();
        this.publishOwner(name);
      },
      /** Drop the link for `seconds` (what Wi-Fi loss looks like). */
      dropLink: (seconds = 5) => {
        this.setLink('disconnected');
        setTimeout(() => this.setLink('connected'), seconds * 1000);
      },
      setBattery: (fraction: number) => { this.battery = fraction; },
      /** Put the robot somewhere (map frame, degrees). */
      place: (x: number, y: number, yawDeg = 0) => {
        this.x = x; this.y = y; this.yaw = (yawDeg * Math.PI) / 180;
      },
    };
  }

  // ---- BridgeClient API -------------------------------------------------

  override start(): void {
    setTimeout(() => {
      this.setLink('connected');
      this.onServicesChanged?.();
      this.publishStatic();
      this.publishOwner();
      this.publishBehaviors();
      setInterval(() => this.step(), TICK_MS);
    }, 300);
  }

  override get state(): LinkState {
    return this.link;
  }

  override hasTopic(topic: string): boolean {
    return this.latest.has(topic);
  }

  override subscribe(topic: string, handler: MessageHandler): () => void {
    let set = this.subs.get(topic);
    if (!set) this.subs.set(topic, (set = new Set()));
    set.add(handler);
    const last = this.latest.get(topic);
    if (last !== undefined) setTimeout(() => { if (set!.has(handler)) handler(last, topic); }, 0);
    return () => { set!.delete(handler); };
  }

  override hasService(name: string): boolean {
    return name === '/operator/command' || name === CATALOG.estop_service;
  }

  override callService(name: string, request: RosMessage): Promise<RosMessage> {
    if (this.link !== 'connected') return Promise.reject(new Error(`${name} is not available`));
    return new Promise((resolve) => setTimeout(() => {
      if (name === CATALOG.estop_service) {
        this.setEstop(Boolean(request.data));
        resolve({ success: true, message: request.data ? 'E-Stop engaged' : 'E-Stop released' });
        return;
      }
      let args: RosMessage = {};
      try { args = request.args_json ? JSON.parse(request.args_json) : {}; } catch { /* empty */ }
      const [success, message] = this.command(String(request.client_id), String(request.command), args);
      resolve({ success, message });
    }, 60));
  }

  override advertiseClientChannel(topic: string): number {
    const id = this.nextChannel++;
    this.channels.set(id, topic);
    return id;
  }

  override publish(channelId: number, message: RosMessage): boolean {
    if (this.link !== 'connected') return false;
    const topic = this.channels.get(channelId);
    const now = performance.now() / 1000;
    if (this.owner && message.client_id === this.owner.client_id) this.owner.heard = now;
    if (topic === '/operator/teleop' && this.isOwner(message.client_id)) {
      this.teleop = { linear: message.linear, angular: message.angular, heard: now, held: message.held };
    } else if (topic === '/operator/gripper_jog' && this.isOwner(message.client_id)) {
      this.gripperSticks.set(message.stick, { x: message.x, y: message.y, held: message.held, heard: now });
    }
    return true;
  }

  // ---- plumbing ---------------------------------------------------------

  private emit(topic: string, msg: RosMessage): void {
    this.latest.set(topic, msg);
    if (this.link !== 'connected') return;
    for (const h of this.subs.get(topic) ?? []) h(msg, topic);
  }

  private setLink(state: LinkState): void {
    this.link = state;
    this.onLinkState?.(state);
    if (state === 'connected') {
      // Like the bridge: re-deliver the latched topics on reconnect.
      for (const t of ['/operator/catalog', '/operator/control_owner', '/operator/behaviors']) {
        const m = this.latest.get(t);
        if (m) this.emit(t, m);
      }
    } else {
      this.zeroTeleop(); // the adapter's dead-man: a lost link stops the robot
    }
  }

  private isOwner(clientId: string): boolean {
    return Boolean(this.owner && clientId && this.owner.client_id === clientId);
  }

  private zeroTeleop(): void {
    this.teleop = { linear: 0, angular: 0, heard: 0, held: false };
  }

  // ---- adapter commands -------------------------------------------------

  private command(client: string, command: string, args: RosMessage): [boolean, string] {
    const mine = this.isOwner(client);
    const need = (what: string): [boolean, string] => [false, `take control to ${what}`];
    switch (command) {
      case 'ping': return [true, this.owner ? `${this.owner.name} has control` : 'nobody has control'];
      case 'take_control': {
        const previous = this.owner && this.owner.client_id !== client ? this.owner.name : '';
        this.owner = { client_id: client, name: String(args.name ?? 'device').slice(0, 40), heard: performance.now() / 1000 };
        this.zeroTeleop();
        this.publishOwner(previous);
        return [true, previous ? `took control from ${previous}` : 'control taken'];
      }
      case 'release_control':
        if (!mine) return [false, 'you do not have control'];
        this.owner = null;
        this.zeroTeleop();
        this.publishOwner();
        return [true, 'control released'];
      case 'stop': {
        this.zeroTeleop();
        const what = ['teleop'];
        if (this.mode.kind !== 'idle') what.push(this.mode.kind);
        this.endMode();
        return [true, `stopped: ${what.join(', ')}`];
      }
      case 'estop':
        this.setEstop(true);
        return [true, 'E-Stop sent'];
      case 'rearm':
        if (!mine) return need('re-arm');
        this.setEstop(false);
        return [true, 're-arm sent: E-Stop'];
      case 'set_pose':
        if (!mine) return need('set the pose');
        if (!free(Number(args.x), Number(args.y))) return [false, 'that pose is inside an obstacle'];
        this.x = Number(args.x); this.y = Number(args.y); this.yaw = wrap(Number(args.yaw));
        this.localized = true;
        return [true, 'pose estimate sent'];
      case 'set_goal': {
        if (!mine) return need('send a goal');
        const busy = this.busyBehavior();
        if (busy) return [false, `${busy} is running; STOP it first`];
        const path = planPath(this.x, this.y, Number(args.x), Number(args.y));
        if (!path) return [false, 'no path to that goal (blocked or inside an obstacle)'];
        this.endMode();
        this.mode = { kind: 'goal', x: Number(args.x), y: Number(args.y), yaw: Number(args.yaw), path };
        this.emit('/operator/goal', { header: header('map'), pose: { position: { x: args.x, y: args.y, z: 0 }, orientation: quat(Number(args.yaw)) } });
        return [true, 'goal sent'];
      }
      case 'behavior': return this.behaviorCommand(mine, args);
      case 'snapshot': {
        const ids: string[] = args.cameras?.length ? args.cameras : (CATALOG.snapshots?.cameras ?? []).map((c) => c.id);
        const t = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const name = `${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;
        return [true, `saved ${ids.map((i) => `${i}_${name}.jpg`).join(', ')} (demo: nothing is written)`];
      }
      case 'gripper_home':
        if (!mine) return need('home the gripper');
        if (args.joint === 'lift') this.joints.lift.target = 0;
        return [true, 'Lift: homed'];
      case 'gripper_reset':
        if (!mine) return need('reset the gripper');
        return [true, 'done; holding where they are'];
      default: return [false, `unknown command ${command}`];
    }
  }

  private behaviorCommand(mine: boolean, args: RosMessage): [boolean, string] {
    if (!mine) return [false, 'take control first'];
    const id = String(args.id);
    const command = String(args.command ?? 'start');
    const why = this.refusal(id, command);
    if (why) return [false, why];
    if (command === 'pause' || command === 'resume') {
      if (this.mode.kind === 'patrol') this.mode.paused = command === 'pause';
      this.publishBehaviors();
      return [true, command === 'pause' ? 'patrol paused' : 'patrol continues'];
    }
    let dockPath: Point[] | null = null;
    if (id === 'dock') {
      dockPath = planPath(this.x, this.y, DOCK_APPROACH.x, DOCK_APPROACH.y);
      if (!dockPath) return [false, 'no path to the dock'];
    }
    this.endMode();
    if (id === 'patrol') {
      const loops = Math.max(1, Math.min(20, Math.round(Number(args.args?.loops ?? 1))));
      this.mode = { kind: 'patrol', index: 0, loop: 1, loops, paused: false, path: null };
    } else if (id === 'dock') {
      this.mode = { kind: 'dock', stage: 'approach', path: dockPath! };
    } else if (id === 'undock') {
      this.mode = { kind: 'undock', fromX: this.x, fromY: this.y };
    }
    this.publishBehaviors();
    return [true, `${id} started`];
  }

  private docked(): boolean {
    return Math.hypot(this.x - DOCK.x, this.y - DOCK.y) < 0.08 && Math.abs(wrap(this.yaw - DOCK.yaw)) < 0.2;
  }

  private running(id: string): boolean {
    return this.mode.kind === id;
  }

  private busyBehavior(): string {
    return { patrol: 'Patrol', dock: 'Dock', undock: 'Undock' }[this.mode.kind as string] ?? '';
  }

  private refusal(id: string, command: string): string | null {
    const spec = CATALOG.behaviors.find((b) => b.id === id);
    if (!spec) return `unknown behavior ${id}`;
    const paused = this.mode.kind === 'patrol' && this.mode.paused;
    if (command === 'start') {
      if (this.estop) return 'the E-Stop is on';
      if (this.running(id)) return `${spec.name} is already running`;
      const busy = this.busyBehavior();
      if (busy) return `${busy} is running; STOP it first`;
      if (spec.allowed_when === 'docked' && !this.docked()) return 'not docked';
      if (spec.allowed_when === 'undocked' && this.docked()) return 'already docked';
      return null;
    }
    if (!spec.can_pause) return `${spec.name} cannot pause`;
    if (command === 'pause') return !this.running(id) ? `${spec.name} is not running` : paused ? 'already paused' : null;
    if (command === 'resume') return paused ? null : `${spec.name} is not paused`;
    return `unknown command ${command}`;
  }

  private endMode(): void {
    if (this.mode.kind === 'goal') this.emit('/operator/goal', { header: header(''), pose: { position: { x: 0, y: 0, z: 0 }, orientation: quat(0) } });
    this.mode = { kind: 'idle' };
    this.emit(topicOf('plan'), { header: header('map'), poses: [] });
    this.publishBehaviors();
  }

  private setEstop(on: boolean): void {
    this.estop = on;
    if (on) {
      this.zeroTeleop();
      this.endMode();
    }
    this.emit(CATALOG.status.estop_state_topic ?? '/estop/state', { data: on });
    this.publishBehaviors();
  }

  // ---- publishing -------------------------------------------------------

  private publishOwner(previous = ''): void {
    const o = this.owner;
    this.emit('/operator/control_owner', { data: JSON.stringify(o ? { client_id: o.client_id, name: o.name, ...(previous ? { previous } : {}) } : {}) });
  }

  private publishBehaviors(): void {
    const patrolState = this.mode.kind === 'patrol'
      ? (this.mode.paused ? 'paused' : `loop ${this.mode.loop} of ${this.mode.loops}`) : 'idle';
    this.emit('/patrol/state', { data: patrolState });
    const behaviors: Record<string, RosMessage> = {};
    for (const b of CATALOG.behaviors) {
      const running = this.running(b.id);
      const paused = b.id === 'patrol' && this.mode.kind === 'patrol' && this.mode.paused;
      behaviors[b.id] = {
        state: b.id === 'patrol' ? patrolState : running ? 'running' : null,
        running, paused,
        allowed: Object.fromEntries((['start', 'pause', 'resume'] as const).map((c) => [c, this.refusal(b.id, c) === null])),
      };
    }
    const summary = { behaviors, docked: this.docked() };
    const text = JSON.stringify(summary);
    if (this.latest.get('/operator/behaviors')?.data !== text) this.emit('/operator/behaviors', { data: text });
    this.emit('/dock/charging', { data: this.docked() });
  }

  private publishStatic(): void {
    this.emit('/operator/catalog', { data: JSON.stringify(CATALOG) });
    this.emit(topicOf('robot_model'), { data: URDF });
    const info = (data: Int8Array) => ({
      header: header('map'),
      info: { resolution: RESOLUTION, width: WIDTH, height: HEIGHT, origin: { position: { x: ORIGIN.x, y: ORIGIN.y, z: 0 }, orientation: quat(0) } },
      data,
    });
    this.emit(topicOf('map'), info(occupancy()));
    this.emit(topicOf('global_costmap'), info(costmap()));
    const tf = (parent: string, child: string, x: number, y: number, z: number, yaw = 0) => ({
      header: header(parent), child_frame_id: child,
      transform: { translation: { x, y, z }, rotation: quat(yaw) },
    });
    this.emit('/tf_static', {
      transforms: [
        tf('base_link', 'laser_link', 0.05, 0, 0.31),
        tf('base_link', 'camera_link', 0.2, 0, 0.26),
        tf('base_link', 'left_wheel', 0, 0.2, 0.07),
        tf('base_link', 'right_wheel', 0, -0.2, 0.07),
      ],
    });
    this.emit(CATALOG.status.estop_state_topic ?? '/estop/state', { data: false });
    this.emit('/mode', { data: 'demo' });
  }

  // ---- simulation -------------------------------------------------------

  private step(): void {
    this.tick++;
    const dt = TICK_MS / 1000;
    const now = performance.now() / 1000;
    if (this.owner && Number.isFinite(this.owner.heard) && now - this.owner.heard > OWNER_TIMEOUT_S) {
      this.owner = null; // the controlling page went quiet
      this.zeroTeleop();
      this.publishOwner();
    }
    this.drive(dt, now);
    this.stepGripper(dt, now);
    this.battery = this.docked()
      ? Math.min(1, this.battery + dt * 0.002)
      : Math.max(0.05, this.battery - dt * (0.00005 + 0.0003 * Math.abs(this.v)));

    const odomYaw = 0.03;
    this.emit('/tf', {
      transforms: [
        { header: header('map'), child_frame_id: 'odom', transform: { translation: { x: 0.1, y: -0.05, z: 0 }, rotation: quat(odomYaw) } },
        {
          header: header('odom'), child_frame_id: 'base_link',
          transform: {
            translation: {
              x: Math.cos(-odomYaw) * (this.x - 0.1) - Math.sin(-odomYaw) * (this.y + 0.05),
              y: Math.sin(-odomYaw) * (this.x - 0.1) + Math.cos(-odomYaw) * (this.y + 0.05), z: 0,
            },
            rotation: quat(this.yaw - odomYaw),
          },
        },
      ],
    });
    if (this.tick % 4 === 0) this.publishScan();
    if (this.tick % 10 === 0) {
      const pose = { position: { x: this.x, y: this.y, z: 0 }, orientation: quat(this.yaw) };
      const cov = new Array(36).fill(0);
      cov[0] = cov[7] = 0.01; cov[35] = 0.005;
      this.emit(topicOf('robot_pose'), { header: header('map'), pose: { pose, covariance: cov } });
      this.emit(topicOf('odom'), { header: header('map'), child_frame_id: 'base_link', pose: { pose, covariance: cov } });
      this.emit(CATALOG.status.battery_topic ?? '/battery_state', {
        header: header('base_link'), voltage: 24 + 4 * this.battery, current: this.docked() ? 3.5 : -(1.2 + 4 * Math.abs(this.v)),
        percentage: this.battery, power_supply_status: this.docked() ? 1 : 2,
      });
      this.emit('/localization/ok', { data: this.localized });
      this.publishPlan();
      this.publishBehaviors();
      this.publishGripper();
    }
    if (this.tick % 4 === 2) void this.publishCameras();
  }

  private drive(dt: number, now: number): void {
    let v = 0;
    let w = 0;
    if (!this.estop) {
      if (this.teleop.held && now - this.teleop.heard < DEADMAN_S) {
        const caps = CATALOG.teleop;
        v = Math.max(-caps.max_linear_mps, Math.min(caps.max_linear_mps, this.teleop.linear));
        w = Math.max(-caps.max_angular_rps, Math.min(caps.max_angular_rps, this.teleop.angular));
        if (this.mode.kind !== 'idle') this.endMode(); // driving by hand takes over
      } else {
        [v, w] = this.autopilot();
      }
    }
    // Gentle acceleration, as a real base.
    const ease = (cur: number, want: number, rate: number) => cur + Math.max(-rate * dt, Math.min(rate * dt, want - cur));
    this.v = ease(this.v, v, 1.0);
    this.w = ease(this.w, w, 3.0);
    const nx = this.x + Math.cos(this.yaw) * this.v * dt;
    const ny = this.y + Math.sin(this.yaw) * this.v * dt;
    // Never into an obstacle. A robot already touching one (put there with
    // Set pose) may only move so that it touches no more.
    if (free(nx, ny) || (!occupied(nx, ny) && bodyHits(nx, ny) <= bodyHits(this.x, this.y))) {
      this.x = nx;
      this.y = ny;
    } else {
      this.v = 0; // bumped into something
      this.bumps++;
    }
    this.yaw = wrap(this.yaw + this.w * dt);
  }

  /** Where the current behavior or goal wants to drive: (v, w). */
  private autopilot(): [number, number] {
    const m = this.mode;
    if (m.kind === 'goal') {
      const r = this.follow(m.path, m.yaw);
      if (r === 'arrived') this.endMode();
      return r === 'arrived' ? [0, 0] : r;
    }
    if (m.kind === 'patrol') {
      if (m.paused) return [0, 0];
      const p = PATROL_ROUTE[m.index];
      m.path ??= planPath(this.x, this.y, p.x, p.y) ?? []; // no way: skip the waypoint
      const r = this.follow(m.path, null);
      if (r !== 'arrived') return r;
      m.path = null;
      m.index++;
      if (m.index >= PATROL_ROUTE.length) {
        m.index = 0;
        m.loop++;
        if (m.loop > m.loops) {
          this.endMode();
          this.emit('/patrol/state', { data: 'done' });
        }
      }
      return [0, 0];
    }
    if (m.kind === 'dock') {
      if (m.stage === 'approach') {
        const r = this.follow(m.path, DOCK.yaw);
        if (r === 'arrived') m.stage = 'back';
        return r === 'arrived' ? [0, 0] : r;
      }
      if (this.x - DOCK.x <= 0.01) {
        this.endMode();
        return [0, 0];
      }
      return [-0.1, 2 * wrap(DOCK.yaw - this.yaw)];
    }
    if (m.kind === 'undock') {
      if (Math.hypot(this.x - m.fromX, this.y - m.fromY) >= 0.6) {
        this.endMode();
        return [0, 0];
      }
      return [0.15, 0];
    }
    return [0, 0];
  }

  /** Drive along `path` (consumed as reached), then turn to `yaw` (null: any). */
  private follow(path: Point[], yaw: number | null): [number, number] | 'arrived' {
    while (path.length) {
      const last = path.length === 1;
      const r = this.seek(path[0].x, path[0].y, last ? yaw : null);
      if (r !== 'arrived') return r;
      if (last) break;
      path.shift();
    }
    path.length = 0;
    return 'arrived';
  }

  /** Turn toward (x, y), drive there, then turn to `yaw` (null: any heading). */
  private seek(x: number, y: number, yaw: number | null): [number, number] | 'arrived' {
    const dx = x - this.x;
    const dy = y - this.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.06) {
      const err = wrap(Math.atan2(dy, dx) - this.yaw);
      const w = Math.max(-NAV_TURN, Math.min(NAV_TURN, 2.5 * err));
      // Turn on the spot unless nearly lined up, to stay on the planned line.
      const v = Math.abs(err) > 0.3 ? 0 : Math.min(NAV_SPEED, 0.8 * dist) * Math.cos(err);
      return [v, w];
    }
    if (yaw === null) return 'arrived';
    const err = wrap(yaw - this.yaw);
    if (Math.abs(err) < 0.04) return 'arrived';
    return [0, Math.max(-NAV_TURN, Math.min(NAV_TURN, 2.5 * err))];
  }

  private publishPlan(): void {
    const m = this.mode;
    let target: Point[] = [];
    if (m.kind === 'goal') target = m.path;
    else if (m.kind === 'patrol') target = m.path ?? [];
    else if (m.kind === 'dock') target = m.stage === 'approach' ? [...m.path, DOCK] : [DOCK];
    const points = [{ x: this.x, y: this.y }, ...target];
    const poses: RosMessage[] = [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.1));
      for (let k = 0; k <= n; k++) {
        poses.push({ header: header('map'), pose: { position: { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, z: 0 }, orientation: quat(0) } });
      }
    }
    this.emit(topicOf('plan'), { header: header('map'), poses: target.length ? poses : [] });
  }

  private publishScan(): void {
    const lx = this.x + Math.cos(this.yaw) * 0.05;
    const ly = this.y + Math.sin(this.yaw) * 0.05;
    const ranges = new Float32Array(LASER_BEAMS);
    const inc = (2 * Math.PI) / LASER_BEAMS;
    for (let i = 0; i < LASER_BEAMS; i++) {
      const r = raycast(lx, ly, this.yaw - Math.PI + i * inc, LASER_MAX);
      ranges[i] = r >= LASER_MAX ? Infinity : r + (Math.random() - 0.5) * 0.02;
    }
    this.emit(topicOf('scan'), {
      header: header('laser_link'), angle_min: -Math.PI, angle_max: Math.PI - inc, angle_increment: inc,
      time_increment: 0, scan_time: 0.2, range_min: 0.1, range_max: LASER_MAX, ranges, intensities: [],
    });
  }

  // ---- gripper ----------------------------------------------------------

  private stepGripper(dt: number, now: number): void {
    const sticks = CATALOG.gripper?.sticks ?? [];
    const demand: Record<string, number> = {};
    for (const s of sticks) {
      const st = this.gripperSticks.get(s.id);
      const live = st && st.held && now - st.heard < DEADMAN_S && !this.estop;
      if (s.x) demand[s.x.joint] = live ? s.x.sign * st!.x : 0;
      if (s.y) demand[s.y.joint] = live ? s.y.sign * st!.y : 0;
    }
    for (const [id, j] of Object.entries(this.joints)) {
      const d = demand[id] ?? 0;
      if (Math.abs(d) > 0.15) j.target = null;
      const speed = j.target !== null
        ? Math.sign(j.target - j.position) * Math.min(j.speed, Math.abs(j.target - j.position) / dt)
        : d * j.speed;
      j.position = Math.max(j.min, Math.min(j.max, j.position + speed * dt));
    }
  }

  private publishGripper(): void {
    const joints: Record<string, RosMessage> = {};
    const effort: Record<string, number> = { lift: 0.4, wrist: 0.05, claw: this.joints.claw.position < 0.25 ? 0.14 : 0.03 };
    for (const [id, j] of Object.entries(this.joints)) {
      joints[id] = {
        position: j.position, ready: !this.estop, reason: this.estop ? 'E-Stop' : '', moving: false,
        effort: effort[id], effort_limit: null,
      };
    }
    this.emit('/operator/gripper', { data: JSON.stringify({ joints }) });
  }

  // ---- cameras ----------------------------------------------------------

  private canvas?: HTMLCanvasElement;

  private async publishCameras(): Promise<void> {
    for (const d of CATALOG.displays.filter((e) => e.section === 'images')) {
      if (!this.subs.get(d.topics[0])?.size) continue; // nobody watches: no work
      const gripper = d.device === CATALOG.gripper?.camera_device;
      const data = await this.renderCamera(gripper);
      if (data) this.emit(d.topics[0], { header: header('camera_link'), format: 'jpeg', data });
    }
  }

  private async renderCamera(gripper: boolean): Promise<Uint8Array | null> {
    const w = 320;
    const h = 240;
    this.canvas ??= Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = this.canvas.getContext('2d');
    if (!g) return null;
    if (gripper) this.drawGripperView(g, w, h);
    else this.drawFrontView(g, w, h);
    g.fillStyle = 'rgba(0,0,0,0.5)';
    g.fillRect(0, h - 18, w, 18);
    g.fillStyle = '#fff';
    g.font = '12px sans-serif';
    g.fillText(`${gripper ? 'gripper' : 'front'} camera · demo · ${new Date().toLocaleTimeString()}`, 6, h - 5);
    const blob = await new Promise<Blob | null>((r) => this.canvas!.toBlob(r, 'image/jpeg', 0.7));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  }

  /** A ray-cast view of the flat from the robot's front camera. */
  private drawFrontView(g: CanvasRenderingContext2D, w: number, h: number): void {
    const sky = g.createLinearGradient(0, 0, 0, h / 2);
    sky.addColorStop(0, '#d9d4c7'); sky.addColorStop(1, '#bdb6a6');
    g.fillStyle = sky; g.fillRect(0, 0, w, h / 2);
    const floor = g.createLinearGradient(0, h / 2, 0, h);
    floor.addColorStop(0, '#8a7458'); floor.addColorStop(1, '#5e4b36');
    g.fillStyle = floor; g.fillRect(0, h / 2, w, h / 2);
    const fov = (70 * Math.PI) / 180;
    for (let c = 0; c < w; c += 2) {
      const a = this.yaw + fov / 2 - (c / w) * fov;
      const d = Math.max(0.05, raycast(this.x, this.y, a, 12) * Math.cos(a - this.yaw));
      const wall = Math.min(h, (h * 0.9) / d);
      const shade = Math.max(40, 230 - d * 22);
      g.fillStyle = `rgb(${shade}, ${shade * 0.97}, ${shade * 0.9})`;
      g.fillRect(c, h / 2 - wall / 2, 2, wall);
    }
  }

  /** The claw from above: two jaws whose gap follows the claw joint. */
  private drawGripperView(g: CanvasRenderingContext2D, w: number, h: number): void {
    g.fillStyle = '#6b5a45'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#c33'; g.beginPath(); g.arc(w / 2, h * 0.45, 34, 0, 2 * Math.PI); g.fill(); // a can
    g.fillStyle = '#eee'; g.font = '11px sans-serif'; g.fillText('can', w / 2 - 9, h * 0.45 + 4);
    const gap = 20 + this.joints.claw.position * 90;
    g.save();
    g.translate(w / 2, h);
    g.rotate(this.joints.wrist.position * 0.5);
    g.fillStyle = '#333';
    g.fillRect(-gap - 22, -150, 22, 150);
    g.fillRect(gap, -150, 22, 150);
    g.restore();
  }
}
