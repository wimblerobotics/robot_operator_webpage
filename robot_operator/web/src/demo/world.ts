// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// The demo robot's made-up world: a small flat with four rooms, doorways
// and some furniture, as an occupancy grid, plus a ray caster for the
// simulated lidar and camera. Nothing here is a real place.

export const RESOLUTION = 0.05;          // m per cell
export const ORIGIN = { x: -1, y: -1 };  // map coordinates of cell (0, 0)
export const WIDTH = 320;                // cells (16 m)
export const HEIGHT = 220;               // cells (11 m)

type Rect = [number, number, number, number]; // x0, y0, x1, y1 in metres

// Walls are 10 cm thick; the flat spans x 0..14, y 0..9.
const WALLS: Rect[] = [
  [0, 0, 14, 0.1], [0, 8.9, 14, 9], [0, 0, 0.1, 9], [13.9, 0, 14, 9],  // outside
  [6, 0, 6.1, 3.2], [6, 4.2, 6.1, 9],      // between the left and right halves (door at y 3.2-4.2)
  [0, 5, 2.4, 5.1], [3.4, 5, 6, 5.1],      // living room / bedroom (door at x 2.4-3.4)
  [6.1, 4.5, 9, 4.6], [10, 4.5, 14, 4.6],  // kitchen / office (door at x 9-10)
];
const FURNITURE: Rect[] = [
  [0.4, 2.2, 1.3, 4.4],    // sofa
  [3.2, 1.6, 4.4, 2.4],    // coffee table
  [0.3, 7.2, 2.3, 8.7],    // bed
  [4.6, 8.2, 5.8, 8.8],    // wardrobe
  [11.8, 0.3, 13.7, 1.0],  // kitchen counter
  [8.0, 1.8, 9.2, 2.8],    // kitchen table
  [11.6, 7.6, 13.6, 8.6],  // desk
];

/** Where the demo robot charges (it starts there), facing +x. */
export const DOCK = { x: 0.75, y: 0.75, yaw: 0 };

/** Patrol waypoints, through the doorways. */
export const PATROL_ROUTE: { x: number; y: number }[] = [
  { x: 2.0, y: 1.0 }, { x: 2.9, y: 4.0 }, { x: 2.9, y: 6.5 }, { x: 2.9, y: 4.0 },
  { x: 5.0, y: 3.7 }, { x: 7.5, y: 3.7 }, { x: 9.5, y: 3.7 }, { x: 9.5, y: 6.5 },
  { x: 9.5, y: 3.7 }, { x: 5.0, y: 3.7 }, { x: 2.9, y: 4.0 }, { x: 2.0, y: 1.0 },
];

let grid: Int8Array | null = null;

/** The occupancy grid (row-major from the origin; 100 occupied, 0 free). */
export function occupancy(): Int8Array {
  if (grid) return grid;
  grid = new Int8Array(WIDTH * HEIGHT).fill(-1);
  const inside = (x: number, y: number) => x > 0 && x < 14 && y > 0 && y < 9;
  for (let j = 0; j < HEIGHT; j++) {
    for (let i = 0; i < WIDTH; i++) {
      const x = ORIGIN.x + (i + 0.5) * RESOLUTION;
      const y = ORIGIN.y + (j + 0.5) * RESOLUTION;
      if (inside(x, y)) grid[j * WIDTH + i] = 0;
    }
  }
  for (const [x0, y0, x1, y1] of [...WALLS, ...FURNITURE]) {
    for (let y = y0; y < y1; y += RESOLUTION / 2) {
      for (let x = x0; x < x1; x += RESOLUTION / 2) {
        const i = Math.floor((x - ORIGIN.x) / RESOLUTION);
        const j = Math.floor((y - ORIGIN.y) / RESOLUTION);
        if (i >= 0 && j >= 0 && i < WIDTH && j < HEIGHT) grid[j * WIDTH + i] = 100;
      }
    }
  }
  return grid;
}

/** A costmap-like copy: obstacles grown by the robot radius, with a falloff. */
export function costmap(): Int8Array {
  const g = occupancy();
  const out = new Int8Array(WIDTH * HEIGHT);
  const reach = 12; // cells (60 cm)
  for (let j = 0; j < HEIGHT; j++) {
    for (let i = 0; i < WIDTH; i++) {
      if (g[j * WIDTH + i] !== 100) continue;
      for (let dj = -reach; dj <= reach; dj++) {
        for (let di = -reach; di <= reach; di++) {
          const ii = i + di;
          const jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= WIDTH || jj >= HEIGHT) continue;
          const d = Math.hypot(di, dj) * RESOLUTION;
          const cost = d < 0.25 ? 99 : Math.max(0, Math.round(98 * Math.exp(-6 * (d - 0.25))));
          const k = jj * WIDTH + ii;
          if (cost > out[k]) out[k] = cost;
        }
      }
      out[j * WIDTH + i] = 100;
    }
  }
  return out;
}

export function occupied(x: number, y: number): boolean {
  const i = Math.floor((x - ORIGIN.x) / RESOLUTION);
  const j = Math.floor((y - ORIGIN.y) / RESOLUTION);
  if (i < 0 || j < 0 || i >= WIDTH || j >= HEIGHT) return true;
  return occupancy()[j * WIDTH + i] === 100;
}

/** Distance to the first occupied cell along a ray (max if none). */
export function raycast(x: number, y: number, angle: number, max: number): number {
  const step = RESOLUTION / 2;
  const dx = Math.cos(angle) * step;
  const dy = Math.sin(angle) * step;
  let px = x;
  let py = y;
  for (let d = 0; d < max; d += step) {
    if (occupied(px, py)) return d;
    px += dx;
    py += dy;
  }
  return max;
}

/** How many of 16 points on the body's rim (radius r) are in an obstacle. */
export function bodyHits(x: number, y: number, r = 0.2): number {
  let n = 0;
  for (let a = 0; a < 2 * Math.PI; a += Math.PI / 8) {
    if (occupied(x + r * Math.cos(a), y + r * Math.sin(a))) n++;
  }
  return n;
}

/** True if the robot's body (radius r) fits at x, y. */
export function free(x: number, y: number, r = 0.2): boolean {
  return bodyHits(x, y, r) === 0 && !occupied(x, y);
}

// ---- path planning ------------------------------------------------------

/** Cost added per metre through cells near obstacles (keeps paths centred). */
const NEAR_WALL_PENALTY = 3;

let passable: Uint8Array | null = null; // 2: clear, 1: body fits but close, 0: blocked
let nearCost: Float32Array | null = null;

function planGrid(): { pass: Uint8Array; near: Float32Array } {
  if (passable && nearCost) return { pass: passable, near: nearCost };
  const cost = costmap();
  passable = new Uint8Array(WIDTH * HEIGHT);
  nearCost = new Float32Array(WIDTH * HEIGHT);
  for (let j = 0; j < HEIGHT; j++) {
    for (let i = 0; i < WIDTH; i++) {
      const k = j * WIDTH + i;
      const c = cost[k];
      const x = ORIGIN.x + (i + 0.5) * RESOLUTION;
      const y = ORIGIN.y + (j + 0.5) * RESOLUTION;
      // costmap() marks everything within 25 cm of an obstacle 99: the
      // planner keeps that clearance (body radius 20 cm plus a margin).
      if (c < 99 && occupancy()[k] === 0) passable[k] = 2;
      else if (occupancy()[k] === 0 && free(x, y)) passable[k] = 1;
      nearCost[k] = Math.max(0, c) / 98;
    }
  }
  return { pass: passable, near: nearCost };
}

function cellOf(x: number, y: number): [number, number] {
  return [Math.floor((x - ORIGIN.x) / RESOLUTION), Math.floor((y - ORIGIN.y) / RESOLUTION)];
}

function centre(i: number, j: number): { x: number; y: number } {
  return { x: ORIGIN.x + (i + 0.5) * RESOLUTION, y: ORIGIN.y + (j + 0.5) * RESOLUTION };
}

/** True if the straight segment keeps the planner's clearance everywhere. */
export function clearLine(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  const { pass } = planGrid();
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (RESOLUTION / 2)));
  for (let s = 0; s <= n; s++) {
    const [i, j] = cellOf(a.x + ((b.x - a.x) * s) / n, a.y + ((b.y - a.y) * s) / n);
    if (i < 0 || j < 0 || i >= WIDTH || j >= HEIGHT || pass[j * WIDTH + i] !== 2) return false;
  }
  return true;
}

/**
 * A* over the map from (x0, y0) to (x1, y1), 8-connected, through cells at
 * least 25 cm from any obstacle (cells where the body still fits
 * are allowed only at a high cost, so a robot that ended up near a wall can
 * get out). Returns the waypoints after the start, shortened where a straight
 * line is clear, or null if there is no way.
 */
export function planPath(x0: number, y0: number, x1: number, y1: number): { x: number; y: number }[] | null {
  const { pass, near } = planGrid();
  const [si, sj] = cellOf(x0, y0);
  const [gi, gj] = cellOf(x1, y1);
  const inside = (i: number, j: number) => i >= 0 && j >= 0 && i < WIDTH && j < HEIGHT;
  if (!inside(si, sj) || !inside(gi, gj) || !pass[gj * WIDTH + gi]) return null;
  const start = sj * WIDTH + si;
  const goal = gj * WIDTH + gi;
  const g = new Float32Array(WIDTH * HEIGHT).fill(Infinity);
  const from = new Int32Array(WIDTH * HEIGHT).fill(-1);
  const closed = new Uint8Array(WIDTH * HEIGHT);
  const h = (k: number) => Math.hypot((k % WIDTH) - gi, Math.floor(k / WIDTH) - gj) * RESOLUTION;
  // Binary heap of [f, cell].
  const heap: [number, number][] = [];
  const push = (f: number, k: number) => {
    heap.push([f, k]);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (heap[p][0] <= heap[c][0]) break;
      [heap[p], heap[c]] = [heap[c], heap[p]];
      c = p;
    }
  };
  const pop = (): [number, number] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let c = 0;
      for (;;) {
        const l = 2 * c + 1;
        const r = l + 1;
        let m = c;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === c) break;
        [heap[m], heap[c]] = [heap[c], heap[m]];
        c = m;
      }
    }
    return top;
  };
  g[start] = 0;
  push(h(start), start);
  const steps = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  while (heap.length) {
    const [, k] = pop();
    if (closed[k]) continue;
    closed[k] = 1;
    if (k === goal) break;
    const i = k % WIDTH;
    const j = Math.floor(k / WIDTH);
    for (const [di, dj] of steps) {
      const ni = i + di;
      const nj = j + dj;
      if (!inside(ni, nj)) continue;
      const nk = nj * WIDTH + ni;
      if (!pass[nk] || closed[nk]) continue;
      // No corner cutting past a blocked cell.
      if (di && dj && (!pass[j * WIDTH + ni] || !pass[nj * WIDTH + i])) continue;
      const len = (di && dj ? Math.SQRT2 : 1) * RESOLUTION;
      const step = len * (1 + NEAR_WALL_PENALTY * near[nk] + (pass[nk] === 1 ? 50 : 0));
      if (g[k] + step < g[nk]) {
        g[nk] = g[k] + step;
        from[nk] = k;
        push(g[nk] + h(nk), nk);
      }
    }
  }
  if (!closed[goal]) return null;
  const cells: number[] = [];
  for (let k = goal; k !== start && k >= 0; k = from[k]) cells.push(k);
  cells.reverse();
  const points = cells.map((k) => centre(k % WIDTH, Math.floor(k / WIDTH)));
  points[points.length - 1] = { x: x1, y: y1 };
  // Shorten: from each kept point, jump to the furthest point in clear view.
  const out: { x: number; y: number }[] = [];
  let here = { x: x0, y: y0 };
  let idx = 0;
  while (idx < points.length) {
    let far = idx;
    for (let t = points.length - 1; t > idx; t--) {
      if (clearLine(here, points[t])) { far = t; break; }
    }
    out.push(points[far]);
    here = points[far];
    idx = far + 1;
  }
  return out;
}
