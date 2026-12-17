# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Robot configuration for the operator app (one YAML file, see config/).

Everything robot-specific comes from this file: the displays and images the
page may show, status topics, the velocity topic and its caps, E-Stop and
STOP, navigation, behaviors, camera snapshots and the gripper. The
foxglove_bridge whitelists are generated from it, so the page can reach
nothing the robot's owner did not list.

Pure Python, no ROS imports, so it is unit-tested without a graph and used
from the launch file before any node starts.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import re
from typing import Any

from robot_operator.behaviors import BehaviorConfigError, BehaviorSpec, parse_behaviors
from robot_operator.gripper import GripperConfig, GripperConfigError, parse_gripper
from robot_operator.messages import MessagesConfig, MessagesConfigError, parse_messages
from robot_operator.snapshots import parse_snapshots, SnapshotConfig, SnapshotConfigError
import yaml

QOS_KINDS = ('sensor_data', 'reliable', 'latched')
DISPLAY_TYPES = ('OccupancyGrid', 'LaserScan', 'PointCloud2', 'Path', 'PoseWithCovariance',
                 'PoseStamped', 'Odometry', 'MarkerArray', 'RobotModel')
DISPLAY_OPTIONS = ('color', 'size', 'alpha')
STATUS_ITEM_TYPES = ('bool', 'string')
RELAY_PREFIX = '/operator'
# Topics the adapter publishes and the bridge must always carry.
ADAPTER_TOPICS = ('/operator/catalog', '/operator/control_owner', '/operator/goal',
                  '/operator/behaviors', '/operator/gripper')
ALWAYS_TOPICS = ('/tf', '/tf_static')
TELEOP_TOPIC = '/operator/teleop'
GRIPPER_JOG_TOPIC = '/operator/gripper_jog'
# A regex no topic name matches. foxglove_bridge rejects an empty string
# array from launch, so "allow nothing" is this one pattern.
MATCH_NOTHING = '(?!)'

DEFAULT_TELEOP = {
    'max_linear_mps': 0.4, 'max_angular_rps': 1.0,
    'heartbeat_timeout_s': 0.25, 'owner_timeout_s': 10.0,
}


class CatalogError(ValueError):
    """The configuration file is malformed."""


@dataclass(frozen=True)
class Display:
    """One display entry, from `displays` or one `images` type."""

    id: str                   # noqa: A003 (matches the YAML key)
    name: str
    section: str              # 'displays' or 'images'
    type: str                 # noqa: A003 (matches the YAML key)
    topics: tuple[str, ...]
    qos: str
    stale_after_s: float
    max_rate_hz: float | None = None
    device: str | None = None
    options: dict[str, Any] = field(default_factory=dict)
    default_enabled: bool = False

    @property
    def relayed(self) -> bool:
        """True when operator_adapter republishes the topics at a capped rate."""
        return self.max_rate_hz is not None

    def app_topics(self) -> tuple[str, ...]:
        """Topics the app subscribes to: the relay copies when rate-capped."""
        if self.relayed:
            return tuple(relay_topic(t) for t in self.topics)
        return self.topics


@dataclass(frozen=True)
class Network:
    """Where the web page and foxglove_bridge listen."""

    address: str = '127.0.0.1'
    subnet: str = ''
    bridge_port: int = 8765
    web_port: int = 8080


@dataclass(frozen=True)
class Teleop:
    """The velocity topic the adapter drives and its caps."""

    cmd_vel_topic: str = '/cmd_vel_teleop'
    stamped: bool = False
    caps: dict[str, float] = field(default_factory=lambda: dict(DEFAULT_TELEOP))


@dataclass(frozen=True)
class Safety:
    """E-Stop, re-arm and what STOP cancels."""

    estop_service: str = ''
    rearm_service: str = ''
    cancel_actions: tuple[str, ...] = ()


@dataclass(frozen=True)
class Navigation:
    """Set pose and Set goal endpoints."""

    initial_pose_topic: str = '/initialpose'
    navigate_action: str = '/navigate_to_pose'
    xy_stddev_m: float = 0.5
    yaw_stddev_deg: float = 15.0


@dataclass(frozen=True)
class Catalog:
    """The whole configuration, validated."""

    displays: tuple[Display, ...]
    layouts: dict[str, tuple[str, ...]]
    robot: dict[str, str] = field(default_factory=lambda: {
        'name': 'Robot', 'map_frame': 'map', 'base_frame': 'base_link'})
    network: Network = field(default_factory=Network)
    status: dict[str, Any] = field(default_factory=dict)
    teleop: Teleop = field(default_factory=Teleop)
    safety: Safety = field(default_factory=Safety)
    navigation: Navigation | None = None
    behaviors: tuple[BehaviorSpec, ...] = ()
    docked_topic: str = ''
    gripper: GripperConfig | None = None
    snapshots: SnapshotConfig | None = None
    messages: MessagesConfig | None = None

    def display(self, display_id: str) -> Display:
        """Return the display with this id."""
        for d in self.displays:
            if d.id == display_id:
                return d
        raise KeyError(display_id)

    def relays(self) -> list[tuple[str, str, str, float]]:
        """Return (source, relay copy, qos, max_rate_hz) for each rate-capped topic."""
        return [(t, relay_topic(t), d.qos, d.max_rate_hz)
                for d in self.displays if d.relayed for t in d.topics]

    def status_topics(self) -> list[str]:
        """Topics the title bar and status strip read."""
        s = self.status
        topics = [*ALWAYS_TOPICS, *s.get('extra_topics', ())]
        topics += [t for t in (s.get('battery_topic'), s.get('estop_state_topic')) if t]
        topics += [i['topic'] for i in s.get('items', ())]
        if self.messages:
            topics.append(self.messages.history_topic)
        return topics

    def topic_whitelist(self) -> list[str]:
        """Return anchored regexes for every topic the bridge may carry."""
        topics = set(ADAPTER_TOPICS) | set(self.status_topics())
        for d in self.displays:
            topics.update(d.app_topics())
        return [_exact(t) for t in sorted(topics)]

    def open_services(self) -> list[str]:
        """Robot services any page may call directly (only the E-Stop)."""
        return [self.safety.estop_service] if self.safety.estop_service else []

    def service_whitelist(self) -> list[str]:
        """Return regexes for the services clients may call.

        Only the E-Stop and the adapter's own services: the robot's behavior
        and navigation endpoints are called by the adapter after it checks
        the control lock, never by a client directly.
        """
        return [_exact(s) for s in self.open_services()] + [
            '^' + re.escape(RELAY_PREFIX + '/') + '.*$']

    def client_topics(self) -> list[str]:
        """Topics a client may publish: the adapter's stick topics only."""
        return [TELEOP_TOPIC] + ([GRIPPER_JOG_TOPIC] if self.gripper else [])

    def client_topic_whitelist(self) -> list[str]:
        """Return regexes for topics clients may publish."""
        return [_exact(t) for t in self.client_topics()]

    def to_json(self) -> str:
        """Serialize what the app needs (published on /operator/catalog)."""
        def display_json(d: Display) -> dict[str, Any]:
            return {
                'id': d.id, 'name': d.name, 'section': d.section, 'type': d.type,
                'device': d.device, 'topics': list(d.app_topics()),
                'stale_after_s': d.stale_after_s, 'max_rate_hz': d.max_rate_hz,
                'options': d.options, 'default_enabled': d.default_enabled,
            }
        status = {
            'battery_topic': self.status.get('battery_topic') or None,
            'estop_state_topic': self.status.get('estop_state_topic') or None,
            'items': list(self.status.get('items', ())),
        }
        return json.dumps({
            'version': 2,
            'robot': self.robot,
            'displays': [display_json(d) for d in self.displays],
            'layouts': {k: list(v) for k, v in self.layouts.items()},
            'status': status,
            'behaviors': [b.public() for b in self.behaviors],
            'docking': bool(self.docked_topic),
            'estop_service': self.safety.estop_service or None,
            'rearm': bool(self.safety.estop_service or self.safety.rearm_service),
            'navigation': self.navigation is not None,
            'teleop': self.teleop.caps,
            'gripper': self.gripper.public() if self.gripper else None,
            'snapshots': self.snapshots.public() if self.snapshots else None,
            'messages': self.messages.public() if self.messages else None,
        }, sort_keys=True)


def relay_topic(topic: str) -> str:
    """Return the adapter's rate-capped copy of `topic` (/scan -> /operator/scan)."""
    return RELAY_PREFIX + topic


def load_catalog(path: str) -> Catalog:
    """Load and validate a configuration file.

    Raises:
        CatalogError: on a missing field, bad value, duplicate id or a layout
            that names an unknown display.
    """
    with open(path, encoding='utf-8') as f:
        doc = yaml.safe_load(f) or {}
    return parse_catalog(doc)


def parse_catalog(doc: dict[str, Any]) -> Catalog:
    """Validate an already-parsed configuration document (see load_catalog)."""
    if not isinstance(doc, dict):
        raise CatalogError('the configuration must be a YAML mapping')
    displays = [_parse_display(e) for e in doc.get('displays') or []]
    for group in doc.get('images') or []:
        device = _require(group, 'device', 'images entry')
        for e in _require(group, 'types', f'images {device}'):
            displays.append(_parse_image(e, device))

    seen: set[str] = set()
    for d in displays:
        if d.id in seen:
            raise CatalogError(f'duplicate display id {d.id!r}')
        seen.add(d.id)

    layouts: dict[str, tuple[str, ...]] = {}
    for name, ids in (doc.get('layouts') or {}).items():
        unknown = [i for i in ids if i not in seen]
        if unknown:
            raise CatalogError(f'layout {name!r} names unknown displays {unknown}')
        layouts[str(name)] = tuple(ids)

    robot = doc.get('robot') or {}
    robot = {
        'name': str(robot.get('name') or 'Robot'),
        'map_frame': str(robot.get('map_frame') or 'map'),
        'base_frame': str(robot.get('base_frame') or 'base_link'),
    }
    try:
        gripper = parse_gripper(doc.get('gripper'))
        image_ids = {d.id for d in displays if d.section == 'images'}
        snapshots = parse_snapshots(doc.get('snapshots'), image_ids, robot['map_frame'],
                                    robot['base_frame'])
        behaviors = parse_behaviors(doc.get('behaviors'))
        messages = parse_messages(doc.get('messages'), _check_topic)
    except (GripperConfigError, SnapshotConfigError, BehaviorConfigError,
            MessagesConfigError) as e:
        raise CatalogError(str(e)) from e
    docked_topic = _optional_topic(doc.get('docked_topic'))
    if any(b.allowed_when for b in behaviors) and not docked_topic:
        raise CatalogError('behaviors use allowed_when but docked_topic is not set')
    return Catalog(
        displays=tuple(displays), layouts=layouts, robot=robot,
        network=_parse_network(doc.get('network') or {}),
        status=_parse_status(doc.get('status') or {}),
        teleop=_parse_teleop(doc.get('teleop') or {}),
        safety=_parse_safety(doc.get('safety') or {}),
        navigation=_parse_navigation(doc.get('navigation')),
        behaviors=behaviors, docked_topic=docked_topic,
        gripper=gripper, snapshots=snapshots, messages=messages)


def _parse_network(e: dict[str, Any]) -> Network:
    try:
        net = Network(address=str(e.get('address') or '127.0.0.1'),
                      subnet=str(e.get('subnet') or ''),
                      bridge_port=int(e.get('bridge_port', 8765)),
                      web_port=int(e.get('web_port', 8080)))
    except (TypeError, ValueError) as err:
        raise CatalogError(f'network: {err}') from err
    if net.address == 'auto' and not net.subnet:
        raise CatalogError('network: address auto needs a subnet')
    return net


def _parse_status(e: dict[str, Any]) -> dict[str, Any]:
    items = []
    for item in e.get('items') or []:
        name = _require(item, 'name', 'status item')
        kind = item.get('type', 'string')
        if kind not in STATUS_ITEM_TYPES:
            raise CatalogError(f'status item {name!r}: type must be one of {STATUS_ITEM_TYPES}')
        entry = {'name': str(name), 'topic': _check_topic(_require(item, 'topic', name)),
                 'type': kind}
        if kind == 'bool':
            entry['alert_when'] = bool(item.get('alert_when', True))
            entry['alert'] = str(item.get('alert') or name)
        items.append(entry)
    return {
        'battery_topic': _optional_topic(e.get('battery_topic')),
        'estop_state_topic': _optional_topic(e.get('estop_state_topic')),
        'items': tuple(items),
        'extra_topics': tuple(_check_topic(t) for t in e.get('extra_topics') or []),
    }


def _parse_teleop(e: dict[str, Any]) -> Teleop:
    caps = dict(DEFAULT_TELEOP)
    for key in DEFAULT_TELEOP:
        if key in e:
            try:
                caps[key] = float(e[key])
            except (TypeError, ValueError) as err:
                raise CatalogError(f'teleop: {key} must be a number') from err
            if caps[key] <= 0:
                raise CatalogError(f'teleop: {key} must be > 0')
    return Teleop(cmd_vel_topic=_check_topic(e.get('cmd_vel_topic') or '/cmd_vel_teleop'),
                  stamped=bool(e.get('stamped', False)), caps=caps)


def _parse_safety(e: dict[str, Any]) -> Safety:
    return Safety(estop_service=_optional_topic(e.get('estop_service')),
                  rearm_service=_optional_topic(e.get('rearm_service')),
                  cancel_actions=tuple(_check_topic(a) for a in e.get('cancel_actions') or []))


def _parse_navigation(e: dict[str, Any] | None) -> Navigation | None:
    if not e:
        return None
    try:
        return Navigation(
            initial_pose_topic=_check_topic(e.get('initial_pose_topic') or '/initialpose'),
            navigate_action=_check_topic(e.get('navigate_action') or '/navigate_to_pose'),
            xy_stddev_m=float(e.get('xy_stddev_m', 0.5)),
            yaw_stddev_deg=float(e.get('yaw_stddev_deg', 15.0)))
    except (TypeError, ValueError) as err:
        raise CatalogError(f'navigation: {err}') from err


# Published only when they change (a map, a costmap with nothing new, a
# robot description): silence means "unchanged", so they never go stale
# unless the entry sets stale_after_s.
ON_CHANGE_TYPES = ('OccupancyGrid', 'RobotModel')


def _stale_after(e: dict[str, Any], kind: str, qos: str) -> float:
    """Seconds without data before the app greys a display out (0 = never).

    An explicit `stale_after_s` wins: a costmap that a robot republishes
    every second (Nav2 publish_frequency) going silent does mean Nav2 stopped.
    """
    if 'stale_after_s' in e:
        return float(e['stale_after_s'])
    return 0.0 if kind in ON_CHANGE_TYPES or qos == 'latched' else 2.0


def _parse_display(e: dict[str, Any]) -> Display:
    did = _require(e, 'id', 'display')
    where = f'display {did!r}'
    topics = e.get('topics')
    if not topics or not isinstance(topics, list):
        raise CatalogError(f'{where}: topics must be a non-empty list')
    qos = _require(e, 'qos', where)
    if qos not in QOS_KINDS:
        raise CatalogError(f'{where}: qos {qos!r} not in {QOS_KINDS}')
    kind = _require(e, 'type', where)
    if kind not in DISPLAY_TYPES:
        raise CatalogError(f'{where}: type {kind!r} not in {DISPLAY_TYPES}')
    options = dict(e.get('options') or {})
    bad = set(options) - set(DISPLAY_OPTIONS)
    if bad:
        raise CatalogError(f'{where}: unknown options {sorted(bad)}')
    return Display(
        id=did, name=_require(e, 'name', where), section='displays', type=kind,
        topics=tuple(_check_topic(t) for t in topics), qos=qos,
        stale_after_s=_stale_after(e, kind, qos),
        max_rate_hz=_rate(e, where), options=options,
        default_enabled=bool(e.get('default_enabled', False)))


def _parse_image(e: dict[str, Any], device: str) -> Display:
    did = _require(e, 'id', f'images {device}')
    where = f'image {did!r}'
    topic = _check_topic(_require(e, 'topic', where))
    if not topic.endswith('/compressed'):
        # Never a raw stream over Wi-Fi.
        raise CatalogError(f'{where}: {topic} is not a compressed image topic')
    # A camera mounted upside down: the page turns the picture upright.
    rotate_deg = e.get('rotate_deg', 0)
    if rotate_deg not in (0, 180):
        raise CatalogError(f'{where}: rotate_deg must be 0 or 180, not {rotate_deg!r}')
    return Display(
        id=did, name=_require(e, 'name', where), section='images',
        type='CompressedImage', topics=(topic,), qos='sensor_data',
        stale_after_s=float(e.get('stale_after_s', 2.0)),
        max_rate_hz=_rate(e, where), device=device,
        options={'rotate_deg': 180} if rotate_deg else {},
        default_enabled=bool(e.get('default_enabled', False)))


def _rate(e: dict[str, Any], where: str) -> float | None:
    rate = e.get('max_rate_hz')
    if rate is None:
        return None
    rate = float(rate)
    if rate <= 0:
        raise CatalogError(f'{where}: max_rate_hz must be > 0')
    return rate


def _require(e: dict[str, Any], key: str, where: str) -> Any:
    if not isinstance(e, dict) or e.get(key) in (None, ''):
        raise CatalogError(f'{where}: missing {key!r}')
    return e[key]


_TOPIC_RE = re.compile(r'^(/[A-Za-z_][A-Za-z0-9_]*)+$')


def _check_topic(name: Any) -> str:
    if not isinstance(name, str) or not _TOPIC_RE.match(name):
        raise CatalogError(f'not an absolute ROS name: {name!r}')
    return name


def _optional_topic(name: Any) -> str:
    return _check_topic(name) if name else ''


def _exact(name: str) -> str:
    return '^' + re.escape(name) + '$'
