# Robot Operator manual

This manual shows you how to use the robot operator page: watching your
robot, driving it, sending it somewhere, and running its behaviors.

- **[Reference](reference.md)** goes through every part of the page, one by one.
- **[How-to](how-to.md)** has short step-by-step walkthroughs:
  1. [First connection, and adding the page to your home screen](how-to.md#1-first-connection)
  2. [Tell the robot where it is (Set pose)](how-to.md#2-tell-the-robot-where-it-is)
  3. [Send the robot somewhere (Set goal)](how-to.md#3-send-the-robot-somewhere)
  4. [Drive safely by hand](how-to.md#4-drive-safely-by-hand)
  5. [Run and pause a behavior](how-to.md#5-run-and-pause-a-behavior)
  6. [Take a snapshot](how-to.md#6-take-a-snapshot)
  7. [Record a video that shows your touches](how-to.md#7-record-a-video-that-shows-your-touches)
  8. [Set the page up for your own robot](how-to.md#8-set-the-page-up-for-your-own-robot)

![The whole page](images/overview.png)

## Try it while you read

You don't need a robot. The page has a demo mode with a pretend robot in a
pretend flat. You can drive it, set goals, start a patrol and open its
gripper, and nothing leaves your browser:

```bash
cd robot_operator/web
npm ci
npm run dev
```

Then open <http://localhost:5173/?demo=1>.

### What the demo does and doesn't simulate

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

## About the pictures

Every picture in this manual is a real screenshot of the page in demo mode.
It was taken in headless Chromium, and the 3-D view was drawn with
software WebGL (SwiftShader). The orange numbered circles and arrows were
added for the manual and are not part of the page. The pictures come from
[`tools/screenshots/shoot.mjs`](../../tools/screenshots/shoot.mjs), so they
can be taken again whenever the page changes. On an iPad the page looks the
same, apart from the fonts.
