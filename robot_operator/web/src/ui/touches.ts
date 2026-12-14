// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// "Show touches" overlay for screen recordings (iPadOS screen recording
// does not draw fingers). Off by default; `?touches=1` turns it on and
// `?touches=0` off, and the choice is remembered on this device, so a
// home-screen app opened later keeps it.
//
// It only listens (passive, capture phase) and never prevents or stops an
// event, and its layer has pointer-events: none, so it cannot change what
// a gesture does.

const KEY = 'robotOperator.showTouches';
const TRAIL_MS = 450;     // how long a drag trail dot stays
const RELEASE_MS = 350;   // fade of the finger circle after lift
const TRAIL_STEP_PX = 6;  // spacing of trail dots

/** Read `?touches=` (and remember it); else the remembered choice. */
export function touchesEnabled(search: string = location.search,
                               store: Pick<Storage, 'getItem' | 'setItem'> = localStorage): boolean {
  const param = new URLSearchParams(search).get('touches');
  if (param === '1' || param === '0') {
    store.setItem(KEY, param);
    return param === '1';
  }
  return store.getItem(KEY) === '1';
}

interface Finger { dot: HTMLDivElement; x: number; y: number; }

export class TouchOverlay {
  private readonly layer: HTMLDivElement;
  private readonly fingers = new Map<number, Finger>();

  constructor(parent: HTMLElement = document.body) {
    this.layer = document.createElement('div');
    this.layer.className = 'touch-overlay';
    parent.append(this.layer);
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener('pointerdown', (e) => this.down(e), opts);
    window.addEventListener('pointermove', (e) => this.move(e), opts);
    window.addEventListener('pointerup', (e) => this.up(e), opts);
    window.addEventListener('pointercancel', (e) => this.up(e), opts);
  }

  private down(e: PointerEvent): void {
    const dot = document.createElement('div');
    dot.className = 'touch-dot';
    this.place(dot, e.clientX, e.clientY);
    this.layer.append(dot);
    this.fingers.get(e.pointerId)?.dot.remove();
    this.fingers.set(e.pointerId, { dot, x: e.clientX, y: e.clientY });
  }

  private move(e: PointerEvent): void {
    const f = this.fingers.get(e.pointerId);
    if (!f) return;   // a mouse hovering, not pressed
    this.place(f.dot, e.clientX, e.clientY);
    const dist = Math.hypot(e.clientX - f.x, e.clientY - f.y);
    if (dist < TRAIL_STEP_PX) return;
    f.x = e.clientX;
    f.y = e.clientY;
    const trail = document.createElement('div');
    trail.className = 'touch-trail';
    this.place(trail, e.clientX, e.clientY);
    this.layer.append(trail);
    trail.animate([{ opacity: 0.6 }, { opacity: 0 }], { duration: TRAIL_MS, easing: 'ease-out' })
      .finished.then(() => trail.remove(), () => trail.remove());
  }

  private up(e: PointerEvent): void {
    const f = this.fingers.get(e.pointerId);
    if (!f) return;
    this.fingers.delete(e.pointerId);
    f.dot.animate([{ opacity: 1, transform: 'translate(-50%, -50%) scale(1)' },
                   { opacity: 0, transform: 'translate(-50%, -50%) scale(1.6)' }],
                  { duration: RELEASE_MS, easing: 'ease-out' })
      .finished.then(() => f.dot.remove(), () => f.dot.remove());
  }

  private place(node: HTMLElement, x: number, y: number): void {
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
  }
}
