// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Takes the manual's screenshots from the web app's demo mode (?demo=1)
// with headless Chromium and writes them to docs/manual/images/.
//
//   cd robot_operator/web && npm run build && npx vite preview --port 4173 &
//   cd tools/screenshots && npm install
//   CHROME=/path/to/chrome-headless-shell node shoot.mjs [http://127.0.0.1:4173/]
//
// CHROME: a Chromium with SwiftShader WebGL, e.g. from
//   npx @puppeteer/browsers install chrome-headless-shell@stable
// Numbered callouts and arrows are drawn into the page before each shot.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:4173/';
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/manual/images');
const CHROME = process.env.CHROME;
if (!CHROME) throw new Error('set CHROME to a Chromium/chrome-headless-shell executable');
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WIDE = { width: 1280, height: 800 };
// Top-down view over the whole demo flat.
const VIEW = { mode: 'top', target: [6.6, 4.4, 0], position: [6.6, 4.399, 17.5] };

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'shell',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});

/** A fresh page in demo mode (clean storage), connected and settled. */
async function open({ viewport = WIDE, query = '', view = VIEW, scale = 1 } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await page.setViewport({ ...viewport, deviceScaleFactor: scale });
  await page.evaluateOnNewDocument((v) => {
    if (!localStorage.getItem('robotOperator.view')) localStorage.setItem('robotOperator.view', JSON.stringify(v));
  }, view);
  await page.goto(`${BASE}?demo=1${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('.status-strip')?.textContent?.includes('linked'));
  await sleep(1500);
  page.context = context;
  return page;
}

async function close(page) {
  await page.context.close();
}

async function click(page, selector) {
  // A toast at the bottom can sit over the button.
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await page.waitForSelector(selector, { visible: true });
  await page.click(selector);
  await sleep(250);
}

async function box(page, selector) {
  const el = await page.waitForSelector(selector);
  return el.boundingBox();
}

/** Screen position of a map point in the 3-D view. */
async function mapToScreen(page, x, y) {
  return page.evaluate((x, y) => {
    const v = window.demo.viewer;
    const r = v.renderer.domElement.getBoundingClientRect();
    const p = v.camera.position.clone().set(x, y, 0).project(v.camera);
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  }, x, y);
}

/**
 * Draw callouts: [{ n, x, y }] numbered circles (page pixels), and arrows
 * [{ from: {x, y}, to: {x, y} }]. Removed by clearMarks().
 */
async function mark(page, { callouts = [], arrows = [] }) {
  await page.evaluate((callouts, arrows) => {
    const layer = document.createElement('div');
    layer.className = 'doc-marks';
    Object.assign(layer.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '99999' });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(innerWidth));
    svg.setAttribute('height', String(innerHeight));
    svg.innerHTML = '<defs><marker id="doc-head" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">'
      + '<path d="M0,0 L8,4 L0,8 z" fill="#e8590c"/></marker></defs>';
    for (const a of arrows) {
      const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      Object.entries({ x1: a.from.x, y1: a.from.y, x2: a.to.x, y2: a.to.y, stroke: '#e8590c',
        'stroke-width': 5, 'stroke-linecap': 'round', 'marker-end': 'url(#doc-head)' })
        .forEach(([k, v]) => l.setAttribute(k, String(v)));
      svg.appendChild(l);
    }
    layer.appendChild(svg);
    for (const c of callouts) {
      const d = document.createElement('div');
      d.textContent = String(c.n);
      Object.assign(d.style, {
        position: 'absolute', left: `${c.x - 13}px`, top: `${c.y - 13}px`, width: '26px', height: '26px',
        borderRadius: '50%', background: '#e8590c', color: '#fff', font: 'bold 15px/26px sans-serif',
        textAlign: 'center', boxShadow: '0 0 0 2px #fff, 0 1px 4px rgba(0,0,0,.5)',
      });
      layer.appendChild(d);
    }
    document.body.appendChild(layer);
  }, callouts, arrows);
}

async function clearMarks(page) {
  await page.evaluate(() => document.querySelectorAll('.doc-marks').forEach((e) => e.remove()));
}

async function shot(page, name, clip) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
  console.log(name, Math.round(fs.statSync(file).size / 1024), 'KB');
}

/** Clip around an element, with padding, kept inside the viewport. */
async function around(page, selector, pad = 6) {
  const b = await box(page, selector);
  const vp = page.viewport();
  const x = Math.max(0, b.x - pad);
  const y = Math.max(0, b.y - pad);
  return { x, y, width: Math.min(vp.width - x, b.width + 2 * pad), height: Math.min(vp.height - y, b.height + 2 * pad) };
}

const RIGHT = 'aside.panel.right';
const CONTROL = '.panel-section.control:not(.gripper)';

async function takeControl(page) {
  await click(page, 'button.take');
  await page.waitForFunction(() => document.querySelector('button.take')?.textContent === 'Release control');
}

async function scrollRightTo(page, selector) {
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'start' }), selector);
  await sleep(300);
}

// ---------------------------------------------------------------------------

{ // Overview, title bar, status strip, tabs
  const page = await open();
  await takeControl(page);
  await page.evaluate(() => window.demo.place(4.2, 3.7, 0));
  await sleep(600);
  const tb = await box(page, 'header.titlebar');
  const strip = await box(page, '.status-strip');
  const left = await box(page, 'aside.panel.left');
  const right = await box(page, RIGHT);
  const tabs = await box(page, 'nav.window-tabs');
  await mark(page, { callouts: [
    { n: 1, x: tb.x + 600, y: tb.y + tb.height / 2 },
    { n: 2, x: strip.x + 330, y: strip.y + strip.height / 2 },
    { n: 3, x: left.x + left.width / 2, y: left.y + 470 },
    { n: 4, x: left.x + left.width + 40, y: left.y + 40 },
    { n: 5, x: right.x + right.width - 24, y: right.y + 14 },
    { n: 6, x: tabs.x + tabs.width / 2 - 80, y: tabs.y + tabs.height / 2 },
  ] });
  await shot(page, 'overview.png');
  await clearMarks(page);

  const q = async (s) => box(page, s);
  const items = [
    ['button[aria-label="Displays panel"]', 1], ['.title', 2], ['.battery', 3], ['select[aria-label="View"]', 4],
    ['button[aria-label="Full screen view"]', 5], ['.snapshot-button', 6], ['button.stop', 7], ['button.estop', 8],
    ['button[aria-label="Controls panel"]', 9],
  ];
  const callouts = [];
  for (const [s, n] of items) {
    const b = await q(`header.titlebar ${s}`);
    callouts.push({ n, x: b.x + b.width / 2, y: tb.y + tb.height + 15 });
  }
  // Callouts go in the strip's place, so hide its text for this shot.
  await page.evaluate(() => { document.querySelector('.status-strip').style.visibility = 'hidden'; });
  await mark(page, { callouts });
  await shot(page, 'titlebar.png', { x: 0, y: 0, width: WIDE.width, height: tb.height + 31 });
  await clearMarks(page);
  await page.evaluate(() => { document.querySelector('.status-strip').style.visibility = ''; });
  await shot(page, 'status-strip.png', { x: 0, y: strip.y - 2, width: 700, height: strip.height + 4 });
  await click(page, 'nav.window-tabs button[data-window="Status"]');
  await shot(page, 'status-window.png', { x: 0, y: 0, width: WIDE.width, height: 420 });
  await click(page, 'nav.window-tabs button[data-window="Map"]');
  await close(page);
}

{ // Displays panel: before/after adding, disabled, options, drag in progress, layouts
  const page = await open();
  const panel = 'aside.panel.left';
  const clipLeft = async (h = 520) => {
    const b = await box(page, panel);
    return { x: 0, y: b.y, width: b.width, height: h };
  };
  const addBtn = await page.$$('aside.panel.left .panel-section .add');
  // [0] Save as, [1] Reset, [2] Displays Add, [3] Images Add
  const displaysAdd = addBtn[2];
  const ab = await displaysAdd.boundingBox();
  await mark(page, { callouts: [{ n: 1, x: ab.x - 16, y: ab.y + ab.height / 2 }] });
  await shot(page, 'displays-before.png', await clipLeft());
  await clearMarks(page);
  await displaysAdd.click();
  await sleep(400);
  await shot(page, 'displays-add-sheet.png', await around(page, '.sheet', 12));
  const [item] = await page.$$('::-p-text(Global costmap)');
  await item.click();
  await sleep(800);
  const row = await box(page, '.element[data-id="global_costmap"]');
  await mark(page, { callouts: [{ n: 2, x: row.x + row.width - 60, y: row.y + row.height / 2 }] });
  await shot(page, 'displays-after.png', await clipLeft());
  await clearMarks(page);

  // Disable the lidar
  await page.click('.element[data-id="scan"] .switch');
  await sleep(500);
  const scanRow = await box(page, '.element[data-id="scan"]');
  await mark(page, { callouts: [{ n: 1, x: scanRow.x + 78, y: scanRow.y + scanRow.height / 2 + 18 }] });
  await shot(page, 'display-disabled.png', await clipLeft(420));
  await clearMarks(page);
  await page.click('.element[data-id="scan"] .switch');
  await sleep(300);

  // Options
  await page.click('.element[data-id="scan"] .title-row button.icon');
  await sleep(400);
  const opened = await box(page, '.element[data-id="scan"]');
  await shot(page, 'display-options.png', { x: 0, y: opened.y - 4, width: opened.width, height: opened.height + 8 });
  await page.click('.element[data-id="scan"] .title-row button.icon');
  await sleep(300);

  // Drag in progress: the Lidar row by its handle, halfway up the list
  const handle = await box(page, '.element[data-id="scan"] .handle');
  const hx = handle.x + handle.width / 2;
  const hy = handle.y + handle.height / 2;
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(hx, hy - i * 8.5); await sleep(30); }
  await sleep(300);
  await mark(page, { arrows: [{ from: { x: hx + 2, y: hy + 6 }, to: { x: hx + 2, y: hy - 82 } }] });
  await shot(page, 'display-drag.png', await clipLeft(420));
  await clearMarks(page);
  await page.mouse.up();
  await sleep(300);

  // Layout picker
  await shot(page, 'layouts.png', await around(page, '.panel-section.layouts', 2));
  await close(page);
}

{ // View modes
  const page = await open();
  await page.evaluate(() => window.demo.place(4.2, 3.7, 0.5));
  await sleep(500);
  const view = await around(page, 'section.view', 0);
  await shot(page, 'view-top.png', view);
  await page.select('select[aria-label="View"]', 'orbit');
  await sleep(1200);
  await shot(page, 'view-orbit.png', view);
  await close(page);
}

{ // Control lock, teleop, E-Stop
  const page = await open();
  const control = await around(page, CONTROL, 2);
  const nobody = { ...control, height: 260 };
  await shot(page, 'control-nobody.png', nobody);
  await takeControl(page);
  await shot(page, 'control-mine.png', nobody);

  // Driving: hold the stick up and a little left
  const stick = await box(page, `${CONTROL} .stick`);
  const cx = stick.x + stick.width / 2;
  const cy = stick.y + stick.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 25, cy - 60, { steps: 5 });
  await sleep(1500);
  await mark(page, { arrows: [{ from: { x: cx, y: cy + 30 }, to: { x: cx - 25, y: cy - 75 } }] });
  await shot(page, 'teleop-stick.png', control);
  await clearMarks(page);
  await page.mouse.up();
  await sleep(300);

  // E-Stop
  await click(page, 'button.estop');
  await sleep(800);
  const rb = await box(page, 'button.rearm');
  const eb = await box(page, 'button.estop');
  await mark(page, { callouts: [{ n: 1, x: eb.x - 12, y: eb.y + eb.height + 10 }, { n: 2, x: rb.x - 2, y: rb.y - 2 }] });
  await shot(page, 'estop.png', { x: WIDE.width - 560, y: 0, width: 560, height: 300 });
  await clearMarks(page);
  await click(page, 'button.rearm');
  await shot(page, 'confirm-rearm.png', await around(page, '.sheet', 12));
  await click(page, '.sheet .sheet-item:not(.cancel)');

  // Another device takes control
  await page.evaluate(() => window.demo.otherDeviceTakesControl('iPad'));
  await sleep(800);
  await shot(page, 'control-other.png', { ...nobody, height: 120 });
  await close(page);
}

{ // Navigate: set pose (drag), goal running
  const page = await open();
  await takeControl(page);
  await page.evaluate(() => window.demo.place(2.0, 1.2, 0));
  await sleep(400);
  await scrollRightTo(page, '.panel-section.navigate');
  await page.click('.panel-section.navigate .control-buttons button:first-child');
  await sleep(300);
  const from = await mapToScreen(page, 4.0, 3.7);
  const to = await mapToScreen(page, 5.0, 3.7);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y); await sleep(40); }
  await page.mouse.up();
  await sleep(500);
  await mark(page, { arrows: [{ from: { x: from.x, y: from.y + 34 }, to: { x: to.x, y: to.y + 34 } }],
    callouts: [{ n: 1, x: from.x - 18, y: from.y + 18 }] });
  const view = await around(page, 'section.view', 0);
  await shot(page, 'set-pose.png', view);
  await clearMarks(page);
  await click(page, '.pick-bar .send');
  await sleep(800);

  await page.click('.panel-section.navigate .control-buttons button:last-child');
  await sleep(300);
  const g0 = await mapToScreen(page, 9.0, 3.7);
  const g1 = await mapToScreen(page, 9.0, 4.4);
  await page.mouse.move(g0.x, g0.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(g0.x, g0.y + ((g1.y - g0.y) * i) / 8); await sleep(40); }
  await page.mouse.up();
  await sleep(300);
  await click(page, '.pick-bar .send');
  await sleep(3500);
  await shot(page, 'goal-running.png', view);
  await close(page);
}

{ // Behaviors
  const page = await open();
  await takeControl(page);
  await page.evaluate(() => window.demo.place(2.0, 1.0, 0));
  await sleep(1200);
  await scrollRightTo(page, '.panel-section.behaviors');
  await shot(page, 'behaviors.png', await around(page, '.panel-section.behaviors', 2));
  await page.click('.panel-section.behaviors .behavior:first-child .go');
  await sleep(400);
  await shot(page, 'behaviors-confirm.png', await around(page, '.sheet', 12));
  await click(page, '.sheet .sheet-item:not(.cancel)');
  await sleep(4000);
  await scrollRightTo(page, '.panel-section.behaviors');
  const pause = await box(page, 'header.titlebar .title-pause');
  await mark(page, { callouts: [{ n: 1, x: pause.x + pause.width / 2, y: pause.y + pause.height + 14 }] });
  await shot(page, 'behavior-running.png');
  await clearMarks(page);
  await close(page);
}

{ // Gripper and its camera
  const page = await open();
  await takeControl(page);
  await scrollRightTo(page, '.panel-section.gripper');
  await page.click('.panel-section.gripper header button.icon');
  await sleep(1500);
  await scrollRightTo(page, '.panel-section.gripper');
  await shot(page, 'gripper.png');
  await close(page);
}

{ // Snapshot sheet
  const page = await open();
  await click(page, '.snapshot-button');
  await shot(page, 'snapshot-sheet.png', await around(page, '.sheet', 12));
  await close(page);
}

{ // Touch overlay while driving
  const page = await open({ query: '&touches=1' });
  await takeControl(page);
  const stick = await box(page, `${CONTROL} .stick`);
  const cx = stick.x + stick.width / 2;
  const cy = stick.y + stick.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) { await page.mouse.move(cx + i * 4, cy - i * 5); await sleep(25); }
  await sleep(100);
  await shot(page, 'touches.png', await around(page, CONTROL, 2));
  await page.mouse.up();
  await close(page);
}

{ // Link lost
  const page = await open();
  await page.evaluate(() => window.demo.dropLink(30));
  await sleep(800);
  await shot(page, 'link-lost.png', { x: 0, y: 0, width: 700, height: 80 });
  await close(page);
}

{ // Phone layout
  const phone = { width: 390, height: 844 };
  const page = await open({ viewport: phone, view: { mode: 'top', target: [3.5, 3, 0], position: [3.5, 2.999, 14] }, scale: 1 });
  await shot(page, 'phone.png');
  await close(page);
}

await browser.close();
