// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Headless check of the demo robot: from several places it must dock, and
// reach goals, without ever bumping into the map (window.demo.bridge.bumps)
// and the lidar and costmap displays must show live (not stale) data.
// Usage: vite preview on 127.0.0.1:4173, then CHROME=<path> node simcheck.mjs
import puppeteer from 'puppeteer-core';

const URL = process.env.URL ?? 'http://127.0.0.1:4173/?demo=1';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.demo?.bridge, { timeout: 10000 });
await new Promise((r) => setTimeout(r, 800));

const cmd = (command, args = {}) => page.evaluate((c, a) =>
  window.demo.bridge.callService('/operator/command', { client_id: 'check', command: c, args_json: JSON.stringify(a) }),
command, args);

let failed = 0;

// Displays: the Lidar (Driving layout) and the Global costmap (Planning)
// live with a green dot after 10 s. The costmap is sent once, as Nav2 does
// when nothing changes, so it must not turn stale.
for (const [layout, ids] of [['Driving', ['scan', 'map']], ['Planning', ['global_costmap']]]) {
  await page.evaluate((name) => {
    const pick = document.querySelector('select[aria-label="Layout"]');
    pick.value = name;
    pick.dispatchEvent(new Event('change'));
  }, layout);
  await new Promise((r) => setTimeout(r, 10000));
  for (const id of ids) {
    const state = await page.evaluate((d) => document.querySelector(`.element[data-id="${d}"] .status-dot`)?.className ?? 'missing', id);
    const ok = state.includes(' ok');
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${layout}: display ${id}: ${state}`);
  }
}
await cmd('take_control', { name: 'check' });
// Keep the owner alive (the bridge drops a silent owner after 10 s).
await page.evaluate(() => setInterval(() => {
  const b = window.demo.bridge; if (b.owner) b.owner.heard = performance.now() / 1000;
}, 1000));

async function run(label, setup, done, timeoutS = 120) {
  await page.evaluate(() => { window.demo.bridge.bumps = 0; });
  const r = await setup();
  if (r && r.success === false) { console.log(`${label}: refused: ${r.message}`); failed++; return; }
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutS * 1000) {
    if (await page.evaluate(done)) break;
    await new Promise((res) => setTimeout(res, 500));
  }
  const s = await page.evaluate(() => { const b = window.demo.bridge; return { x: b.x, y: b.y, bumps: b.bumps, mode: b.mode.kind }; });
  const ok = (await page.evaluate(done)) && s.bumps === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}: ${((Date.now() - t0) / 1000).toFixed(0)} s, at ${s.x.toFixed(2)},${s.y.toFixed(2)}, bumps ${s.bumps}, mode ${s.mode}`);
}

for (const [x, y, yaw] of [[11, 6.5, 90], [12.5, 2.5, 180], [1.2, 6.5, -90], [4.5, 7, 0]]) {
  await page.evaluate((a, b, c) => window.demo.place(a, b, c), x, y, yaw);
  await run(`dock from ${x},${y}`, () => cmd('behavior', { id: 'dock', command: 'start' }),
    () => window.demo.bridge.mode.kind === 'idle' && window.demo.bridge.docked());
}
await run('undock', () => cmd('behavior', { id: 'undock', command: 'start' }), () => window.demo.bridge.mode.kind === 'idle');
await run('goal to the office', () => cmd('set_goal', { x: 12.5, y: 6.5, yaw: 0 }), () => window.demo.bridge.mode.kind === 'idle');
const wall = await cmd('set_goal', { x: 6.05, y: 1, yaw: 0 });
console.log(`${wall.success ? 'FAIL' : 'PASS'} goal inside a wall refused: ${wall.message}`);
if (wall.success) failed++;

await browser.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
