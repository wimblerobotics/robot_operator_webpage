// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Gripper sticks: the sticks from the config's gripper section (each drives
// up to two joints), each joint's position, readiness and effort (coloured
// when the load is unexpected), and Home / Reset buttons where configured.
//
// Safety lives on the robot: operator_adapter moves only for the client with
// control, turns each held stick into short goals that lead the measured
// position by a few centimetres, and stops a joint on release, after 250 ms
// without stick messages, on STOP and on E-Stop. This file only has to keep
// sending while a finger is down and stop sending when the page is hidden.

import type { BridgeClient, RosMessage } from '../bridge';
import type { Catalog, GripperJoint, GripperReset, GripperStick } from '../catalog';
import type { ControlPanel } from './control';
import { ask, el, toast } from './dom';

const JOG_TOPIC = '/operator/gripper_jog';
const JOG_SCHEMA = 'robot_operator_interfaces/msg/OperatorJog';
const JOG_DEF = 'string client_id\nstring stick\nfloat32 x\nfloat32 y\nbool held\n';
const STATUS_TOPIC = '/operator/gripper';
const SEND_PERIOD_MS = 50; // 20 Hz; the adapter's dead-man is 250 ms
const IDLE_EVERY = 4;      // viewers send an idle message at 5 Hz
const NEEDS_CONFIRM = '\u0000confirm'; // blockedReason: ask first, no toast
const HOME_TIMEOUT_MS = 150000; // a slow home can take over a minute
const KEY_OPEN = 'robotOperator.gripperOpen';

interface JointStatus {
  position: number | null;
  ready: boolean;
  reason: string;
  moving: boolean;
  nudge?: boolean;
  effort?: number | null;
  effort_limit?: number | null;
}

type Strain = '' | 'warn' | 'bad';

class Stick {
  readonly element: HTMLElement;
  x = 0;
  y = 0;
  held = false;
  private pointer = -1;
  private readonly pad: HTMLElement;
  private readonly knob: HTMLElement;
  readonly note: HTMLElement;

  constructor(readonly spec: GripperStick, joints: Map<string, GripperJoint>,
    private readonly blocked: (stick: Stick) => string) {
    // Side labels are the direction only: "Wrist clockwise" wrapped and was
    // clipped at the panel edge; the heading names the joints.
    const label = (axis: GripperStick['x'], positive: boolean, short = false) => {
      const j = axis ? joints.get(axis.joint) : undefined;
      if (!j || !axis) return '';
      const dir = (axis.sign > 0) === positive ? j.plus : j.minus;
      return short ? dir : `${j.name} ${dir}`;
    };
    this.knob = el('div', { class: 'knob' });
    this.note = el('span', { class: 'pad-note' });
    this.pad = el('div', { class: 'stick small', 'aria-label': spec.name },
      el('span', { class: 'lbl top' }, label(spec.y, true)),
      el('span', { class: 'lbl bottom' }, label(spec.y, false)),
      el('span', { class: 'lbl left' }, label(spec.x, false, true)),
      el('span', { class: 'lbl right' }, label(spec.x, true, true)),
      this.knob, this.note);
    this.element = el('div', { class: 'gripper-stick' }, el('h3', {}, spec.name), this.pad);

    // Pointer capture keeps the drag when the finger leaves the pad.
    this.pad.addEventListener('pointerdown', (e) => {
      const why = this.blocked(this);
      if (why) {
        if (why !== NEEDS_CONFIRM) toast(why);
        return;
      }
      this.pad.setPointerCapture(e.pointerId);
      this.pointer = e.pointerId;
      this.held = true;
      this.move(e);
    });
    this.pad.addEventListener('pointermove', (e) => {
      if (!this.held) return;
      // A mouse move with no button down means the release was missed:
      // stop instead of following the mouse.
      if (e.pointerType === 'mouse' && e.buttons === 0) this.release();
      else this.move(e);
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.pad.addEventListener(ev, () => this.release());
    }
    // A release of this stick's pointer anywhere in the page also ends the
    // drag (another finger on the other stick does not).
    window.addEventListener('pointerup', (e) => {
      if (this.held && e.pointerId === this.pointer) this.release();
    });
  }

  private move(e: PointerEvent): void {
    const r = this.pad.getBoundingClientRect();
    const radius = r.width / 2;
    let x = (e.clientX - r.left - radius) / radius;
    let y = (e.clientY - r.top - radius) / radius;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    this.x = x;
    this.y = -y; // screen up is positive
    this.knob.style.transform = `translate(${x * radius * 0.75}px, ${y * radius * 0.75}px)`;
  }

  release(): void {
    this.x = 0;
    this.y = 0;
    this.held = false;
    this.knob.style.transform = '';
  }

  setEnabled(on: boolean): void {
    this.pad.classList.toggle('disabled', !on);
  }

  /** Colour the pad when one of its joints meets an unexpected load. */
  setStrain(strain: Strain): void {
    this.pad.classList.toggle('strain-warn', strain === 'warn');
    this.pad.classList.toggle('strain-bad', strain === 'bad');
  }

  setNudge(on: boolean): void {
    this.pad.classList.toggle('nudge', on);
  }
}

export class GripperPanel {
  readonly section: HTMLElement;
  private readonly body: HTMLElement;
  private readonly readouts: HTMLElement;
  private readonly homeButtons: HTMLElement;
  private readonly resetButtons: [HTMLButtonElement, GripperReset][] = [];
  private sticks: Stick[] = [];
  private joints = new Map<string, GripperJoint>();
  private status: Record<string, JointStatus> = {};
  private channel = -1;
  private sendCount = 0;
  private readonly sentHeld = new Set<string>(); // sticks last sent as held
  private collapsed = localStorage.getItem(KEY_OPEN) !== 'true'; // closed until opened
  private nudgeConfirmed = false;
  /** Told when the sticks are shown or hidden (the camera view follows). */
  readonly openListeners: ((open: boolean) => void)[] = [];
  private asking = false;

  constructor(private readonly control: ControlPanel, private readonly bridge: BridgeClient) {
    const toggle = el('button', { class: 'icon', 'aria-label': 'Show or hide the gripper' },
      this.collapsed ? '▸' : '▾');
    this.readouts = el('div', { class: 'gripper-readouts' });
    this.homeButtons = el('div', { class: 'control-buttons' });
    this.body = el('div', { class: 'gripper-body' });
    this.section = el('section', { class: 'panel-section control gripper', hidden: '' },
      el('header', {}, el('h2', {}, 'Gripper'), toggle),
      this.body);
    this.body.hidden = this.collapsed;
    toggle.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.body.hidden = this.collapsed;
      toggle.textContent = this.collapsed ? '▸' : '▾';
      localStorage.setItem(KEY_OPEN, String(!this.collapsed));
      if (this.collapsed) this.releaseAll();
      this.notifyOpen();
    });
    control.ownerListeners.push((mine) => {
      if (!mine) this.releaseAll();
      this.render();
    });
  }

  /** Whether the sticks are on screen. */
  get open(): boolean {
    return !this.section.hidden && !this.collapsed;
  }

  private notifyOpen(): void {
    for (const listener of this.openListeners) listener(this.open);
  }

  /** Build the sticks from the catalog's gripper section (hidden if none). */
  setCatalog(catalog: Catalog): void {
    const g = catalog.gripper;
    if (!g || !g.sticks.length) return;
    this.joints = new Map(g.joints.map((j) => [j.id, j]));
    this.sticks = g.sticks.map((s) => new Stick(s, this.joints, (st) => this.blockedReason(st)));
    for (const j of this.joints.values()) {
      if (!j.homeable) continue;
      const b = el('button', { class: 'home', title: `Home the ${j.name.toLowerCase()} (it moves)` },
        `Home ${j.name.toLowerCase()}`);
      b.addEventListener('click', () => void this.home(j));
      this.homeButtons.append(b);
    }
    for (const r of g.resets ?? []) {
      const b = el('button', { class: 'reset', title: `${r.name}: after a fault, torque on `
        + 'holding where they are' }, r.name);
      b.addEventListener('click', () => void this.reset(r));
      this.homeButtons.append(b);
      this.resetButtons.push([b, r]);
    }
    this.body.append(
      el('div', { class: 'gripper-sticks' }, ...this.sticks.map((s) => s.element)),
      this.readouts, this.homeButtons,
      el('p', { class: 'muted hint' }, 'Hold a stick to move; let go to stop. Speed follows '
        + 'how far you push. The bar after each value is its effort: amber or red is an '
        + 'unexpected load: let go.'));
    this.section.hidden = false;
    this.notifyOpen();

    const b = this.bridge;
    this.channel = b.advertiseClientChannel(JOG_TOPIC, JOG_SCHEMA, JOG_DEF);
    b.subscribe(STATUS_TOPIC, (m: RosMessage) => {
      try { this.status = JSON.parse(m.data).joints ?? {}; } catch { /* keep */ }
      this.render();
    });
    window.addEventListener('blur', () => this.releaseAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.releaseAll();
        this.send(); // one "released" before going quiet
      }
    });
    setInterval(() => { if (!document.hidden) this.send(); }, SEND_PERIOD_MS);
    this.render();
  }

  private releaseAll(): void {
    for (const s of this.sticks) s.release();
  }

  private send(): void {
    // With control this is the dead-man heartbeat for every stick. Viewers
    // send an idle one now and then (ignored by the adapter) so the bridge's
    // ROS publisher is already matched when they take control.
    if (this.channel < 0 || !this.sticks.length) return;
    this.sendCount++;
    const client_id = this.control.clientId;
    if (!this.control.haveControl || this.collapsed) {
      this.sentHeld.clear(); // silence: the adapter's dead-man stops them
      if (this.sendCount % IDLE_EVERY === 0) {
        this.bridge.publish(this.channel, { client_id, stick: this.sticks[0].spec.id, x: 0, y: 0, held: false });
      }
      return;
    }
    // Only a held stick needs the 20 Hz dead-man; a release is sent once
    // (the adapter's 250 ms dead-man covers a lost one). Nothing held: the
    // idle message as for viewers, not 20 Hz per stick.
    let sent = false;
    for (const s of this.sticks) {
      if (s.held || this.sentHeld.has(s.spec.id)) {
        this.bridge.publish(this.channel, { client_id, stick: s.spec.id, x: s.x, y: s.y, held: s.held });
        sent = true;
        if (s.held) this.sentHeld.add(s.spec.id);
        else this.sentHeld.delete(s.spec.id);
      }
    }
    if (!sent && this.sendCount % IDLE_EVERY === 0) {
      this.bridge.publish(this.channel, { client_id, stick: this.sticks[0].spec.id, x: 0, y: 0, held: false });
    }
  }

  private async home(j: GripperJoint): Promise<void> {
    if (!this.control.haveControl) {
      toast('Take control first.');
      return;
    }
    const question = `Home the ${j.name.toLowerCase()}? It moves to its home position.`;
    if (!await ask(question, 'Home')) return;
    toast(`Homing the ${j.name.toLowerCase()}…`);
    const ok = await this.control.command('gripper_home', { joint: j.id }, false, HOME_TIMEOUT_MS);
    if (ok) toast(`${j.name} homed.`);
  }

  private async reset(r: GripperReset): Promise<void> {
    if (!this.control.haveControl) {
      toast('Take control first.');
      return;
    }
    const names = r.joints.map((j) => this.joints.get(j)?.name.toLowerCase() ?? j).join(' and ');
    if (!await ask(`${r.name}? The ${names} turn torque on and hold where they are.`, 'Reset')) return;
    const result = await this.control.commandResult('gripper_reset', { reset: r.id }, 15000);
    if (result) toast(result.message, result.success ? 3000 : 8000);
  }

  private strain(j: GripperJoint | undefined, s: JointStatus | undefined): Strain {
    if (!j || s?.effort == null) return '';
    const limit = s.effort_limit ?? null;
    if (limit && s.effort >= 0.9 * limit) return 'bad';
    if (j.effort_warn != null && s.effort >= j.effort_warn) return 'warn';
    return '';
  }

  /** A small bar: effort as a fraction of where the driver stops it. */
  private effortBar(j: GripperJoint, s: JointStatus | undefined): HTMLElement {
    if (s?.effort == null) return el('span', { class: 'effort none' });
    const limit = s.effort_limit || j.effort_warn || 1;
    const fill = el('span', { class: 'fill' });
    fill.style.width = `${Math.min(100, (100 * s.effort) / limit).toFixed(0)}%`;
    const text = j.effort_units === 'A' ? `${s.effort.toFixed(2)} A of ${limit.toFixed(1)} A`
      : `load ${(100 * s.effort).toFixed(0)} % (stops near ${(100 * limit).toFixed(0)} %)`;
    return el('span', { class: `effort ${this.strain(j, s)}`, title: text }, fill);
  }

  private format(j: GripperJoint, value: number): string {
    if (j.units === 'rad') return `${(value * 180 / Math.PI).toFixed(0)}°`;
    if (j.units === 'm') return `${(value * 100).toFixed(1)} cm`;
    return value.toFixed(2);
  }

  /** Why a stick cannot move now ('' if it can), e.g. "Wrist: no recent data". */
  private blockedReason(stick: Stick): string {
    if (!this.control.haveControl) return 'Take control first.';
    const axes = [stick.spec.x, stick.spec.y].filter((a) => a) as { joint: string }[];
    // A press during a home interrupts it, so a homing joint counts.
    if (axes.some((a) => this.status[a.joint]?.ready
      || this.status[a.joint]?.reason === 'homing')) return '';
    if (axes.some((a) => this.status[a.joint]?.nudge)) {
      if (this.nudgeConfirmed) return '';
      if (!this.asking) {
        this.asking = true;
        void ask('Not homed: the stick nudges slowly with no travel limits; the effort bar '
          + 'shows a snag. Continue?', 'Nudge').then((ok) => {
          this.asking = false;
          this.nudgeConfirmed = ok;
          if (ok) toast('Press the stick again to nudge.');
        });
      }
      return NEEDS_CONFIRM;
    }
    return axes.map((a) => `${this.joints.get(a.joint)?.name ?? a.joint}: `
      + `${this.status[a.joint]?.reason || 'no data'}`).join('; ');
  }

  private render(): void {
    if (!this.sticks.length) return;
    const mine = this.control.haveControl;
    this.readouts.replaceChildren(...[...this.joints.values()].map((j) => {
      const s = this.status[j.id];
      const value = s?.position == null ? '—'
        : (s.nudge ? '≈' : '') + this.format(j, s.position);
      const state = !s ? 'no data' : s.nudge ? `${s.reason} · nudge`
        : s.reason ? s.reason : s.moving ? 'moving' : 'ready';
      return el('div', { class: `readout${s?.ready ? '' : ' not-ready'}` },
        el('span', { class: 'name' }, j.name), el('span', { class: 'value' }, value),
        this.effortBar(j, s), el('span', { class: 'state muted' }, state));
    }));
    for (const stick of this.sticks) {
      const axes = [stick.spec.x, stick.spec.y].filter((a) => a) as { joint: string }[];
      const ready = axes.filter((a) => this.status[a.joint]?.ready);
      const nudge = axes.filter((a) => this.status[a.joint]?.nudge);
      stick.setEnabled(mine && ready.length + nudge.length > 0);
      stick.setNudge(nudge.length > 0);
      stick.note.textContent = !mine ? 'Take control'
        : nudge.length ? 'Nudge (not homed)' : ready.length ? '' : 'Not ready';
      const strains = axes.map((a) => this.strain(this.joints.get(a.joint), this.status[a.joint]));
      stick.setStrain(strains.includes('bad') ? 'bad' : strains.includes('warn') ? 'warn' : '');
    }
    for (const b of this.homeButtons.querySelectorAll('button')) b.disabled = !mine;
    // Highlight a reset when its joints have gone quiet (a driver fault).
    for (const [b, r] of this.resetButtons) {
      b.classList.toggle('needed', r.joints.some((j) => !this.status[j]?.ready));
    }
  }
}
