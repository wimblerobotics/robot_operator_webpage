# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Messages window: a robot's chat-style conversation, answerable from the page (no ROS).

Many robots already talk to their owner through a notifier (Telegram, Slack,
...): alerts, questions with buttons, answers. The optional `messages` section
names two std_msgs/String topics, and the page shows the conversation and
sends answers:

- `history_topic` (robot -> page, latched): JSON
  `{"messages": [{"id", "time", "from", "text", "buttons", "photo",
  "question", "answered"}, ...]}`, newest last; `buttons` are rows of
  `[label, action]`, `from` is `robot` or the answering user, `answered`
  names the button and who pressed it once a question has been answered.
- `answer_topic` (adapter -> robot): JSON `{"action", "args", "user"}`, which
  the notifier handles like one of its own buttons or commands.

Answers go through the adapter's control lock: `view_actions` (look, move
nothing) are open to every page; `control_actions` need control. Anything
else is refused.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import re
from typing import Any

_ACTION = re.compile(r'^[a-z0-9_]+$')
_ARGS = re.compile(r'^[A-Za-z0-9_ .-]*$')


class MessagesConfigError(ValueError):
    """The config's messages section is malformed."""


@dataclass(frozen=True)
class MessagesConfig:
    """Where the conversation is and which answers are allowed."""

    history_topic: str
    answer_topic: str
    view_actions: tuple[str, ...]
    control_actions: tuple[str, ...]
    quick: tuple[dict[str, str], ...]

    def public(self) -> dict[str, Any]:
        """What the page needs (the answer topic stays with the adapter)."""
        return {'history_topic': self.history_topic,
                'view_actions': list(self.view_actions),
                'control_actions': list(self.control_actions),
                'quick': [dict(q) for q in self.quick]}


def _actions(value: Any, key: str) -> tuple[str, ...]:
    if value is None:
        return ()
    if not isinstance(value, list) or not all(isinstance(a, str) and _ACTION.match(a)
                                              for a in value):
        raise MessagesConfigError(f'messages.{key} must be a list of lower_case names')
    return tuple(value)


def parse_messages(e: Any, check_topic) -> MessagesConfig | None:
    """Validate the `messages` section; None when it is absent."""
    if e is None:
        return None
    if not isinstance(e, dict):
        raise MessagesConfigError('messages must be a mapping')
    try:
        history = check_topic(e.get('history_topic'))
        answer = check_topic(e.get('answer_topic'))
    except ValueError as exc:
        raise MessagesConfigError(f'messages: {exc}') from exc
    view = _actions(e.get('view_actions'), 'view_actions')
    control = _actions(e.get('control_actions'), 'control_actions')
    if set(view) & set(control):
        raise MessagesConfigError('messages: an action is both a view and a control action')
    quick = []
    for q in e.get('quick') or []:
        if not isinstance(q, dict) or not q.get('label') or q.get('action') not in view + control:
            raise MessagesConfigError(
                'messages.quick entries need a label and an action listed above')
        args = str(q.get('args', ''))
        if not _ARGS.match(args):
            raise MessagesConfigError(f'messages.quick: bad args {args!r}')
        quick.append({'label': str(q['label']), 'action': q['action'], 'args': args})
    return MessagesConfig(history, answer, view, control, tuple(quick))


def message_answer(config: MessagesConfig, args: dict, is_owner: bool,
                   owner_name: str) -> tuple[bool, str, str]:
    """
    Check a page's answer.

    Returns (ok, message, payload): payload is the JSON for the answer topic,
    empty when the answer is refused.
    """
    action = str(args.get('action', '')).strip().lstrip('/').lower()
    extra = str(args.get('args', '')).strip()[:40]
    if action not in config.view_actions + config.control_actions:
        return False, f'unknown answer {action!r}', ''
    if not _ARGS.match(extra):
        return False, f'bad argument {extra!r}', ''
    if action in config.control_actions and not is_owner:
        return False, 'take control to answer that', ''
    user = (owner_name if is_owner else '') or str(args.get('name', ''))[:40] or 'operator app'
    return True, f'{action} sent', json.dumps({'action': action, 'args': extra, 'user': user})
