// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Messages window (config `messages`): the robot's chat-style conversation
// (Telegram, Slack, ...) with its question buttons, so a tablet can read and
// answer what the owner's phone sees. The robot's notifier publishes the
// history as JSON on `history_topic` (latched); answers go through
// /operator/command (`message_answer`), which needs control for the config's
// `control_actions`, and the adapter forwards them on `answer_topic`.
// Without the section the tab is hidden.

import type { BridgeClient, RosMessage } from '../bridge';
import type { Catalog } from '../catalog';
import type { ControlPanel } from './control';
import { ask, el, toast } from './dom';

interface Entry {
  id: number;
  time: number;
  from: string;
  text: string;
  buttons: [string, string][][];
  photo: boolean;
  question: boolean;
  answered: string;
  source?: string;
}

export class MessagesWindow {
  readonly element: HTMLElement;
  /** Called with true while a question waits for an answer (tab badge). */
  onPending?: (pending: boolean) => void;
  private readonly list: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly note: HTMLElement;
  private entries: Entry[] = [];
  private stickToBottom = true;
  private viewActions = new Set<string>();
  private readonly quick: HTMLElement;

  constructor(private readonly control: ControlPanel, private readonly bridge: BridgeClient) {
    this.list = el('div', { class: 'messages-list', role: 'log', 'aria-live': 'polite' },
      el('p', { class: 'muted' }, 'No messages yet.'));
    this.input = el('input', {
      type: 'text', placeholder: 'Command',
      'aria-label': 'Command', autocapitalize: 'off', autocomplete: 'off',
    });
    const send = el('button', { class: 'go' }, 'Send');
    this.note = el('span', { class: 'muted messages-note' });
    this.quick = el('div', { class: 'control-buttons messages-quick' });
    const form = el('form', { class: 'messages-form' }, this.input, send);
    this.element = el('main', { class: 'window messages', hidden: '' },
      this.list, el('div', { class: 'messages-bar' }, this.quick, form, this.note));

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const [action, ...rest] = this.input.value.trim().replace(/^\//, '').split(/\s+/);
      if (!action) return;
      void this.answer(action.toLowerCase(), rest.join(' '), true).then((ok) => {
        if (ok) this.input.value = '';
      });
    });
    this.list.addEventListener('scroll', () => {
      const l = this.list;
      this.stickToBottom = l.scrollHeight - l.scrollTop - l.clientHeight < 40;
    });
    control.ownerListeners.push(() => this.render());
  }

  /** True when the robot's config has a messages section. */
  setCatalog(catalog: Catalog): boolean {
    const m = catalog.messages;
    if (!m) return false;
    this.viewActions = new Set(m.view_actions);
    this.input.placeholder = `Command: ${[...m.view_actions, ...m.control_actions].join(', ')}`;
    this.quick.replaceChildren(...m.quick.map((q) => {
      const b = el('button', {}, q.label);
      b.addEventListener('click', () => void this.answer(q.action, q.args, false));
      return b;
    }));
    this.bridge.subscribe(m.history_topic, (msg: RosMessage) => {
      try {
        this.entries = (JSON.parse(msg.data).messages ?? []) as Entry[];
      } catch { return; }
      this.render();
    });
    return true;
  }

  private async answer(action: string, args: string, confirm: boolean): Promise<boolean> {
    const moves = !this.viewActions.has(action);
    if (moves && !this.control.haveControl) {
      toast('Take control to answer that (Drive panel).', 5000);
      return false;
    }
    if (moves && confirm && !(await ask(`Send "${action}" to the robot?`, 'Send'))) return false;
    const r = await this.control.commandResult('message_answer',
      { action, args, name: this.control.deviceName });
    if (r && !r.success) toast(r.message, 5000);
    return r?.success ?? false;
  }

  private render(): void {
    const mine = this.control.haveControl;
    this.note.textContent = mine ? '' : 'View only: take control to answer questions that move the robot.';
    if (this.entries.length === 0) return;
    this.list.replaceChildren(...this.entries.map((e) => this.entryElement(e, mine)));
    if (this.stickToBottom) this.list.scrollTop = this.list.scrollHeight;
    this.onPending?.(this.entries.some((e) => e.question && e.buttons.length > 0 && !e.answered));
  }

  private entryElement(e: Entry, mine: boolean): HTMLElement {
    const robot = e.from === 'robot';
    const when = new Date(e.time * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const meta = el('div', { class: 'meta muted' },
      robot ? `Robot · ${when}` : `${e.from}${e.source === 'app' ? ' (app)' : ''} · ${when}`);
    const body = el('div', { class: 'text' }, e.text);
    const box = el('div', { class: `message ${robot ? 'robot' : 'reply'}${e.question ? ' question' : ''}` },
      meta, body);
    if (e.photo) box.append(el('div', { class: 'muted photo-note' }, '📷 photo (in the chat)'));
    if (e.buttons.length && e.answered) {
      box.append(el('div', { class: 'answered muted' }, `Answered: ${e.answered}`));
    } else if (e.buttons.length) {
      for (const row of e.buttons) {
        box.append(el('div', { class: 'control-buttons' }, ...row.map(([label, action]) => {
          const b = el('button', {}, label);
          if (!mine && !this.viewActions.has(action)) b.classList.add('disabled');
          b.addEventListener('click', () => void this.answer(action, '', false));
          return b;
        })));
      }
    }
    return box;
  }
}
