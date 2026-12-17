# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Messages window: config checks and answers guarded by the control lock."""

import json

import pytest
from robot_operator.catalog import CatalogError, parse_catalog
from robot_operator.messages import message_answer

SECTION = {
    'history_topic': '/notifier/messages', 'answer_topic': '/notifier/answer',
    'view_actions': ['ok', 'status', 'photo'], 'control_actions': ['retry', 'stop'],
    'quick': [{'label': 'Photo', 'action': 'photo', 'args': 'front'}],
}


def catalog(messages=SECTION):
    return parse_catalog({'messages': messages} if messages is not None else {})


def test_section_is_optional_and_whitelisted():
    assert catalog(None).messages is None
    c = catalog()
    assert '^/notifier/messages$' in c.topic_whitelist()
    public = json.loads(c.to_json())['messages']
    assert public['history_topic'] == '/notifier/messages'
    assert 'answer_topic' not in public   # the page never publishes it
    assert public['quick'] == [{'label': 'Photo', 'action': 'photo', 'args': 'front'}]


@pytest.mark.parametrize('bad', [
    {**SECTION, 'history_topic': 'relative'},
    {**SECTION, 'control_actions': ['ok']},          # both kinds
    {**SECTION, 'view_actions': ['Bad Name']},
    {**SECTION, 'quick': [{'label': 'X', 'action': 'reboot'}]},
])
def test_bad_sections_are_refused(bad):
    with pytest.raises(CatalogError):
        catalog(bad)


def test_control_actions_need_control():
    m = catalog().messages
    ok, message, payload = message_answer(m, {'action': 'retry'}, False, '')
    assert not ok and 'take control' in message and payload == ''
    ok, _, payload = message_answer(m, {'action': '/Retry'}, True, 'iPad')
    assert ok and json.loads(payload) == {'action': 'retry', 'args': '', 'user': 'iPad'}


def test_view_actions_are_open_and_args_checked():
    m = catalog().messages
    ok, _, payload = message_answer(m, {'action': 'photo', 'args': 'front', 'name': 'phone'},
                                    False, '')
    assert ok and json.loads(payload)['user'] == 'phone'
    assert not message_answer(m, {'action': 'photo', 'args': 'a;b'}, False, '')[0]
    assert not message_answer(m, {'action': 'reboot'}, True, 'iPad')[0]


def test_image_rotation():
    c = parse_catalog({'images': [{'device': 'Gripper', 'types': [
        {'id': 'g', 'name': 'raw', 'topic': '/g/image/compressed', 'rotate_deg': 180}]}]})
    assert c.display('g').options == {'rotate_deg': 180}
    with pytest.raises(CatalogError):
        parse_catalog({'images': [{'device': 'Gripper', 'types': [
            {'id': 'g', 'name': 'raw', 'topic': '/g/image/compressed', 'rotate_deg': 90}]}]})
