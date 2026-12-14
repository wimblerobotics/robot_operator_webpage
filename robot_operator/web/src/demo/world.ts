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

/** True if the robot's body (radius r) fits at x, y. */
export function free(x: number, y: number, r = 0.2): boolean {
  for (let a = 0; a < 2 * Math.PI; a += Math.PI / 8) {
    if (occupied(x + r * Math.cos(a), y + r * Math.sin(a))) return false;
  }
  return !occupied(x, y);
}
