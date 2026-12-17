// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// E-Stop and STOP in the title bar (every window), and in the right panel
// the control lock, the teleop stick with speed sliders, and arrow/WASD keys.
//
// Safety lives on the robot: operator_adapter only drives for the client
// holding control, stops within 300 ms after the stick messages stop, and
// drops control after owner_timeout_s of silence. This file only has to keep
// sending while a finger is down and stop sending when the page is hidden.

import type { BridgeClient, RosMessage } from '../bridge';
import type { Catalog } from '../catalog';
import { ask, el, toast } from './dom';

const TELEOP_TOPIC = '/operator/teleop';
const TELEOP_SCHEMA = 'robot_operator_interfaces/msg/OperatorTeleop';
const TELEOP_DEF = 'string client_id\nfloat32 linear\nfloat32 angular\nbool held\n';
const COMMAND_SERVICE = '/operator/command';
const SEND_PERIOD_MS = 50; // 20 Hz; the adapter's dead-man is 300 ms
const IDLE_EVERY = 4;      // viewers send an idle heartbeat at 5 Hz
const ESTOP_TIMEOUT_MS = 8000;
const KEY_SPEEDS = 'robotOperator.speeds';
const KEY_NAME = 'robotOperator.deviceName';

function newClientId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function deviceName(): string {
  const saved = localStorage.getItem(KEY_NAME);
  if (saved) return saved;
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; touch points tell them apart.
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Macintosh/.test(ua)) return 'Mac';
  return 'Browser';
}

/** Soft center: fine control near the middle, full speed at the edge. */
function expo(v: number): number {
  return 0.4 * v + 0.6 * v * v * v;
}

export class ControlPanel {
  readonly titleButtons: HTMLElement;
  readonly section: HTMLElement;
  /** Called with a short status-strip text when control changes. */
  onControlText?: (text: string) => void;
  /** Called whenever control may have changed hands. */
  onOwnerChange?: (mine: boolean) => void;
  /** More owner-change listeners (the gripper panel). */
  readonly ownerListeners: ((mine: boolean) => void)[] = [];

  readonly clientId = newClientId();
  private stickPointer = -1;
  readonly deviceName = deviceName();
  private teleopChannel = -1;
  private owner: { client_id?: string; name?: string } = {};
  private estopOn = false;
  /** The robot's E-Stop service (config safety.estop_service), if any. */
  private estopService: string | null = null;
  private canRearm = false;
  private stick = { x: 0, y: 0, held: false };
  private readonly keys = new Set<string>();
  private maxLinear = 0.4;
  private maxAngular = 1.0;
  private linearCap = 0.2;
  private angularCap = 0.6;
  private sendCount = 0;

  private readonly estopButton: HTMLButtonElement;
  private readonly stopButton: HTMLButtonElement;
  private readonly ownerText: HTMLElement;
  private readonly takeButton: HTMLButtonElement;
  private readonly rearmButton: HTMLButtonElement;
  private readonly pad: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly padNote: HTMLElement;
  private readonly linearSlider: HTMLInputElement;
  private readonly angularSlider: HTMLInputElement;
  private readonly linearLabel: HTMLElement;
  private readonly angularLabel: HTMLElement;

  constructor(private readonly bridge: BridgeClient) {
    // DISARM while the drives can move, ARM while the E-Stop holds them (when
    // the config gives its state topic): the label says what a click does.
    this.estopButton = el('button', { class: 'estop', title: 'Disarm: drives stop and stay off until armed' }, 'DISARM');
    this.stopButton = el('button', { class: 'stop', title: 'Stop driving, cancel goals and behaviors (Esc)' }, 'STOP');
    this.titleButtons = el('div', { class: 'safety-buttons' }, this.stopButton, this.estopButton);

    this.ownerText = el('p', { class: 'owner muted' }, 'Nobody has control.');
    this.takeButton = el('button', { class: 'take' }, 'Take control');
    this.rearmButton = el('button', { class: 'rearm', hidden: '' }, 'Arm drives…');
    this.knob = el('div', { class: 'knob' });
    this.padNote = el('span', { class: 'pad-note' }, 'Take control to drive');
    this.pad = el('div', { class: 'stick', 'aria-label': 'Drive stick' }, this.knob, this.padNote);
    this.linearSlider = el('input', { type: 'range', min: '0.05', step: '0.05', 'aria-label': 'Top speed' });
    this.angularSlider = el('input', { type: 'range', min: '0.1', step: '0.1', 'aria-label': 'Top turn rate' });
    this.linearLabel = el('span', { class: 'value' });
    this.angularLabel = el('span', { class: 'value' });
    this.section = el('section', { class: 'panel-section control' },
      el('header', {}, el('h2', {}, 'Drive')),
      this.ownerText,
      el('div', { class: 'control-buttons' }, this.takeButton, this.rearmButton),
      this.pad,
      el('label', { class: 'slider' }, 'Speed', this.linearSlider, this.linearLabel),
      el('label', { class: 'slider' }, 'Turn', this.angularSlider, this.angularLabel),
      el('p', { class: 'muted hint' }, 'Keys: arrows or WASD drive, Esc is STOP.'));

    this.wire();
    this.render();
  }

  /** Apply the robot's configuration: caps, E-Stop service and state topic. */
  setCatalog(catalog: Catalog): void {
    this.estopService = catalog.estop_service;
    this.canRearm = catalog.rearm;
    const topic = catalog.status.estop_state_topic;
    if (topic) {
      this.bridge.subscribe(topic, (m: RosMessage) => {
        this.estopOn = Boolean(m.data);
        this.render();
      });
    }
    this.setCaps(catalog.teleop ?? {});
  }

  /** Apply the robot's speed caps. */
  private setCaps(teleop: Record<string, number>): void {
    this.maxLinear = teleop.max_linear_mps ?? this.maxLinear;
    this.maxAngular = teleop.max_angular_rps ?? this.maxAngular;
    this.linearSlider.max = String(this.maxLinear);
    this.angularSlider.max = String(this.maxAngular);
    try {
      const s = JSON.parse(localStorage.getItem(KEY_SPEEDS) ?? '{}');
      if (Number.isFinite(s.linear)) this.linearCap = s.linear;
      if (Number.isFinite(s.angular)) this.angularCap = s.angular;
    } catch { /* keep defaults */ }
    this.linearCap = Math.min(this.linearCap, this.maxLinear);
    this.angularCap = Math.min(this.angularCap, this.maxAngular);
    this.linearSlider.value = String(this.linearCap);
    this.angularSlider.value = String(this.angularCap);
    this.renderSpeeds();
  }

  get haveControl(): boolean {
    return this.owner.client_id === this.clientId;
  }

  private wire(): void {
    const b = this.bridge;
    this.teleopChannel = b.advertiseClientChannel(TELEOP_TOPIC, TELEOP_SCHEMA, TELEOP_DEF);
    b.subscribe('/operator/control_owner', (m: RosMessage) => {
      const was = this.haveControl;
      try { this.owner = JSON.parse(m.data); } catch { this.owner = {}; }
      if (was && !this.haveControl) {
        toast(this.owner.name ? `${this.owner.name} took control.` : 'Control released.');
        this.releaseStick();
      }
      this.render();
    });

    this.estopButton.addEventListener('click', () => void this.estopClicked());
    this.stopButton.addEventListener('click', () => this.stop());
    this.takeButton.addEventListener('click', () => {
      if (this.haveControl) void this.command('release_control');
      else void this.command('take_control', { name: this.deviceName });
    });
    this.rearmButton.addEventListener('click', async () => {
      if (await ask('Arm the drives? The robot can move again.', 'Arm')) void this.command('rearm');
    });
    this.linearSlider.addEventListener('input', () => this.speedsChanged());
    this.angularSlider.addEventListener('input', () => this.speedsChanged());

    // Stick: pointer capture keeps the drag when the finger leaves the pad.
    this.pad.addEventListener('pointerdown', (e) => {
      if (!this.haveControl) return;
      this.pad.setPointerCapture(e.pointerId);
      this.stickPointer = e.pointerId;
      this.stick.held = true;
      this.moveStick(e);
    });
    this.pad.addEventListener('pointermove', (e) => {
      if (!this.stick.held) return;
      // A mouse move with no button down means the release was missed.
      if (e.pointerType === 'mouse' && e.buttons === 0) this.releaseStick();
      else this.moveStick(e);
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.pad.addEventListener(ev, () => this.releaseStick());
    }
    window.addEventListener('pointerup', (e) => {
      if (this.stick.held && e.pointerId === this.stickPointer) this.releaseStick();
    });

    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => { this.keys.clear(); this.releaseStick(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.keys.clear();
        this.releaseStick();
        this.sendTeleop(); // one "released" before going quiet
      }
    });
    setInterval(() => { if (!document.hidden) this.sendTeleop(); }, SEND_PERIOD_MS);
    // Warm the bridge's service client on every (re)connect: its first call
    // can take seconds on the robot's large graph.
    b.onServicesChanged = () => {
      if (b.hasService(COMMAND_SERVICE)) void b.callService(COMMAND_SERVICE, { client_id: this.clientId, command: 'ping', args_json: '' }, ESTOP_TIMEOUT_MS).catch(() => {});
    };
  }

  private moveStick(e: PointerEvent): void {
    const r = this.pad.getBoundingClientRect();
    const radius = r.width / 2;
    let x = (e.clientX - r.left - radius) / radius;
    let y = (e.clientY - r.top - radius) / radius;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    this.stick.x = x;
    this.stick.y = y;
    this.knob.style.transform = `translate(${x * radius * 0.75}px, ${y * radius * 0.75}px)`;
  }

  private releaseStick(): void {
    this.stick = { x: 0, y: 0, held: false };
    this.knob.style.transform = '';
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    const t = e.target as HTMLElement;
    if (t && ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName) && t !== this.linearSlider
      && t !== this.angularSlider) return;
    if (e.key === 'Escape' && down) {
      this.stop();
      return;
    }
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'w', 'a', 's', 'd'].includes(k)) return;
    if (!this.haveControl) return;
    e.preventDefault();
    if (down) this.keys.add(k); else this.keys.delete(k);
  }

  /** The (linear, angular) request and whether anything is held. */
  private request(): { linear: number; angular: number; held: boolean } {
    if (this.keys.size) {
      const on = (...ks: string[]) => ks.some((k) => this.keys.has(k));
      const fwd = (on('ArrowUp', 'w') ? 1 : 0) - (on('ArrowDown', 's') ? 1 : 0);
      const turn = (on('ArrowLeft', 'a') ? 1 : 0) - (on('ArrowRight', 'd') ? 1 : 0);
      return { linear: fwd * this.linearCap, angular: turn * this.angularCap, held: true };
    }
    if (this.stick.held) {
      // Screen up is forward; left is a positive (counter-clockwise) turn.
      return {
        linear: -expo(this.stick.y) * this.linearCap,
        angular: -expo(this.stick.x) * this.angularCap,
        held: true,
      };
    }
    return { linear: 0, angular: 0, held: false };
  }

  private sendTeleop(): void {
    // With control this is the dead-man heartbeat. Viewers send an idle one
    // now and then (ignored by the adapter) so the bridge's ROS publisher
    // is already matched when they take control.
    this.sendCount++;
    if (!this.haveControl) {
      if (this.sendCount % IDLE_EVERY === 0) {
        this.bridge.publish(this.teleopChannel, { client_id: this.clientId, linear: 0, angular: 0, held: false });
      }
      return;
    }
    const r = this.request();
    this.bridge.publish(this.teleopChannel, { client_id: this.clientId, ...r });
  }

  private speedsChanged(): void {
    this.linearCap = Number(this.linearSlider.value);
    this.angularCap = Number(this.angularSlider.value);
    localStorage.setItem(KEY_SPEEDS, JSON.stringify({ linear: this.linearCap, angular: this.angularCap }));
    this.renderSpeeds();
  }

  private renderSpeeds(): void {
    this.linearLabel.textContent = `${this.linearCap.toFixed(2)} m/s`;
    this.angularLabel.textContent = `${this.angularCap.toFixed(1)} rad/s`;
  }

  private async estopClicked(): Promise<void> {
    if (!(this.estopOn && this.canRearm)) {
      this.estop();
      return;
    }
    // Arming lets the robot move again: it needs control and a
    // confirmation, so a double tap on DISARM cannot arm.
    if (!this.haveControl) {
      toast('Take control to arm the drives.', 5000);
      return;
    }
    if (await ask('Arm the drives? The robot can move again.', 'Arm')) void this.command('rearm');
  }

  private estop(): void {
    // Two paths at once: straight to the robot's E-Stop service, which
    // works without operator_adapter, and through the adapter, whose
    // service client is already warm. The first success is reported.
    // Without an E-Stop service the adapter does what STOP does.
    this.releaseStick();
    this.keys.clear();
    const direct = this.estopService
      ? this.bridge.callService(this.estopService, { data: true }, ESTOP_TIMEOUT_MS)
      : Promise.reject(new Error('no E-Stop service configured'));
    const viaAdapter = this.bridge.callService(COMMAND_SERVICE,
      { client_id: this.clientId, command: 'estop', args_json: '' }, ESTOP_TIMEOUT_MS);
    const ok = (p: Promise<RosMessage>) => p.then((r) => (r.success ? r : Promise.reject(new Error(r.message))));
    Promise.any([ok(direct), ok(viaAdapter)])
      .then(() => toast(this.estopService ? 'Disarmed: drives held.' : 'Stopped (this robot has no E-Stop service).'))
      .catch((e: AggregateError) => toast(`DISARM FAILED: ${e.errors.map((x: Error) => x.message).join('; ')}`, 10000));
  }

  private stop(): void {
    this.releaseStick();
    this.keys.clear();
    void this.command('stop');
  }

  /** Send an /operator/command; toasts failures. Resolves true on success. */
  async command(command: string, args?: object, quiet = false, timeoutMs?: number): Promise<boolean> {
    const r = await this.commandResult(command, args, timeoutMs);
    if (r && !quiet && (!r.success || command === 'stop' || command === 'rearm')) toast(r.message);
    return r?.success ?? false;
  }

  /** Send an /operator/command and return the reply; null (and a toast) if the call failed. */
  async commandResult(command: string, args?: object, timeoutMs?: number):
    Promise<{ success: boolean; message: string } | null> {
    try {
      const r = await this.bridge.callService(COMMAND_SERVICE, {
        client_id: this.clientId, command, args_json: args ? JSON.stringify(args) : '',
      }, timeoutMs);
      return { success: r.success as boolean, message: String(r.message) };
    } catch (e) {
      toast(`${command}: ${(e as Error).message}`, 6000);
      return null;
    }
  }

  private render(): void {
    const mine = this.haveControl;
    const other = this.owner.client_id && !mine ? this.owner.name ?? 'another device' : '';
    this.ownerText.textContent = mine ? `You have control (${this.deviceName}).`
      : other ? `${other} has control.` : 'Nobody has control.';
    this.takeButton.textContent = mine ? 'Release control' : other ? `Take control from ${other}` : 'Take control';
    // Re-arm shows while the E-Stop is on (the adapter releases it and
    // calls the optional drive re-arm service).
    this.rearmButton.hidden = !(mine && this.canRearm && this.estopOn);
    // ARM only when the page knows the E-Stop is on (estop_state_topic) and
    // the adapter can release it; otherwise DISARMED (held, no app re-arm).
    const canArm = this.estopOn && this.canRearm;
    this.estopButton.classList.toggle('arm', canArm);
    this.estopButton.classList.toggle('active', this.estopOn && !canArm);
    this.estopButton.textContent = canArm ? 'ARM' : this.estopOn ? 'DISARMED' : 'DISARM';
    this.estopButton.title = canArm
      ? (mine ? 'Arm the drives: the robot can move again' : 'Drives held; take control to arm')
      : this.estopService ? 'Disarm: drives stop and stay off until armed'
        : 'This robot has no E-Stop service: stops like STOP';
    this.pad.classList.toggle('disabled', !mine || this.estopOn);
    this.padNote.textContent = !mine ? 'Take control to drive' : this.estopOn ? 'Disarmed' : '';
    this.onControlText?.(mine ? 'you drive' : other ? `${other} drives` : 'view only');
    this.onOwnerChange?.(mine);
    for (const f of this.ownerListeners) f(mine);
  }
}
