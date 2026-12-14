// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Behaviors: one row per configured behavior (patrol, dock, undock, ...):
// its state, number inputs for its arguments (e.g. loops), a start button
// and PAUSE / CONTINUE when it can pause. The adapter decides what is
// allowed and publishes it on /operator/behaviors; buttons follow that and
// control. While a pausable behavior runs, PAUSE / CONTINUE also sits in the
// title bar so it is reachable with the panel closed.

import type { BridgeClient, RosMessage } from '../bridge';
import type { BehaviorEntry, Catalog } from '../catalog';
import type { ControlPanel } from './control';
import { ask, el, toast } from './dom';

interface BehaviorSummary {
  state: string | null;
  running: boolean;
  paused: boolean;
  allowed: Record<'start' | 'pause' | 'resume', boolean>;
}

interface Summary {
  behaviors: Record<string, BehaviorSummary>;
  docked: boolean | null;
}

const KEY_ARGS = 'robotOperator.behaviorArgs';

interface Row {
  spec: BehaviorEntry;
  element: HTMLElement;
  state: HTMLElement;
  start: HTMLButtonElement;
  pause: HTMLButtonElement | null;
  values: Record<string, number>;
}

export class BehaviorsPanel {
  readonly section: HTMLElement;
  /** PAUSE / CONTINUE for the title bar; hidden unless a pausable behavior runs. */
  readonly titleButton: HTMLButtonElement;
  private readonly dockText: HTMLElement;
  private readonly list: HTMLElement;
  private rows: Row[] = [];
  private summary: Summary | null = null;
  private busy = false;
  private saved: Record<string, Record<string, number>> = {};

  constructor(private readonly control: ControlPanel, bridge: BridgeClient) {
    this.dockText = el('p', { class: 'muted behavior-state', hidden: '' });
    this.list = el('div', { class: 'behavior-list' });
    this.titleButton = el('button', { class: 'pause title-pause', hidden: '' }, 'PAUSE');
    this.section = el('section', { class: 'panel-section behaviors', hidden: '' },
      el('header', {}, el('h2', {}, 'Behaviors')), this.dockText, this.list);
    this.titleButton.addEventListener('click', () => {
      const row = this.titleRow();
      if (row) void this.pauseOrResume(row);
    });
    try { this.saved = JSON.parse(localStorage.getItem(KEY_ARGS) ?? '{}'); } catch { this.saved = {}; }

    bridge.subscribe('/operator/behaviors', (m: RosMessage) => {
      try { this.summary = JSON.parse(m.data) as Summary; } catch { return; }
      this.render();
    });
    const previous = control.onOwnerChange;
    control.onOwnerChange = (mine) => { previous?.(mine); this.render(); };
  }

  /** Build one row per configured behavior; the section stays hidden without any. */
  setCatalog(catalog: Catalog): void {
    this.rows = catalog.behaviors.map((spec) => this.buildRow(spec));
    this.list.replaceChildren(...this.rows.map((r) => r.element));
    this.dockText.hidden = !catalog.docking;
    this.section.hidden = this.rows.length === 0;
    this.render();
  }

  private buildRow(spec: BehaviorEntry): Row {
    const values: Record<string, number> = {};
    const state = el('span', { class: 'muted' }, '');
    const start = el('button', { class: 'go' }, spec.name);
    const pause = spec.can_pause ? el('button', { class: 'pause' }, 'PAUSE') : null;
    const element = el('div', { class: 'behavior' });
    const row: Row = { spec, element, state, start, pause, values };
    const argEls = spec.args.map((a) => {
      const saved = this.saved[spec.id]?.[a.name];
      values[a.name] = Number.isFinite(saved) ? saved : a.default;
      const text = el('span', { class: 'loops' });
      const step = a.type === 'int' ? 1 : (a.max - a.min) / 20;
      const set = (v: number) => {
        values[a.name] = Math.max(a.min, Math.min(a.max, a.type === 'int' ? Math.round(v) : v));
        text.textContent = a.type === 'int' ? String(values[a.name]) : values[a.name].toFixed(2);
        this.saved[spec.id] = { ...values };
        localStorage.setItem(KEY_ARGS, JSON.stringify(this.saved));
      };
      const less = el('button', { class: 'step', 'aria-label': `Less ${a.name}` }, '−');
      const more = el('button', { class: 'step', 'aria-label': `More ${a.name}` }, '+');
      less.addEventListener('click', () => set(values[a.name] - step));
      more.addEventListener('click', () => set(values[a.name] + step));
      set(values[a.name]);
      return el('span', { class: 'arg' }, el('span', { class: 'muted' }, capitalize(a.name)), less, text, more);
    });
    start.addEventListener('click', () => void this.start(row));
    pause?.addEventListener('click', () => void this.pauseOrResume(row));
    element.append(
      el('div', { class: 'behavior-head' }, el('strong', {}, spec.name), state),
      el('div', { class: 'control-buttons patrol-row' }, ...argEls, start, ...(pause ? [pause] : [])));
    return row;
  }

  private async start(row: Row): Promise<void> {
    const { spec, values } = row;
    const argText = spec.args.map((a) => `${a.name} ${values[a.name]}`).join(', ');
    const question = `Start ${spec.name.toLowerCase()}${argText ? ` (${argText})` : ''}?`;
    if (spec.confirm && !await ask(question, 'Start')) return;
    await this.send(row, 'start', `${spec.name} started.`, values);
  }

  private async pauseOrResume(row: Row): Promise<void> {
    const paused = this.summary?.behaviors[row.spec.id]?.paused;
    await this.send(row, paused ? 'resume' : 'pause',
      paused ? `${row.spec.name} continues.` : `${row.spec.name} paused.`);
  }

  private async send(row: Row, command: string, done: string, args?: object): Promise<void> {
    this.busy = true;
    this.render();
    const ok = await this.control.command('behavior', { id: row.spec.id, command, args: args ?? {} }, true);
    this.busy = false;
    this.render();
    if (ok) toast(done);
  }

  /** The pausable behavior that is running now, for the title-bar button. */
  private titleRow(): Row | undefined {
    return this.rows.find((r) => r.pause && this.summary?.behaviors[r.spec.id]?.running);
  }

  private render(): void {
    const s = this.summary;
    const mine = this.control.haveControl;
    if (s && !this.dockText.hidden) {
      this.dockText.textContent = s.docked === null ? 'Dock: unknown' : s.docked ? 'Docked' : 'Off the dock';
    }
    for (const r of this.rows) {
      const b = s?.behaviors[r.spec.id];
      const can = (c: 'start' | 'pause' | 'resume') => mine && !this.busy && Boolean(b?.allowed[c]);
      r.state.textContent = !b ? 'no status yet' : b.paused ? 'paused' : b.state ?? (b.running ? 'running' : 'ready');
      r.start.disabled = !can('start');
      if (r.pause) {
        const paused = Boolean(b?.paused);
        r.pause.textContent = paused ? 'CONTINUE' : 'PAUSE';
        r.pause.classList.toggle('paused', paused);
        r.pause.disabled = !(paused ? can('resume') : can('pause'));
      }
    }
    const t = this.titleRow();
    const tb = t ? s?.behaviors[t.spec.id] : undefined;
    this.titleButton.hidden = !(mine && tb && (tb.allowed.pause || tb.allowed.resume));
    if (tb) {
      this.titleButton.textContent = tb.paused ? 'CONTINUE' : 'PAUSE';
      this.titleButton.classList.toggle('paused', tb.paused);
      this.titleButton.title = `${tb.paused ? 'Continue' : 'Pause'} ${t!.spec.name.toLowerCase()}`;
    }
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
