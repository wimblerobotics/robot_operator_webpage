// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Layouts: the elements, their order, enable state and options,
// stored on this device. Every change is saved into the selected layout
// at once, so switching away and back keeps it. The catalog's layouts are
// the starting point; Reset returns one to it.

import type { Catalog, DisplayOptions } from '../catalog';

export interface ElementState {
  id: string;
  enabled: boolean;
  options: DisplayOptions;
}

export interface LoadedLayout {
  elements: ElementState[];
  dropped: string[];
}

const KEY_SAVED = 'robotOperator.layouts';
const KEY_NAME = 'robotOperator.layoutName';
export const DEFAULT_LAYOUT = 'Default';

function read<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export class LayoutStore {
  constructor(private readonly catalog: Catalog) {}

  /** Layout names: catalog layouts first, then the user's. */
  names(): string[] {
    return [...new Set([...Object.keys(this.catalog.layouts), ...Object.keys(this.saved())])];
  }

  get currentName(): string {
    const name = read<string>(KEY_NAME, DEFAULT_LAYOUT);
    return this.names().includes(name) ? name : (this.names()[0] ?? DEFAULT_LAYOUT);
  }

  /** True for a layout shipped by the catalog (it can be reset). */
  isCatalogLayout(name: string): boolean {
    return name in this.catalog.layouts;
  }

  /** Select `name` and return its elements (saved copy, else the catalog's). */
  load(name: string): LoadedLayout {
    localStorage.setItem(KEY_NAME, JSON.stringify(name));
    return this.sanitize(this.saved()[name] ?? this.fromCatalog(name));
  }

  /** Save `elements` as layout `name` and select it. */
  save(name: string, elements: ElementState[]): void {
    const saved = this.saved();
    saved[name] = elements;
    localStorage.setItem(KEY_SAVED, JSON.stringify(saved));
    localStorage.setItem(KEY_NAME, JSON.stringify(name));
  }

  /** Drop the saved copy of a catalog layout and return the catalog's. */
  reset(name: string): LoadedLayout {
    const saved = this.saved();
    delete saved[name];
    localStorage.setItem(KEY_SAVED, JSON.stringify(saved));
    return this.load(name);
  }

  private saved(): Record<string, ElementState[]> {
    return read<Record<string, ElementState[]>>(KEY_SAVED, {});
  }

  private fromCatalog(name: string): ElementState[] {
    const ids = this.catalog.layouts[name]
      ?? this.catalog.displays.filter((d) => d.default_enabled).map((d) => d.id);
    return ids.map((id) => ({ id, enabled: true, options: {} }));
  }

  /** drop elements whose catalog entry is gone, with a notice. */
  private sanitize(elements: ElementState[]): LoadedLayout {
    const known = new Set(this.catalog.displays.map((d) => d.id));
    return {
      elements: elements.filter((e) => known.has(e.id)),
      dropped: elements.filter((e) => !known.has(e.id)).map((e) => e.id),
    };
  }
}
