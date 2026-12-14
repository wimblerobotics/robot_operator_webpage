// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Set pose estimate and Set goal: press
// on the map where the robot is (or should go), drag toward its heading,
// then Send or Cancel. The adapter checks control and publishes
// /initialpose or sends the Nav2 goal; /operator/goal shows the goal while
// it runs.

import * as THREE from 'three';
import type { BridgeClient, RosMessage } from '../bridge';
import { makeArrow } from '../displays/shapes';
import type { Viewer } from '../viewer';
import type { ControlPanel } from './control';
import { el, toast } from './dom';

type Kind = 'set_pose' | 'set_goal';
const COLORS: Record<Kind | 'active', number> = {
  set_pose: 0x2e7d32, set_goal: 0xc2185b, active: 0xc2185b,
};
const LABEL: Record<Kind, string> = { set_pose: 'pose estimate', set_goal: 'goal' };
const MIN_DRAG_M = 0.15; // shorter drags keep the robot's current heading

function coloredArrow(color: number, opacity: number): THREE.Group {
  const a = makeArrow();
  a.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
    if (m) { m.color.setHex(color); m.opacity = opacity; m.depthTest = false; }
  });
  a.renderOrder = 10;
  a.position.z = 0.05;
  return a;
}

export class NavigatePanel {
  readonly section: HTMLElement;
  private readonly poseButton: HTMLButtonElement;
  private readonly goalButton: HTMLButtonElement;
  private readonly bar: HTMLElement;
  private readonly barText: HTMLElement;
  private readonly sendButton: HTMLButtonElement;
  private kind: Kind | null = null;
  private release: (() => void) | null = null;
  private start: THREE.Vector3 | null = null;
  private yaw = 0;
  private preview: THREE.Group | null = null;
  private readonly activeGoal = coloredArrow(COLORS.active, 0.45);

  constructor(private readonly viewer: Viewer, private readonly control: ControlPanel,
    bridge: BridgeClient, viewBox: HTMLElement) {
    this.poseButton = el('button', {}, 'Set pose');
    this.goalButton = el('button', {}, 'Set goal');
    this.section = el('section', { class: 'panel-section navigate' },
      el('header', {}, el('h2', {}, 'Navigate')),
      el('div', { class: 'control-buttons' }, this.poseButton, this.goalButton),
      el('p', { class: 'muted hint' },
        'Press on the map where the robot is or should go, drag toward its heading, then Send.'));

    this.barText = el('span', {});
    this.sendButton = el('button', { class: 'send' }, 'Send');
    const cancel = el('button', {}, 'Cancel');
    this.bar = el('div', { class: 'pick-bar', hidden: '' }, this.barText, this.sendButton, cancel);
    viewBox.appendChild(this.bar);

    this.poseButton.addEventListener('click', () => this.begin('set_pose'));
    this.goalButton.addEventListener('click', () => this.begin('set_goal'));
    cancel.addEventListener('click', () => this.end());
    this.sendButton.addEventListener('click', () => void this.send());

    this.activeGoal.visible = false;
    viewer.scene.add(this.activeGoal);
    bridge.subscribe('/operator/goal', (m: RosMessage) => this.showActiveGoal(m));
    control.onOwnerChange = (mine) => {
      this.poseButton.disabled = !mine;
      this.goalButton.disabled = !mine;
      if (!mine) this.end();
    };
    control.onOwnerChange(control.haveControl);
  }

  private begin(kind: Kind): void {
    this.end();
    const release = this.viewer.capturePointer((what, e) => this.onPointer(what, e));
    if (!release) {
      toast('Needs the 3D view (WebGL).');
      return;
    }
    this.kind = kind;
    this.release = release;
    (kind === 'set_pose' ? this.poseButton : this.goalButton).classList.add('active');
    this.barText.textContent = `Press and drag to set the ${LABEL[kind]}`;
    this.sendButton.disabled = true;
    this.bar.hidden = false;
  }

  private onPointer(what: 'down' | 'move' | 'up', e: PointerEvent): void {
    const p = this.viewer.groundPoint(e.clientX, e.clientY);
    if (!p || !this.kind) return;
    if (what === 'down') {
      this.start = p;
      this.yaw = 0;
      if (!this.preview) {
        this.preview = coloredArrow(COLORS[this.kind], 0.9);
        this.viewer.scene.add(this.preview);
      }
    } else if (this.start) {
      if (p.distanceTo(this.start) >= MIN_DRAG_M) {
        this.yaw = Math.atan2(p.y - this.start.y, p.x - this.start.x);
      }
    }
    if (this.preview && this.start) {
      this.preview.position.set(this.start.x, this.start.y, 0.05);
      this.preview.rotation.set(0, 0, this.yaw);
    }
    if (what === 'up' && this.start) {
      this.sendButton.disabled = false;
      const deg = Math.round((this.yaw * 180) / Math.PI);
      this.barText.textContent = `${LABEL[this.kind]}: x ${this.start.x.toFixed(2)}, `
        + `y ${this.start.y.toFixed(2)}, ${deg}°`;
    }
  }

  private async send(): Promise<void> {
    if (!this.kind || !this.start) return;
    const kind = this.kind;
    // placing the arrow sends nothing; this Send press is the
    // confirmation (a second "are you sure" sheet was one too many).
    const ok = await this.control.command(kind, { x: this.start.x, y: this.start.y, yaw: this.yaw }, true);
    if (ok) {
      toast(kind === 'set_pose' ? 'Pose estimate sent.' : 'Goal sent. STOP cancels it.');
      this.end();
    }
  }

  private end(): void {
    this.release?.();
    this.release = null;
    this.kind = null;
    this.start = null;
    if (this.preview) {
      this.viewer.scene.remove(this.preview);
      this.preview = null;
    }
    this.poseButton.classList.remove('active');
    this.goalButton.classList.remove('active');
    this.bar.hidden = true;
  }

  private showActiveGoal(m: RosMessage): void {
    const active = Boolean(m.header?.frame_id);
    this.activeGoal.visible = active;
    if (!active) return;
    const q = m.pose.orientation;
    this.activeGoal.position.set(m.pose.position.x, m.pose.position.y, 0.05);
    this.activeGoal.rotation.set(0, 0, 2 * Math.atan2(q.z, q.w));
  }
}
