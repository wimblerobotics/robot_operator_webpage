# robot_operator_webpage

A web operator app for ROS 2 robots. Open a page on an iPad, iPhone or Mac
(any modern browser works) and you get the robot's map, lidar, path, robot
model and camera pictures in a 3-D view, its battery and status, and, once
you take control, a drive stick, STOP and DISARM / ARM, "set pose" and "set goal"
by press-and-drag, buttons for behaviors such as patrol, dock and undock,
optional gripper sticks, and camera snapshots.

![The app in demo mode: displays on the left, the 3-D view in the middle, controls on the right](docs/manual/images/overview.png)

Everything that is specific to your robot (topic names, frames, cameras,
behaviors, gripper joints, speed limits, network address) lives in **one
YAML file**. Sections you leave out disappear from the page.

- **Try it without a robot:** the page has a built-in simulated robot
  (`?demo=1`).
- **Manual:** [docs/manual/](docs/manual/README.md): every part of the page,
  then step-by-step walkthroughs, with pictures.
- **Configuration reference and internals:**
  [robot_operator/README.md](robot_operator/README.md).

## How it works

```
 iPad / iPhone / Mac browser                         robot computer
 ┌──────────────────────┐   HTTP :8080   ┌──────────────────────────────────┐
 │  web app (three.js)  │ ◀───────────── │ operator_adapter  (this repo)    │
 │                      │                │  - serves the page               │
 │                      │  WebSocket     │  - publishes the config          │
 │                      │  :8765         │  - rate-caps topics for Wi-Fi    │
 │                      │ ◀────────────▶ │  - control lock, teleop dead-man │
 └──────────────────────┘ foxglove_bridge│  - STOP, E-Stop, goals, behaviors│
                          (whitelists    │  - gripper, snapshots            │
                           from config)  └──────────────┬───────────────────┘
                                                        │ ROS 2
                                         your drivers, Nav2, twist_mux, ...
```

- `foxglove_bridge` carries the data. Its topic, service and publish
  whitelists are generated from your config, so the page can reach only what
  you listed.
- `operator_adapter` is the only thing that moves the robot. The page never
  publishes to a velocity topic or calls your robot's services directly: it
  asks the adapter, which checks who has control first.

## Quick start

### 1. Demo mode (no ROS needed)

Needs Node.js 20 or newer and npm.

```bash
git clone https://github.com/wimblerobotics/robot_operator_webpage.git
cd robot_operator_webpage/robot_operator/web
npm ci
npm run dev
```

Open `http://localhost:5173/?demo=1`. Take control, drive with the stick or
the arrow keys, set a goal, start a patrol, open the gripper. Nothing leaves
your browser. (`npm run dev -- --host` lets a phone on your Wi-Fi open it at
`http://<your computer>:5173/?demo=1`.)

#### What the demo does and doesn't simulate

The demo is a stand-in so you can learn the page; don't judge your robot by it.

- **Simulated:** a made-up flat, a lidar and front camera ray-cast against
  it, a battery, a control lock and dead-man like the adapter's, and a
  gripper whose joints just follow the sticks.
- **Navigation** is a simple grid A* planner on the map with a fixed 25 cm
  clearance, followed by turn-then-drive. It is not Nav2: there are no real
  costmaps (the costmap shown is computed once from the map), no local
  planner, no recoveries and no localization (the pose is simply true).
- **Docking** is scripted: plan to a point in front of the dock, then back
  straight on. Patrol is a fixed list of waypoints.
- **Collisions** are not physically modelled. A move that would put the
  robot's circle into a wall is simply refused.
- **Nothing reaches ROS.** The demo opens no connection to a robot or bridge, and
  snapshots are not saved.

### 2. On your robot

```bash
# in your ROS 2 workspace
cd ~/ros2_ws/src
git clone https://github.com/wimblerobotics/robot_operator_webpage.git
sudo apt install ros-$ROS_DISTRO-foxglove-bridge nodejs npm   # or: rosdep install
cd ~/ros2_ws
colcon build --symlink-install --packages-up-to robot_operator
source install/setup.bash

cp src/robot_operator_webpage/robot_operator/config/example_robot.yaml ~/my_robot.yaml
# edit ~/my_robot.yaml: topic names, frames, cameras, behaviors, network
ros2 launch robot_operator operator_launch.py config:=$HOME/my_robot.yaml
```

The launch prints the page's address. By default it listens on 127.0.0.1
only (this machine). To use it from a tablet, set `network.address` to `auto`
and `network.subnet` to your home network, and read the security notes
below first. On an iPad or iPhone, Safari's Share → *Add to Home Screen*
makes it a full-screen app.

Wire the velocity output into your robot: the adapter publishes
`teleop.cmd_vel_topic` (default `/cmd_vel_teleop`); give it a high priority
in your `twist_mux` (or equivalent).

## Configuration in brief

| Section | What it does | Optional |
|---|---|---|
| `robot` | name in the title bar, map frame, base frame | defaults |
| `network` | address (127.0.0.1, `auto` + subnet, or an IP) and ports | defaults |
| `status` | battery (`sensor_msgs/BatteryState`), E-Stop state, extra Bool/String items | yes |
| `displays`, `images`, `layouts` | what the 3-D view and image widgets may show | yes |
| `teleop` | velocity topic, Twist or TwistStamped, speed caps, dead-man timeouts | defaults |
| `safety` | E-Stop service, re-arm service, actions STOP cancels | yes |
| `navigation` | initial pose topic and Nav2 `navigate_to_pose` action | yes |
| `behaviors`, `docked_topic` | buttons that call a service or send an action goal | yes |
| `snapshots` | cameras the robot can save pictures from | yes |
| `gripper` | jog sticks for trajectory-controller and parallel-gripper joints | yes |
| `messages` | the robot's chat conversation (Telegram, ...), answerable from the page | yes |

Every field is described in [robot_operator/README.md](robot_operator/README.md#configuration)
and commented in [example_robot.yaml](robot_operator/config/example_robot.yaml).
[demo_robot.yaml](robot_operator/config/demo_robot.yaml) shows every optional
section, including a gripper.

## Security model (read before opening it to your network)

- **There is no login.** Anyone who can reach the page can watch the robot,
  and anyone can press STOP or DISARM (stopping is always allowed). Driving,
  goals, behaviors and the gripper need *control*, which any page can take
  with one button. Treat network access as permission to drive.
- The default address is 127.0.0.1, which nothing else can reach. Use
  `address: auto` with your home `subnet`, or a specific address, only on a
  network you trust. Do not use `0.0.0.0` on a robot with a VPN or public
  interface, and never forward the ports through your router. For remote
  use, put it behind a VPN (e.g. WireGuard or Tailscale) or an SSH tunnel.
- The bridge only carries what the config lists. Pages cannot change ROS
  parameters, and may publish only the adapter's stick topics.
- One controlling device at a time. The adapter drives only for that device,
  publishes one zero within 0.3 s when its stick messages stop (a closed
  page, a locked iPad, lost Wi-Fi), and releases control after
  `owner_timeout_s` of silence. Control is never given back automatically.
- This page is not a safety system. Keep a hardware E-Stop on the robot and
  have the robot's own drivers time out stale commands.

## Tested with

- ROS 2 **Lyrical** on Ubuntu 26.04 (`foxglove_bridge` 3.7), Node.js 22,
  Python 3.14. Other distros with `foxglove_bridge` 3.x should work but are
  untested; the bridge must speak the `foxglove.sdk.v1` subprotocol.
- Pages: Safari on iPad and iPhone, and Mac Safari, were used with the
  original robot; this generic version was checked in headless Chromium
  only (the screenshots in the manual). Please report what you find on real
  devices.

## Differences from the original

This was extracted from the operator app of the Titania home robot by
Wimble Robotics. Compared with that app:

- One YAML config instead of two robot-specific catalogs; the page learns
  the robot's name, frames, battery, E-Stop and status topics from it.
- Behaviors are generic: any service (`std_srvs/Trigger` or a typed request
  with arguments) or action goal, with optional pause/resume/stop services
  and a status topic, instead of a fixed patrol/dock/undock set.
- Battery uses the standard `sensor_msgs/BatteryState`; the robot-specific
  battery message, incidents list, patrol details and wheel-safety latch are
  gone. The E-Stop service and its state topic are configurable (and
  optional).
- Gripper: generic `trajectory` (JointTrajectoryController) and `gripper`
  (ParallelGripperCommand) joints with optional Home and ros2_control reset;
  the original's elevator, reach-effector and nudge modes are not included.
- Own interface package (`robot_operator_interfaces`), a configurable bind
  address that defaults to localhost, a `/server.json` that tells the page
  the bridge port, a "Status" window instead of unbuilt placeholder tabs,
  and the in-page demo mode.

## Repository layout

```
robot_operator/               ROS 2 package (ament_cmake + Python + web app)
  config/example_robot.yaml   start here
  config/demo_robot.yaml      the demo robot (every optional section)
  launch/operator_launch.py   bridge + adapter
  robot_operator/             Python adapter
  web/                        TypeScript + three.js + Vite app (demo in web/src/demo)
  test/                       pytest, flake8, pep257
robot_operator_interfaces/    OperatorTeleop, OperatorJog, OperatorCommand
docs/manual/                  the illustrated manual
tools/screenshots/            regenerates the manual's pictures (headless Chromium)
```

## License

Apache-2.0, see [LICENSE](LICENSE). Copyright 2026 Wimble Robotics.
