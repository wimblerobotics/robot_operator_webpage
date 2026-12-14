// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Title-bar battery, status strip and its detail view, which takes the left
// panel's bottom section (and the Status window). Everything except the link
// state comes from the config's `status` section and the adapter's
// /operator/behaviors summary.

import type { BridgeClient, LinkState, RosMessage } from '../bridge';
import type { Catalog, StatusItem } from '../catalog';
import { el } from './dom';

// sensor_msgs/BatteryState power_supply_status
const CHARGING = 1;
const FULL = 4;
const LOW_FRACTION = 0.2;

interface StatusData {
  link: LinkState;
  battery?: RosMessage;
  estop?: boolean;
  control?: string;
  behaviors?: { behaviors: Record<string, { state: string | null; running: boolean; paused: boolean }>; docked: boolean | null };
  items: Map<string, unknown>;
}

export class StatusView {
  readonly battery: HTMLElement;
  readonly strip: HTMLElement;
  readonly details: HTMLElement;
  /** The same details, drawn large in the Status window. */
  readonly page: HTMLElement;
  private readonly data: StatusData = { link: 'connecting', items: new Map() };
  private catalog: Catalog | null = null;

  constructor(private readonly bridge: BridgeClient) {
    this.battery = el('div', { class: 'battery', title: 'Battery', hidden: '' },
      el('div', { class: 'gauge' }, el('div', { class: 'fill' }), el('span', { class: 'label' }, '—')),
      el('span', { class: 'currents muted' }));
    this.strip = el('button', { class: 'status-strip', 'aria-label': 'Robot status; tap for details' });
    this.details = el('section', { class: 'panel-section status-details', hidden: '' });
    this.page = el('section', { class: 'status-page' });
    this.strip.addEventListener('click', () => {
      this.details.hidden = !this.details.hidden;
      document.getElementById('app')?.classList.add('left-open');
      this.render();
    });
    bridge.subscribe('/operator/behaviors', (m) => {
      try { this.data.behaviors = JSON.parse(m.data); } catch { /* keep */ }
      this.render();
    });
    this.render();
  }

  /** Subscribe to the configured status topics. */
  setCatalog(catalog: Catalog): void {
    this.catalog = catalog;
    const s = catalog.status;
    if (s.battery_topic) {
      this.battery.hidden = false;
      this.bridge.subscribe(s.battery_topic, (m) => { this.data.battery = m; this.render(); });
    }
    if (s.estop_state_topic) {
      this.bridge.subscribe(s.estop_state_topic, (m) => { this.data.estop = Boolean(m.data); this.render(); });
    }
    for (const item of s.items) {
      this.bridge.subscribe(item.topic, (m) => { this.data.items.set(item.topic, m.data); this.render(); });
    }
    this.render();
  }

  setControl(text: string): void {
    this.data.control = text;
    this.render();
  }

  setLink(state: LinkState): void {
    this.data.link = state;
    this.render();
  }

  private renderBattery(b: RosMessage): void {
    const frac = Number.isFinite(b.percentage) ? Math.min(1, Math.max(0, b.percentage)) : 0;
    const fill = this.battery.querySelector<HTMLElement>('.fill')!;
    fill.style.width = `${(frac * 100).toFixed(1)}%`;
    fill.style.background = `hsl(${Math.round(120 * frac)} 75% 45%)`; // red -> green
    const charging = b.power_supply_status === CHARGING || b.power_supply_status === FULL;
    const low = Number.isFinite(b.percentage) && b.percentage < LOW_FRACTION && !charging;
    this.battery.querySelector('.label')!.textContent = `${percentText(b)}${charging ? ' ⚡' : low ? ' LOW' : ''}`;
    this.battery.querySelector('.currents')!.textContent = electricalText(b);
    this.battery.dataset.stage = charging ? 'charging' : low ? 'low' : 'ok';
    this.battery.title = `Battery ${percentText(b)}, ${electricalText(b)}`;
  }

  /** The running behavior(s), e.g. "patrol: PAUSED"; "idle" when none runs. */
  private mode(): string {
    const b = this.data.behaviors?.behaviors;
    if (!b || !this.catalog) return '';
    const parts = this.catalog.behaviors.filter((s) => b[s.id]?.running).map((s) => {
      const st = b[s.id];
      return `${s.name.toLowerCase()}: ${st.paused ? 'PAUSED' : st.state ?? 'running'}`;
    });
    return parts.join(', ') || 'idle';
  }

  private itemText(item: StatusItem): { text: string; alert: boolean } | null {
    if (!this.data.items.has(item.topic)) return { text: `${item.name} ?`, alert: false };
    const v = this.data.items.get(item.topic);
    if (item.type === 'bool') {
      const alert = Boolean(v) === item.alert_when;
      return alert ? { text: item.alert ?? item.name, alert: true } : null;
    }
    return { text: `${item.name}: ${String(v)}`, alert: false };
  }

  private render(): void {
    const d = this.data;
    if (d.battery) this.renderBattery(d.battery);
    const items = (this.catalog?.status.items ?? []).map((i) => this.itemText(i)).filter((x) => x);
    const parts = [
      `<span class="link ${d.link}">${d.link === 'connected' ? 'linked' : d.link}</span>`,
      d.estop ? '<span class="held">E-STOPPED</span>' : '',
      escape(this.mode()),
      ...items.map((i) => (i!.alert ? `<span class="held">${escape(i!.text)}</span>` : escape(i!.text))),
      `<span class="${d.control === 'you drive' ? 'driving' : 'muted'}">${escape(d.control ?? 'view only')}</span>`,
    ].filter(Boolean);
    this.strip.innerHTML = parts.join(' · ');

    const rows: [string, string][] = [['Link', d.link], ['Control', d.control ?? 'view only']];
    const b = d.battery;
    if (b) {
      rows.push(['Battery', percentText(b)]);
      rows.push(['Electrical', electricalText(b)]);
    }
    if (this.catalog?.status.estop_state_topic) rows.push(['E-Stop', d.estop === undefined ? '?' : d.estop ? 'ENGAGED' : 'off']);
    const beh = d.behaviors;
    if (beh && this.catalog) {
      for (const s of this.catalog.behaviors) {
        const st = beh.behaviors[s.id];
        if (st) rows.push([s.name, st.paused ? 'paused' : st.state ?? (st.running ? 'running' : 'ready')]);
      }
      if (this.catalog.docking) rows.push(['Dock', beh.docked === null ? '?' : beh.docked ? 'docked' : 'off the dock']);
    }
    for (const item of this.catalog?.status.items ?? []) {
      rows.push([item.name, d.items.has(item.topic) ? String(d.items.get(item.topic)) : '?']);
    }
    const table = () => el('dl', {}, ...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
    this.page.replaceChildren(el('h2', {}, `${this.catalog?.robot.name ?? 'Robot'} status`), table());
    if (this.details.hidden) return;
    this.details.replaceChildren(el('header', {}, el('h2', {}, 'Status')), table());
  }
}

function percentText(b: RosMessage): string {
  return Number.isFinite(b.percentage) ? `${Math.round(b.percentage * 100)} %` : '? %';
}

function electricalText(b: RosMessage): string {
  const v = Number.isFinite(b.voltage) ? `${b.voltage.toFixed(1)} V` : '';
  const a = Number.isFinite(b.current) ? `${b.current.toFixed(1)} A` : '';
  return [v, a].filter(Boolean).join(' · ') || '—';
}

function escape(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}
