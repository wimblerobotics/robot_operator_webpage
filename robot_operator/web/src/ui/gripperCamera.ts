// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// The gripper camera shown large while the gripper sticks are open: docked
// at the top of the image column, about half the view wide (the full width
// on a phone), with the snapshot shutter and a switch between the device's
// image types (e.g. Camera / Detections). The device is the config's
// gripper.camera_device. It is not part of any layout, so opening the
// sticks never changes a saved layout. The camera button in the Gripper
// header turns it off and on; the device remembers the choice.

import type { BridgeClient } from '../bridge';
import type { Catalog, DisplayEntry } from '../catalog';
import { ImageDisplay } from '../displays/image';
import { el } from './dom';

const KEY_SOURCE = 'robotOperator.gripperCameraSource';
const KEY_OFF = 'robotOperator.gripperCameraOff';

export class GripperCameraView {
  private readonly sources: DisplayEntry[];
  private display?: ImageDisplay;
  private source: string;
  private off = localStorage.getItem(KEY_OFF) === 'true';
  private wanted = false;
  /** Camera on/off button for the Gripper section's header. */
  readonly toggleButton: HTMLButtonElement;

  constructor(catalog: Catalog, private readonly bridge: BridgeClient,
              private readonly overlay: HTMLElement) {
    // The gripper camera device's images, detections first when there are both.
    const device = catalog.gripper?.camera_device;
    this.sources = catalog.displays
      .filter((d) => d.section === 'images' && device && d.device === device)
      .sort((a, b) => Number(b.id.includes('detection')) - Number(a.id.includes('detection')));
    const saved = localStorage.getItem(KEY_SOURCE);
    this.source = this.sources.some((d) => d.id === saved) ? saved! : this.sources[0]?.id ?? '';
    this.toggleButton = el('button', { class: 'icon camera-toggle' }, '📷') as HTMLButtonElement;
    this.toggleButton.hidden = !this.sources.length;
    this.toggleButton.addEventListener('click', () => {
      this.off = !this.off;
      localStorage.setItem(KEY_OFF, String(this.off));
      this.show(this.wanted);
    });
    this.renderToggle();
  }

  private renderToggle(): void {
    this.toggleButton.classList.toggle('off', this.off);
    this.toggleButton.setAttribute('aria-pressed', String(!this.off));
    const label = this.off ? 'Show the gripper camera' : 'Hide the gripper camera';
    this.toggleButton.title = label;
    this.toggleButton.setAttribute('aria-label', label);
  }

  /** Show (true) or remove (false) the docked view; it stays off while switched off. */
  show(on: boolean): void {
    this.wanted = on;
    this.renderToggle();
    if (!on || this.off || !this.source) {
      this.display?.dispose();
      this.display = undefined;
      return;
    }
    if (this.display?.entry.id === this.source) return;
    this.display?.dispose();
    const entry = this.sources.find((d) => d.id === this.source)!;
    const display = new ImageDisplay(entry, this.bridge, this.overlay);
    display.element.classList.add('docked');
    display.element.title = 'Gripper camera (shown while the gripper sticks are open)';
    if (this.sources.length > 1) {
      const next = this.sources.find((d) => d.id !== this.source)!;
      const swap = el('button', { class: 'source', title: `Show ${next.name}` }, next.name);
      swap.addEventListener('click', (e) => {
        e.stopPropagation(); // not an enlarge tap
        this.source = next.id;
        localStorage.setItem(KEY_SOURCE, next.id);
        this.show(true);
      });
      display.element.appendChild(swap);
    }
    this.overlay.prepend(display.element);
    display.setEnabled(true);
    this.display = display;
  }
}
