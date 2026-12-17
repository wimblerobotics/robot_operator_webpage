// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// sensor_msgs/CompressedImage as a floating thumbnail over the 3D view.
// Tap to enlarge; tap again to shrink. A camera the robot can
// snapshot gets a shutter button in the corner.

import type { BridgeClient, RosMessage } from '../bridge';
import type { DisplayEntry } from '../catalog';
import { Display } from './display';

/** Set by the snapshot tool: which widgets get a shutter, and what it does. */
export const shutter = {
  has: (_displayId: string): boolean => false,
  take: (_displayId: string, _button: HTMLElement): void => {},
};

export class ImageDisplay extends Display {
  readonly element: HTMLElement;
  private readonly img: HTMLImageElement;
  private url?: string;
  private decoding = false;

  constructor(entry: DisplayEntry, bridge: BridgeClient, overlay: HTMLElement) {
    super(entry, bridge);
    this.element = document.createElement('figure');
    this.element.className = 'thumb';
    this.element.hidden = true;
    this.img = document.createElement('img');
    this.img.alt = entry.name;
    if (entry.options?.rotate_deg === 180) this.img.style.transform = 'rotate(180deg)';
    const caption = document.createElement('figcaption');
    caption.textContent = `${entry.device ?? ''} ${entry.name}`.trim();
    this.element.append(this.img, caption);
    if (shutter.has(entry.id)) {
      const b = document.createElement('button');
      b.className = 'shutter';
      b.title = b.ariaLabel = `Snapshot ${caption.textContent}`;
      b.textContent = '📷';
      b.addEventListener('click', (e) => {
        e.stopPropagation(); // not an enlarge tap
        shutter.take(entry.id, b);
      });
      this.element.appendChild(b);
    }
    this.element.addEventListener('click', () => this.element.classList.toggle('large'));
    overlay.appendChild(this.element);
  }

  setEnabled(on: boolean): void {
    super.setEnabled(on);
    this.element.hidden = !on;
  }

  protected onMessage(msg: RosMessage): void {
    // Skip frames while the browser is still decoding the last one.
    if (this.decoding) return;
    const type = String(msg.format).includes('png') ? 'image/png' : 'image/jpeg';
    const url = URL.createObjectURL(new Blob([msg.data], { type }));
    this.decoding = true;
    this.img.onload = this.img.onerror = () => {
      this.decoding = false;
      if (this.url) URL.revokeObjectURL(this.url);
      this.url = url;
    };
    this.img.src = url;
  }

  protected clear(): void {
    this.img.removeAttribute('src');
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  dispose(): void {
    super.dispose();
    this.element.remove();
  }
}
