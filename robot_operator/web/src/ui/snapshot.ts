// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Camera snapshots. The robot takes and saves
// them; the app only asks, with the shutter on a camera's image widget or
// with the title-bar button, whose sheet lists every camera (shown or not)
// and keeps an optional label for the pictures. Any device may ask: a
// snapshot moves nothing, so it needs no control lock.

import type { Catalog, SnapshotCamera } from '../catalog';
import { shutter } from '../displays/image';
import type { ControlPanel } from './control';
import { el, toast } from './dom';

const LABEL_KEY = 'robotOperator.snapshotLabel';
const TIMEOUT_MS = 15000; // the robot waits up to wait_s per camera, then writes

export class SnapshotTool {
  readonly titleButton: HTMLButtonElement;
  private cameras: SnapshotCamera[] = [];
  private byDisplay = new Map<string, SnapshotCamera>();
  private busy = false;

  constructor(private readonly control: ControlPanel) {
    this.titleButton = el('button', {
      class: 'snapshot-button', title: 'Snapshot', 'aria-label': 'Snapshot', hidden: '',
    }, '📷');
    this.titleButton.addEventListener('click', () => this.openSheet());
    shutter.has = (id) => this.byDisplay.has(id);
    shutter.take = (id, button) => {
      const cam = this.byDisplay.get(id);
      if (cam) void this.take([cam.id], button);
    };
  }

  /** Call before the image widgets are created, so they get their shutters. */
  setCatalog(catalog: Catalog): void {
    this.cameras = catalog.snapshots?.cameras ?? [];
    this.byDisplay.clear();
    for (const c of this.cameras) for (const d of c.images) this.byDisplay.set(d, c);
    this.titleButton.hidden = this.cameras.length === 0;
  }

  private get label(): string {
    return localStorage.getItem(LABEL_KEY) ?? '';
  }

  private async take(cameras: string[], button?: HTMLElement): Promise<void> {
    if (this.busy) {
      toast('A snapshot is still being taken.');
      return;
    }
    this.busy = true;
    button?.classList.add('busy');
    this.titleButton.classList.add('busy');
    try {
      const r = await this.control.commandResult('snapshot', {
        cameras, label: this.label, name: this.control.deviceName,
      }, TIMEOUT_MS);
      if (r) toast(r.message, r.success ? 3000 : 6000);
      if (r?.success) {
        button?.classList.add('flash');
        setTimeout(() => button?.classList.remove('flash'), 400);
      }
    } finally {
      this.busy = false;
      button?.classList.remove('busy');
      this.titleButton.classList.remove('busy');
    }
  }

  private openSheet(): void {
    const sheet = el('div', { class: 'sheet-backdrop' });
    const close = () => sheet.remove();
    const input = el('input', {
      type: 'text', class: 'snapshot-label', placeholder: 'Label (optional), e.g. egg on table',
      maxlength: '200', value: this.label,
    }) as HTMLInputElement;
    // The label stays until changed: a series of pictures shares it.
    input.addEventListener('input', () => localStorage.setItem(LABEL_KEY, input.value.trim()));
    const box = el('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Snapshot' },
      el('h3', {}, 'Snapshot'), input);
    const shoot = (ids: string[]) => {
      localStorage.setItem(LABEL_KEY, input.value.trim());
      close();
      void this.take(ids);
    };
    const all = el('button', { class: 'sheet-item' }, 'All cameras');
    all.addEventListener('click', () => shoot(this.cameras.map((c) => c.id)));
    box.appendChild(all);
    for (const c of this.cameras) {
      const extras = [c.detections ? 'detections' : '', c.depth ? 'depth' : ''].filter(Boolean);
      const b = el('button', { class: 'sheet-item' },
        extras.length ? `${c.name} (+ ${extras.join(', ')})` : c.name);
      b.addEventListener('click', () => shoot([c.id]));
      box.appendChild(b);
    }
    const cancel = el('button', { class: 'sheet-item cancel' }, 'Cancel');
    cancel.addEventListener('click', close);
    box.appendChild(cancel);
    sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });
    sheet.appendChild(box);
    document.body.appendChild(sheet);
  }
}
