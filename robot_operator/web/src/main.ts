// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Operator app for a ROS 2 robot: 3-D view, displays, cameras, status,
// control, navigation, behaviors, gripper and snapshots.
//
// URL options:
//   ?bridge=ws://host:port  foxglove_bridge to use (default: the port the
//                           page's server names in /server.json, else 8765,
//                           on the page's host). For `npm run dev`.
//   ?demo=1                 no robot: a built-in simulated robot (demo/).
//   ?touches=1              draw fingers for screen recordings (?touches=0
//                           turns it off; remembered per device).

import './style.css';
import { BridgeClient } from './bridge';
import { CATALOG_TOPIC, type Catalog } from './catalog';
import { OccupancyGridDisplay } from './displays/occupancyGrid';
import { TfTree } from './tf';
import { ask, el, toast } from './ui/dom';
import { ElementsSection, type PanelContext } from './ui/elementsPanel';
import { LayoutStore, type LoadedLayout } from './ui/layouts';
import { ControlPanel } from './ui/control';
import { BehaviorsPanel } from './ui/behaviors';
import { GripperPanel } from './ui/gripper';
import { GripperCameraView } from './ui/gripperCamera';
import { SnapshotTool } from './ui/snapshot';
import { NavigatePanel } from './ui/navigate';
import { StatusView } from './ui/status';
import { TouchOverlay, touchesEnabled } from './ui/touches';
import { setFixedFrame } from './tf';
import { setRobotFrame, Viewer, type ViewMode } from './viewer';
import { MessagesWindow } from './ui/messages';
import { DemoBridge } from './demo/demoBridge';

const BRIDGE_PORT = 8765;
const WINDOWS = ['Map', 'Status', 'Messages'] as const;

async function bridgeUrl(): Promise<string> {
  const param = new URLSearchParams(location.search).get('bridge');
  if (param) return param;
  let port = BRIDGE_PORT;
  try {
    // operator_adapter's web server says where the bridge listens.
    const info = await (await fetch('./server.json', { cache: 'no-store' })).json();
    if (Number.isInteger(info.bridge_port)) port = info.bridge_port;
  } catch { /* npm run dev or another server: the default port */ }
  return `ws://${location.hostname || 'localhost'}:${port}`;
}

function demoMode(): boolean {
  return ['1', 'true'].includes(new URLSearchParams(location.search).get('demo') ?? '');
}

async function build(): Promise<void> {
  const app = document.getElementById('app')!;
  // Finger circles for screen recordings (?touches=1, remembered).
  if (touchesEnabled()) new TouchOverlay();
  const bridge = demoMode() ? new DemoBridge() : new BridgeClient(await bridgeUrl());
  const tf = new TfTree();
  bridge.subscribe('/tf', (m) => tf.add(m));
  bridge.subscribe('/tf_static', (m) => tf.add(m));

  // ---- Title bar, status strip, window tabs ----
  const title = el('span', { class: 'title' }, 'Robot');
  const status = new StatusView(bridge);
  bridge.onLinkState = (s) => status.setLink(s);
  const control = new ControlPanel(bridge);
  control.onControlText = (t) => status.setControl(t);
  const leftToggle = el('button', { class: 'icon', 'aria-label': 'Displays panel' }, '☰');
  const rightToggle = el('button', { class: 'icon', 'aria-label': 'Controls panel' }, '⚙');
  const viewPicker = el('select', { 'aria-label': 'View' },
    el('option', { value: 'top' }, 'Top down'),
    el('option', { value: 'orbit' }, 'Orbit'),
    el('option', { value: 'follow' }, 'Follow robot'));
  const fullscreen = el('button', { class: 'icon', 'aria-label': 'Full screen view' }, '⤢');
  const tabs = el('nav', { class: 'window-tabs' },
    ...WINDOWS.map((w, i) => el('button', { 'data-window': w, ...(i === 0 ? { class: 'active' } : {}) }, w)));
  const titlebar = el('header', { class: 'titlebar' },
    leftToggle, title, status.battery, viewPicker, fullscreen,
    control.titleButtons, rightToggle);

  // ---- Map window: left panel, view, right panel ----
  const viewBox = el('section', { class: 'view' });
  const imageOverlay = el('div', { class: 'thumbs' });
  viewBox.appendChild(imageOverlay);
  const layoutPicker = el('select', { 'aria-label': 'Layout' });
  const saveLayout = el('button', { class: 'add' }, 'Save as…');
  const resetLayout = el('button', { class: 'add', title: 'Back to the robot default' }, 'Reset');
  const left = el('aside', { class: 'panel left' },
    el('section', { class: 'panel-section layouts' },
      el('header', {}, el('h2', {}, 'Layout'), layoutPicker, saveLayout, resetLayout)));
  const right = el('aside', { class: 'panel right' }, control.section);
  const rviz = el('main', { class: 'window rviz' }, left, viewBox, right);
  const statusWindow = el('main', { class: 'window status-window', hidden: '' }, status.page);
  const messages = new MessagesWindow(control, bridge);
  const messagesTab = tabs.querySelector<HTMLElement>('[data-window="Messages"]');
  if (messagesTab) messagesTab.hidden = true; // until the catalog has a messages section
  messages.onPending = (pending) => messagesTab?.classList.toggle('pending', pending);
  app.append(titlebar, status.strip, rviz, statusWindow, messages.element, tabs);

  // Panels: open by default on a wide screen (Mac, iPad landscape), drawers on a phone.
  const wide = window.matchMedia('(min-width: 1100px)').matches;
  const medium = window.matchMedia('(min-width: 700px)').matches;
  app.classList.toggle('left-open', medium);
  app.classList.toggle('right-open', wide);
  leftToggle.addEventListener('click', () => app.classList.toggle('left-open'));
  // The docked gripper camera follows the sticks: on a phone the right
  // column is a drawer, and the camera must not cover the map while it is shut.
  let refreshGripperCamera = (): void => {};
  rightToggle.addEventListener('click', () => {
    app.classList.toggle('right-open');
    refreshGripperCamera();
  });
  fullscreen.addEventListener('click', () => app.classList.toggle('fullscreen'));
  tabs.addEventListener('click', (e) => {
    const w = (e.target as HTMLElement).dataset.window;
    if (!w) return;
    for (const b of tabs.children) b.classList.toggle('active', (b as HTMLElement).dataset.window === w);
    rviz.hidden = w !== 'Map';
    statusWindow.hidden = w !== 'Status';
    messages.element.hidden = w !== 'Messages';
    app.classList.toggle('other-window', w !== 'Map');
  });

  const viewer = new Viewer(viewBox, tf);
  // Demo mode: let screenshot scripts and the curious reach the 3-D view.
  if (bridge instanceof DemoBridge) (window as unknown as { demo: Record<string, unknown> }).demo.viewer = viewer;
  viewPicker.value = viewer.viewMode;
  const navigate = new NavigatePanel(viewer, control, bridge, viewBox);
  navigate.section.hidden = true; // until the catalog says the robot has navigation
  right.append(navigate.section);
  const behaviors = new BehaviorsPanel(control, bridge);
  right.append(behaviors.section);
  control.titleButtons.prepend(behaviors.titleButton);
  const gripper = new GripperPanel(control, bridge);
  const snapshots = new SnapshotTool(control);
  control.titleButtons.prepend(snapshots.titleButton);
  right.append(gripper.section);
  viewPicker.addEventListener('change', () => viewer.setMode(viewPicker.value as ViewMode));

  // ---- Catalog-driven sections, built when the catalog arrives ----
  let catalogJson = '';
  bridge.subscribe(CATALOG_TOPIC, (msg) => {
    if (msg.data === catalogJson) return; // same catalog after a reconnect
    if (catalogJson) {
      toast('The robot catalog changed; reloading.');
      setTimeout(() => location.reload(), 1500);
      return;
    }
    catalogJson = msg.data;
    const catalog = JSON.parse(msg.data) as Catalog;
    const store = new LayoutStore(catalog);
    setFixedFrame(catalog.robot.map_frame);
    setRobotFrame(catalog.robot.base_frame);
    title.textContent = catalog.robot.name;
    document.title = catalog.robot.name;
    control.setCatalog(catalog);
    status.setCatalog(catalog);
    navigate.section.hidden = !catalog.navigation;
    behaviors.setCatalog(catalog);
    gripper.setCatalog(catalog);
    snapshots.setCatalog(catalog); // before the image widgets: they ask for shutters
    if (messagesTab) messagesTab.hidden = !messages.setCatalog(catalog);
    const gripperCamera = new GripperCameraView(catalog, bridge, imageOverlay);
    refreshGripperCamera = () =>
      gripperCamera.show(gripper.open && app.classList.contains('right-open'));
    gripper.section.querySelector('header')?.append(gripperCamera.toggleButton);
    gripper.openListeners.push(() => refreshGripperCamera());
    refreshGripperCamera();
    let centered = viewer.restoredView; // a saved camera wins over map centering
    let sections: ElementsSection[] = [];
    let applying = false;
    // Every change goes straight into the selected layout.
    const save = () => {
      if (!applying) store.save(layoutPicker.value, sections.flatMap((s) => s.state()));
    };
    const ctx: PanelContext = {
      catalog, bridge, viewer, imageOverlay, onChange: save,
      onDisplayCreated: (d) => {
        if (d instanceof OccupancyGridDisplay) { // the first grid centres the view
          d.onFirstGrid = (x, y) => {
            if (!centered) viewer.centerOn(x, y);
            centered = true;
          };
        }
      },
    };
    sections = [new ElementsSection('displays', ctx), new ElementsSection('images', ctx)];
    left.append(...sections.map((s) => s.element), status.details);

    const applyLayout = (r: LoadedLayout) => {
      applying = true;
      for (const s of sections) s.apply(r.elements);
      applying = false;
      resetLayout.hidden = !store.isCatalogLayout(layoutPicker.value);
      if (r.dropped.length) {
        toast(`Removed from layout (no longer on the robot): ${r.dropped.join(', ')}`);
        save();
      }
    };
    const fillLayouts = (selected: string) => {
      layoutPicker.replaceChildren(...store.names().map((n) => el('option', { value: n }, n)));
      layoutPicker.value = selected;
    };
    fillLayouts(store.currentName);
    applyLayout(store.load(layoutPicker.value));
    layoutPicker.addEventListener('change', () => applyLayout(store.load(layoutPicker.value)));
    saveLayout.addEventListener('click', () => {
      const name = prompt('Save this layout as', layoutPicker.value)?.trim();
      if (!name) return;
      store.save(name, sections.flatMap((s) => s.state()));
      fillLayouts(name);
      resetLayout.hidden = !store.isCatalogLayout(name);
      toast(`Saved layout ${name}`);
    });
    resetLayout.addEventListener('click', async () => {
      if (!await ask(`Reset ${layoutPicker.value} to the robot default?`, 'Reset')) return;
      applyLayout(store.reset(layoutPicker.value));
    });
  });

  bridge.start();
}

void build();
