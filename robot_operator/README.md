# robot_operator

The ROS 2 side of the operator app (the `operator_adapter` node and the
launch file) and the web app itself (`web/`). For a tour of the page see the
[manual](../docs/manual/README.md); for a quick start see the
[top-level README](../README.md).

## What runs

```bash
ros2 launch robot_operator operator_launch.py config:=/path/to/my_robot.yaml \
    [address:=auto] [port:=8765] [web_port:=8080] [use_sim_time:=true]
```

`address`, `port` and `web_port` override the config's `network` section.

- **`foxglove_bridge`** (`sudo apt install ros-$ROS_DISTRO-foxglove-bridge`):
  WebSocket for the page's data. Its `topic_whitelist`, `service_whitelist`
  and `client_topic_whitelist` are generated from the config; parameters
  are not exposed. If the bridge is not installed the launch starts the
  adapter only and says how to install it.
- **`operator_adapter`**:
  - serves the built page over HTTP (`index.html` and assets revalidated on
    every load, so a rebuild reaches the phone), robot meshes under
    `/package/<pkg>/<path>` (mesh and texture files from that package's
    share directory only), and `/server.json` (`{"bridge_port": N}`);
  - publishes the part of the config the page needs as JSON on
    `/operator/catalog` (`std_msgs/String`, transient local);
  - republishes each display topic that has `max_rate_hz` as
    `/operator<topic>`, at most that often, as raw bytes (never
    deserialized). It subscribes to the source only while someone watches
    the copy, so an unwatched camera costs no Wi-Fi;
  - owns all control (below).

Both listen on the same address. The page connects to the bridge on its own
host at the port from `/server.json` (8765 if it cannot read it), or to
`?bridge=ws://host:port`.

## Control and safety

All of it lives in the adapter; the page only asks.

| Interface | Type | Who |
|---|---|---|
| `/operator/teleop` (page → adapter) | `robot_operator_interfaces/OperatorTeleop` | sent by every page; used only from the controlling page |
| `/operator/gripper_jog` (page → adapter) | `robot_operator_interfaces/OperatorJog` | as above, only with a `gripper` section |
| `/operator/command` | `robot_operator_interfaces/OperatorCommand` | see commands below |
| `/operator/control_owner` | `std_msgs/String` JSON, latched | who has control |
| `/operator/goal` | `geometry_msgs/PoseStamped`, latched | the page's running goal (empty `frame_id` when none) |
| `/operator/behaviors` | `std_msgs/String` JSON, latched | each behavior's state and allowed commands |
| `/operator/gripper` | `std_msgs/String` JSON, 5 Hz | gripper joint positions, readiness, effort |
| `teleop.cmd_vel_topic` (adapter → robot) | `geometry_msgs/Twist` or `TwistStamped` | the only motion output |

Commands (`OperatorCommand.command`, arguments as JSON in `args_json`):

| Command | Args | Needs control | Does |
|---|---|---|---|
| `ping` | | no | warms up the bridge's service client |
| `take_control` | `{"name"}` | no | takes control (from another page if needed; it is told) |
| `release_control` | | yes | |
| `stop` | | no | zero velocity, cancel `safety.cancel_actions` and action behaviors, call each behavior's `stop`, stop the gripper |
| `estop` | | no | as `stop`, and calls `safety.estop_service` (true); without one it is a STOP |
| `rearm` | | yes | calls the E-Stop service with false, then `safety.rearm_service` (true) if set |
| `set_pose` | `{"x","y","yaw"}` | yes | publishes `navigation.initial_pose_topic` |
| `set_goal` | `{"x","y","yaw"}` | yes | sends a Nav2 `NavigateToPose` goal; refused while a `blocks_goals` behavior runs |
| `behavior` | `{"id","command","args"}` | yes | `command` is `start`, `pause` or `resume` |
| `gripper_home` | `{"joint"}` | yes | calls the joint's `home` service |
| `gripper_reset` | `{"reset"}` | yes | reactivates a ros2_control hardware component and controllers |
| `snapshot` | `{"cameras","label","name"}` | no | saves camera pictures on the robot |

Rules the adapter enforces:

- **One controlling page.** Taking control is explicit; whoever had it is
  told. A controlling page silent for `owner_timeout_s` (default 10 s) loses
  control and must take it again; control is never restored on its own.
- **Dead-man.** The controlling page sends `/operator/teleop` at 20 Hz while
  the stick is held. The adapter clamps each command to the caps and sends
  exactly one zero on release, on a gap longer than `heartbeat_timeout_s`
  (0.25 s, checked every 50 ms, so the robot gets a zero within 0.3 s), or
  when control changes hands. A hidden page (locked iPad, other app) stops
  sending at once. Your mux's own timeout is the second layer.
- **E-Stop twice.** The page calls `safety.estop_service` directly through
  the bridge (works even if the adapter is busy) and also sends `estop` to
  the adapter; the first success is reported. ARM goes only through the
  adapter, so it needs control and a confirmation.
- **No straight paths.** The bridge whitelists only the E-Stop service and
  the adapter's `/operator/...` services, and pages may publish only the
  stick topics. Behavior and Nav2 endpoints never reach a page.

## Configuration

One YAML file. All sections are optional; missing sections hide their part
of the page. Start from [config/example_robot.yaml](config/example_robot.yaml);
[config/demo_robot.yaml](config/demo_robot.yaml) uses every section.
Topic and service names must be absolute (`/scan`, not `scan`). A config
error stops the launch with a message naming the field.

### `robot`

| Field | Default | Meaning |
|---|---|---|
| `name` | `Robot` | title bar and browser tab |
| `map_frame` | `map` | fixed frame of the 3-D view; poses and goals are in it |
| `base_frame` | `base_link` | the "Follow robot" view and snapshots use it |

### `network`

| Field | Default | Meaning |
|---|---|---|
| `address` | `127.0.0.1` | `127.0.0.1`: this machine only. `auto`: this machine's address inside `subnet` (falls back to 127.0.0.1 with a warning). An IP: exactly that. `0.0.0.0`: every interface (not recommended). |
| `subnet` | | e.g. `192.168.1.0/24`; required for `auto` |
| `bridge_port` | 8765 | foxglove_bridge |
| `web_port` | 8080 | the page |

### `status`

| Field | Meaning |
|---|---|
| `battery_topic` | `sensor_msgs/BatteryState`: `percentage` (0-1) fills the gauge (red → green), `voltage` and `current` show on wide screens, `power_supply_status` CHARGING/FULL adds ⚡, under 20 % adds LOW |
| `estop_state_topic` | `std_msgs/Bool`, true while engaged: the DISARM button reads ARM (or DISARMED if nothing can release it) and Arm drives… appears |
| `items` | list of `{name, topic, type: bool or string}`. A `string` item shows `name: text`. A `bool` item shows `alert` (amber) while the value equals `alert_when` (default true), and nothing otherwise |
| `extra_topics` | more topics the page may read (always: `/tf`, `/tf_static`) |

### `displays`, `images`, `layouts`

Display entries:

| Field | Meaning |
|---|---|
| `id` | unique key (layouts use it) |
| `name` | label in the Displays panel |
| `type` | `OccupancyGrid`, `LaserScan`, `PointCloud2`, `Path`, `PoseWithCovariance`, `PoseStamped`, `Odometry`, `MarkerArray` (cube lists), `RobotModel` (reads `robot_description`; links are drawn at their TF frames, meshes come from `/package/...`) |
| `topics` | one or more topics (an OccupancyGrid's second topic is its `_updates` stream) |
| `qos` | `sensor_data`, `reliable` or `latched`: the source topic's QoS |
| `max_rate_hz` | republish through the adapter at most this often; the bridge then carries only the copy. Use it for anything fast; omit it for latched topics and update streams |
| `stale_after_s` | grey the display out after this long without data (0 = never). Defaults to 0 for `OccupancyGrid`, `RobotModel` and `qos: latched` (they publish only on change), else 2. Set it on a costmap your robot republishes steadily to see when Nav2 stops |
| `options` | defaults the user can change: `color`, `size` (m), `alpha` |
| `default_enabled` | on in a fresh layout |

`images` groups compressed camera topics by device:
`- device: Front camera` with `types: [{id, name, topic, max_rate_hz,
stale_after_s, default_enabled, rotate_deg}]` (`rotate_deg: 180` turns a camera mounted upside down upright). Only `.../compressed` topics are
accepted, so a raw stream never goes over Wi-Fi.

`layouts` maps a name to a list of display ids. Each device starts with
these; changes are saved on the device.

### `teleop`

| Field | Default | Meaning |
|---|---|---|
| `cmd_vel_topic` | `/cmd_vel_teleop` | the adapter's velocity output |
| `stamped` | false | publish `TwistStamped` instead of `Twist` |
| `max_linear_mps` | 0.4 | caps the page's Speed slider and the output |
| `max_angular_rps` | 1.0 | caps the Turn slider and the output |
| `heartbeat_timeout_s` | 0.25 | dead-man |
| `owner_timeout_s` | 10 | silent controlling page loses control |

### `safety`

| Field | Meaning |
|---|---|
| `estop_service` | `std_srvs/SetBool` (true engages). Leave empty if the robot has none: DISARM then does what STOP does |
| `rearm_service` | `std_srvs/SetBool` called with true on ARM, for drives that latch faults separately |
| `cancel_actions` | actions whose goals STOP cancels (all goals), e.g. `/navigate_to_pose` |

### `navigation`

| Field | Default | Meaning |
|---|---|---|
| `initial_pose_topic` | `/initialpose` | `geometry_msgs/PoseWithCovarianceStamped` |
| `navigate_action` | `/navigate_to_pose` | `nav2_msgs/action/NavigateToPose` |
| `xy_stddev_m`, `yaw_stddev_deg` | 0.5, 15 | spread of the pose estimate (as RViz's) |

### `behaviors` and `docked_topic`

```yaml
docked_topic: /dock/charging          # std_msgs/Bool; needed by allowed_when
behaviors:
  - id: patrol                        # lower-case letters, digits, _
    name: Patrol
    start: {service: /patrol/start_loops, type: my_interfaces/srv/StartPatrol,
            request: {loops: "$loops"}}          # "$<arg>" is replaced
    args: [{name: loops, min: 1, max: 20, default: 1}]   # type: int (default) or float
    pause: /patrol/pause              # std_srvs/Trigger, optional
    resume: /patrol/resume            # std_srvs/Trigger, optional (both = PAUSE button)
    stop: /patrol/stop                # std_srvs/Trigger, called by STOP
    status: {topic: /patrol/state, idle_values: [idle, ''], paused_values: [paused]}
    confirm: true                     # ask before starting
    blocks_goals: true                # while running: no Set goal, no other behavior
  - id: dock
    name: Dock
    start: {action: /dock_robot, type: nav2_msgs/action/DockRobot,
            goal: {use_dock_id: true, dock_id: home_dock}}
    allowed_when: undocked            # or docked
```

- `start` is a service (`request` fields) or an action (`goal` fields).
  Fields are set with `rosidl_runtime_py`, so nested fields work
  (`goal: {target: {x: 0.5}}`). The service response's `success` and
  `message` are shown if it has them.
- A behavior is *running* while its `status` text is not one of
  `idle_values` (paused counts as running), or, without a status topic,
  while its action goal runs. A service behavior without a status topic has
  no state.
- While a `blocks_goals` behavior runs, Set goal and starting any other
  behavior are refused.
- STOP calls every `stop` service and cancels every action behavior's goals.

### `snapshots`

```yaml
snapshots:
  directory: ~/robot_operator/snapshots   # files go in <directory>/<date>/
  wait_s: 2.0                             # wait this long for each camera's frames
  min_interval_s: 0.5                     # per camera
  cameras:
    - id: front                           # lower-case, used in file names
      name: Front camera
      image: /camera/image_raw/compressed # JPEG CompressedImage, or a raw Image (encoded)
      camera_info: /camera/camera_info    # optional
      annotated: /camera/detections/image/compressed  # optional
      detections: /camera/detections      # optional vision_msgs/Detection2DArray
      class_names: [person, cup]          # optional: index -> name
      depth: /camera/depth/image_raw/compressedDepth  # optional, saved as 16-bit PNG (mm)
      depth_info: /camera/depth/camera_info
      images: [front_rgb]                 # image widgets that get a shutter button
```

The robot subscribes to a camera only while taking a picture, so cameras the
page is not showing can be snapshotted too. Each snapshot writes `.jpg`,
`_annotated.jpg` (if something was detected), `_depth.png`, a `.json`
record (camera and robot map pose from TF at the image's stamp, AMCL
covariance if `/amcl_pose` is published, intrinsics, detections, gripper
joint positions, label) and a line in the day's `index.jsonl`. Any page may
ask; nothing moves.

### `messages`

Optional: a **Messages** tab with the robot's chat-style conversation
(Telegram, Slack, ...), for a robot whose notifier already asks its owner
questions with buttons. The page shows every message and answer and lets a
tablet answer too; the notifier treats an answer like one of its own buttons.

```yaml
messages:
  history_topic: /notifier/messages   # std_msgs/String JSON, latched (below)
  answer_topic: /notifier/answer      # std_msgs/String JSON {action, args, user}
  view_actions: [ok, status, photo]   # any page; must move nothing
  control_actions: [retry, stop, dock]  # need control
  quick:                              # buttons under the conversation
    - {label: Status, action: status}
    - {label: Photo, action: photo, args: front}
```

`history_topic` carries `{"messages": [...]}`, newest last; each entry has
`id`, `time` (Unix seconds), `from` (`robot` or the user who answered),
`text`, `buttons` (rows of `[label, action]`), `photo` (true when the chat
got a picture; the page shows a note, not the picture), `question` and
`answered` (empty, or `"<button> (<who>)"` once answered). The page sends
`message_answer` to the adapter, which refuses actions not listed, needs
control for `control_actions`, and publishes `{"action", "args", "user"}` on
`answer_topic` (`args` at most 40 letters, digits, spaces, `_ . -`). The tab
shows a dot while a question waits. Without the section the tab is hidden.

### `gripper`

```yaml
gripper:
  camera_device: Gripper camera    # images device shown large while the sticks are open
  heartbeat_timeout_s: 0.25        # no stick message this long while held: stop
  tick_period_s: 0.1               # goals are renewed this often
  stale_after_s: 1.0               # joint state older than this: not ready
  sticks:                          # each stick drives up to two joints
    - {id: arm, name: Lift / Wrist, y: {joint: lift, sign: 1}, x: {joint: wrist, sign: 1}}
  joints:
    - id: lift
      name: Lift
      kind: trajectory             # JointTrajectoryController joint
      units: m                     # m or rad (shown in cm / degrees)
      min: 0.0
      max: 0.5
      max_speed: 0.1               # units/s at full stick
      lead_s: 0.5                  # goals lead the measured position by <= max_speed * lead_s
      plus: up                     # stick labels
      minus: down
      ros:
        joint_states: /joint_states
        joint: lift_joint
        topic: /lift_controller/joint_trajectory
        action: /lift_controller/follow_joint_trajectory
        home: /arm/home            # optional std_srvs/Trigger: a Home button
      effort_units: A              # optional effort bar: A (current) or load (fraction)
      effort_warn: 1.5
      effort_limit: 2.5
    - id: claw
      kind: gripper                # control_msgs/action/ParallelGripperCommand
      ros: {joint_states: /joint_states, joint: claw_joint,
            action: /claw_controller/gripper_cmd, effort: 0.2}
      # min, max, max_speed, ... as above
  resets:                          # optional: recover a faulted ros2_control stack
    - {id: servos, name: Reset servos, joints: [claw], controller_manager: /controller_manager,
       component: GripperServos, controllers: [claw_controller]}
```

Held sticks become short goals: a trajectory joint gets one-point segments
that lead the measured position by at most `max_speed * lead_s`, so it stops
within that lead if the page, Wi-Fi or adapter goes away; a release holds
it where it is. A claw gets one goal to the end of travel in the stick's
direction (at the configured effort) and a cancel on release. Limits are
applied in the adapter; your drivers should apply their own too.

## Web app

TypeScript, three.js, no UI framework (`web/`). colcon builds it on the
machine that serves it (`npm ci` when `package-lock.json` changes, then
`tsc` type check and `vite build`); the output is not committed. Needs
Node.js 20+ and npm.

- `src/bridge.ts`: Foxglove WebSocket client (`foxglove.sdk.v1`, CDR via
  `@foxglove/rosmsg2-serialization`); reconnects and resubscribes by itself.
- `src/viewer.ts`, `src/displays/`: the 3-D view and one class per display
  type. Without WebGL the rest of the page still works.
- `src/ui/`: panels (displays, layouts, status, control, navigate,
  behaviors, gripper, snapshots, touch overlay).
- `src/demo/`: demo mode. `demoBridge.ts` plays bridge, adapter and robot;
  `world.ts` is the made-up flat; `demoCatalog.json` is generated from
  `config/demo_robot.yaml` by `python3 scripts/make_demo_catalog.py` (a test
  checks it is current).

URL options: `?demo=1` (simulated robot), `?bridge=ws://host:port`,
`?touches=1` / `?touches=0` (finger circles for screen recordings,
remembered on the device).

UI development with live reload:

```bash
cd robot_operator/web
npm run dev                       # http://localhost:5173/?demo=1
# against a running robot (its bridge must listen where you can reach it):
#   http://localhost:5173/?bridge=ws://<robot address>:8765
```

## Tests

```bash
source ~/ros2_ws/install/setup.bash
cd robot_operator && python3 -m pytest -q test     # or: colcon test --packages-select robot_operator
cd web && npm ci && npm run build                  # type check and build
```

The pure-Python parts (config, behaviors, teleop gate, gripper jog,
snapshots, network, web server) are tested without a ROS graph; flake8,
pep257 and the copyright headers are checked too.
