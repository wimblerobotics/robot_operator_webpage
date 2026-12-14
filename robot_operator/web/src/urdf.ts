// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Minimal URDF reader for the robot model display: links and their visuals
// only. Joints are not needed: robot_state_publisher already puts every
// link on TF, and each link is drawn at its TF frame.

export type Geometry =
  | { kind: 'box'; size: [number, number, number] }
  | { kind: 'cylinder'; radius: number; length: number }
  | { kind: 'sphere'; radius: number }
  | { kind: 'mesh'; filename: string; scale: [number, number, number] };

export interface Visual {
  xyz: [number, number, number];
  rpy: [number, number, number];
  geometry: Geometry;
  rgba: [number, number, number, number] | null;
}

export interface UrdfLink {
  name: string;
  visuals: Visual[];
}

function nums(text: string | null, n: number, fallback: number): number[] {
  const v = (text ?? '').trim().split(/\s+/).filter(Boolean).map(Number);
  return Array.from({ length: n }, (_, i) => (Number.isFinite(v[i]) ? v[i] : fallback));
}

function child(e: Element, tag: string): Element | null {
  for (const c of e.children) if (c.tagName === tag) return c;
  return null;
}

function parseGeometry(g: Element | null): Geometry | null {
  if (!g) return null;
  const shape = g.firstElementChild;
  if (!shape) return null;
  switch (shape.tagName) {
    case 'box':
      return { kind: 'box', size: nums(shape.getAttribute('size'), 3, 0) as [number, number, number] };
    case 'cylinder':
      return {
        kind: 'cylinder',
        radius: Number(shape.getAttribute('radius') ?? 0),
        length: Number(shape.getAttribute('length') ?? 0),
      };
    case 'sphere':
      return { kind: 'sphere', radius: Number(shape.getAttribute('radius') ?? 0) };
    case 'mesh':
      return {
        kind: 'mesh',
        filename: shape.getAttribute('filename') ?? '',
        scale: nums(shape.getAttribute('scale'), 3, 1) as [number, number, number],
      };
    default:
      return null;
  }
}

function rgbaOf(e: Element | null): [number, number, number, number] | null {
  const color = e && child(e, 'color');
  return color ? nums(color.getAttribute('rgba'), 4, 1) as [number, number, number, number] : null;
}

/** Parse URDF XML (already xacro-expanded, as on /robot_description). */
export function parseUrdf(xml: string): UrdfLink[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const robot = doc.documentElement;
  if (robot.tagName !== 'robot') throw new Error('not a URDF <robot>');

  // Named materials at robot level, referenced from visuals by name.
  const materials = new Map<string, [number, number, number, number]>();
  for (const m of robot.children) {
    if (m.tagName !== 'material') continue;
    const rgba = rgbaOf(m);
    if (rgba) materials.set(m.getAttribute('name') ?? '', rgba);
  }

  const links: UrdfLink[] = [];
  for (const link of robot.children) {
    if (link.tagName !== 'link') continue;
    const visuals: Visual[] = [];
    for (const v of link.children) {
      if (v.tagName !== 'visual') continue;
      const geometry = parseGeometry(child(v, 'geometry'));
      if (!geometry) continue;
      const origin = child(v, 'origin');
      const material = child(v, 'material');
      visuals.push({
        xyz: nums(origin?.getAttribute('xyz') ?? null, 3, 0) as [number, number, number],
        rpy: nums(origin?.getAttribute('rpy') ?? null, 3, 0) as [number, number, number],
        geometry,
        rgba: rgbaOf(material) ?? materials.get(material?.getAttribute('name') ?? '') ?? null,
      });
    }
    if (visuals.length) links.push({ name: link.getAttribute('name') ?? '', visuals });
  }
  return links;
}

/** package://pkg/path -> the app server's mesh route (webserver.py). */
export function meshUrl(filename: string): string | null {
  const m = /^package:\/\/([^/]+)\/(.+)$/.exec(filename);
  return m ? `./package/${m[1]}/${m[2]}` : null;
}
