// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Tiny DOM helpers (no UI framework: the app is small and must load fast
// on a phone).

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

/** Short message at the bottom of the screen. */
export function toast(text: string, ms = 4000): void {
  const t = el('div', { class: 'toast', role: 'status' }, text);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

/** Pick one item from a list in a popup sheet; resolves null on cancel. */
export function pick(title: string, items: { label: string; value: string }[]): Promise<string | null> {
  return new Promise((resolve) => {
    const sheet = el('div', { class: 'sheet-backdrop' });
    const box = el('div', { class: 'sheet', role: 'dialog', 'aria-label': title }, el('h3', {}, title));
    const done = (v: string | null) => {
      sheet.remove();
      resolve(v);
    };
    for (const it of items) {
      const b = el('button', { class: 'sheet-item' }, it.label);
      b.addEventListener('click', () => done(it.value));
      box.appendChild(b);
    }
    if (items.length === 0) box.appendChild(el('p', { class: 'muted' }, 'Nothing to add.'));
    const cancel = el('button', { class: 'sheet-item cancel' }, 'Cancel');
    cancel.addEventListener('click', () => done(null));
    box.appendChild(cancel);
    sheet.addEventListener('click', (e) => { if (e.target === sheet) done(null); });
    sheet.appendChild(box);
    document.body.appendChild(sheet);
  });
}

/**
 * Ask a yes/no question in a popup sheet. Unlike window.confirm() it does
 * not block the page, so the control heartbeat keeps going while the
 * operator reads it (a blocked page lost control after 3 s).
 */
export function ask(question: string, yes = 'OK'): Promise<boolean> {
  return new Promise((resolve) => {
    const sheet = el('div', { class: 'sheet-backdrop' });
    const box = el('div', { class: 'sheet', role: 'alertdialog', 'aria-label': question },
      el('h3', {}, question));
    const done = (v: boolean) => {
      sheet.remove();
      document.removeEventListener('keydown', onKey);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') done(false);
      else if (e.key === 'Enter') done(true);
    };
    const ok = el('button', { class: 'sheet-item' }, yes);
    ok.addEventListener('click', () => done(true));
    const cancel = el('button', { class: 'sheet-item cancel' }, 'Cancel');
    cancel.addEventListener('click', () => done(false));
    box.append(ok, cancel);
    sheet.addEventListener('click', (e) => { if (e.target === sheet) done(false); });
    sheet.appendChild(box);
    document.body.appendChild(sheet);
    document.addEventListener('keydown', onKey);
    ok.focus();
  });
}
