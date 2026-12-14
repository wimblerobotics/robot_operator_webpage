// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Left panel sections: add, enable, expand for
// options, reorder by the drag handle, swipe left (touch) or Delete (Mac)
// to offer Remove.

import type { BridgeClient } from '../bridge';
import type { Catalog, DisplayEntry, DisplayOptions } from '../catalog';
import type { DataState, Display } from '../displays/display';
import { createDisplay } from '../displays/factory';
import { ImageDisplay } from '../displays/image';
import type { Viewer } from '../viewer';
import { el, pick } from './dom';
import type { ElementState } from './layouts';

const SWIPE_PX = 60;

export interface PanelContext {
  catalog: Catalog;
  bridge: BridgeClient;
  viewer: Viewer;
  imageOverlay: HTMLElement;
  onChange: () => void;
  onDisplayCreated?: (d: Display) => void;
}

interface Row {
  display: Display;
  element: HTMLElement;
}

export class ElementsSection {
  readonly element: HTMLElement;
  private readonly list: HTMLElement;
  private readonly rows = new Map<string, Row>();

  constructor(
    private readonly section: 'displays' | 'images',
    private readonly ctx: PanelContext,
  ) {
    const title = section === 'displays' ? 'Displays' : 'Images';
    const toggle = el('button', { class: 'icon', 'aria-label': `Collapse ${title}` }, '▾');
    const add = el('button', { class: 'add' }, 'Add');
    this.list = el('div', { class: 'element-list' });
    this.element = el('section', { class: 'panel-section' },
      el('header', {}, toggle, el('h2', {}, title), add), this.list);
    toggle.addEventListener('click', () => {
      const collapsed = this.element.classList.toggle('collapsed');
      toggle.textContent = collapsed ? '▸' : '▾';
    });
    add.addEventListener('click', () => void this.addDialog());
  }

  entries(): DisplayEntry[] {
    return this.ctx.catalog.displays.filter((d) => d.section === this.section);
  }

  owns(id: string): boolean {
    return this.entries().some((d) => d.id === id);
  }

  /** Current elements in list order. */
  state(): ElementState[] {
    return [...this.list.children].map((child) => {
      const row = this.rows.get((child as HTMLElement).dataset.id!)!;
      return { id: row.display.entry.id, enabled: row.display.enabled, options: row.display.options };
    });
  }

  apply(elements: ElementState[]): void {
    for (const id of [...this.rows.keys()]) this.remove(id, false);
    for (const e of elements) if (this.owns(e.id)) this.add(e.id, e.enabled, e.options, false);
  }

  private async addDialog(): Promise<void> {
    const free = this.entries().filter((d) => !this.rows.has(d.id));
    let choice: string | null;
    if (this.section === 'images') {
      // device first, then image type.
      const devices = [...new Set(free.map((d) => d.device ?? ''))];
      const device = await pick('Camera', devices.map((d) => ({ label: d, value: d })));
      if (device === null) return;
      choice = await pick(device, free.filter((d) => d.device === device)
        .map((d) => ({ label: d.name, value: d.id })));
    } else {
      choice = await pick('Add display', free.map((d) => ({ label: d.name, value: d.id })));
    }
    if (choice) this.add(choice, true, {});
  }

  add(id: string, enabled: boolean, options: DisplayOptions, notify = true): void {
    const entry = this.ctx.catalog.displays.find((d) => d.id === id);
    if (!entry || this.rows.has(id)) return;
    const display = createDisplay(entry, this.ctx.bridge, this.ctx.imageOverlay);
    if (!display) return;
    display.setOptions(options);
    this.ctx.viewer.scene.add(display.root);
    this.ctx.viewer.addListener(display);
    this.ctx.onDisplayCreated?.(display);
    const element = this.buildRow(display);
    this.rows.set(id, { display, element });
    this.list.appendChild(element);
    display.setEnabled(enabled);
    if (notify) this.ctx.onChange();
  }

  remove(id: string, notify = true): void {
    const row = this.rows.get(id);
    if (!row) return;
    this.ctx.viewer.removeListener(row.display);
    row.display.dispose();
    row.element.remove();
    this.rows.delete(id);
    if (notify) this.ctx.onChange();
  }

  /** Thumbnails over the view follow the list order. */
  private syncImageOrder(): void {
    for (const child of this.list.children) {
      const d = this.rows.get((child as HTMLElement).dataset.id!)?.display;
      if (d instanceof ImageDisplay) this.ctx.imageOverlay.appendChild(d.element);
    }
  }

  private buildRow(display: Display): HTMLElement {
    const { entry } = display;
    const expand = el('button', { class: 'icon', 'aria-label': 'Options' }, '▸');
    const sw = el('input', { type: 'checkbox', class: 'switch', 'aria-label': `Show ${entry.name}` });
    const status = el('span', { class: 'status-dot off', title: 'off' });
    const handle = el('span', { class: 'handle', 'aria-label': 'Drag to reorder' }, '≡');
    const removeBtn = el('button', { class: 'remove' }, 'Remove');
    const options = el('div', { class: 'options' });
    const row = el('div', { class: 'element', tabindex: '0', 'data-id': entry.id },
      el('div', { class: 'title-row' }, expand, sw,
        el('span', { class: 'name' }, entry.device ? `${entry.name} · ${entry.device}` : entry.name),
        status, handle, removeBtn),
      options);

    sw.checked = false;
    sw.addEventListener('change', () => {
      display.setEnabled(sw.checked);
      this.ctx.onChange();
    });
    display.onStateChange = (s: DataState) => {
      status.className = `status-dot ${s}`;
      status.title = s;
      sw.checked = s !== 'off';
    };
    expand.addEventListener('click', () => {
      const open = row.classList.toggle('expanded');
      expand.textContent = open ? '▾' : '▸';
    });
    removeBtn.addEventListener('click', () => this.remove(entry.id));
    this.buildOptions(display, options);

    // Swipe left offers Remove; a tap elsewhere hides it again.
    let startX: number | null = null;
    row.addEventListener('pointerdown', (e) => { startX = e.clientX; });
    row.addEventListener('pointerup', (e) => {
      if (startX !== null && e.clientX - startX < -SWIPE_PX) row.classList.add('show-remove');
      else if ((e.target as HTMLElement) !== removeBtn) row.classList.remove('show-remove');
      startX = null;
    });
    row.addEventListener('keydown', (e) => {
      if (e.target === row && (e.key === 'Delete' || e.key === 'Backspace')) {
        row.classList.add('show-remove');
        removeBtn.focus();
      }
    });
    this.enableDrag(row, handle);
    return row;
  }

  private buildOptions(display: Display, box: HTMLElement): void {
    const o = display.entry.options;
    if (o.color !== undefined) {
      const input = el('input', { type: 'color', value: display.options.color ?? o.color });
      input.addEventListener('input', () => {
        display.setOptions({ color: input.value });
        this.ctx.onChange();
      });
      box.appendChild(el('label', {}, 'Color', input));
    }
    const slider = (name: 'size' | 'alpha', label: string, min: number, max: number, step: number) => {
      if (o[name] === undefined) return;
      const input = el('input', {
        type: 'range', min: String(min), max: String(max), step: String(step),
        value: String(display.options[name] ?? o[name]),
      });
      input.addEventListener('input', () => {
        display.setOptions({ [name]: Number(input.value) });
        this.ctx.onChange();
      });
      box.appendChild(el('label', {}, label, input));
    };
    slider('size', 'Size', 0.01, 1, 0.01);
    slider('alpha', 'Alpha', 0.05, 1, 0.05);
    if (display.entry.device) box.appendChild(el('p', { class: 'muted' }, display.entry.topics[0]));
    if (!box.children.length) box.appendChild(el('p', { class: 'muted' }, 'No options.'));
  }

  /**
   * Reorder by dragging the handle (pointer events cover mouse and touch).
   * The row stays put while dragging and a drop line shows where it will
   * go; it moves once, on release. Moving it during the drag detaches the
   * handle that holds the pointer capture, which ended the drag at once.
   */
  private enableDrag(row: HTMLElement, handle: HTMLElement): void {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation(); // not a swipe
      handle.setPointerCapture(e.pointerId);
      row.classList.add('dragging');
      let target: { before: Element | null } | null = null;
      const marks = () => this.list.querySelectorAll('.drop-before, .drop-after');
      const move = (ev: PointerEvent) => {
        for (const m of marks()) m.classList.remove('drop-before', 'drop-after');
        target = null;
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.element');
        if (!over || over === row || over.parentElement !== this.list) return;
        const box = over.getBoundingClientRect();
        const before = ev.clientY < box.top + box.height / 2;
        over.classList.add(before ? 'drop-before' : 'drop-after');
        target = { before: before ? over : over.nextElementSibling };
      };
      const end = (commit: boolean) => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onCancel);
        for (const m of marks()) m.classList.remove('drop-before', 'drop-after');
        row.classList.remove('dragging');
        if (commit && target) {
          this.list.insertBefore(row, target.before);
          this.syncImageOrder();
          this.ctx.onChange();
        }
      };
      const onUp = () => end(true);
      const onCancel = () => end(false);
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onCancel);
    });
  }
}
