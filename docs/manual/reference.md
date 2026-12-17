# Reference: every part of the page

[Manual home](README.md) · [How-to walkthroughs](how-to.md)

![The whole page, numbered](images/overview.png)

1. **Title bar**: the robot's name and battery, the view, STOP and DISARM / ARM.
2. **Status strip**: the connection, what the robot is doing, and who is driving.
3. **Displays panel**: what is drawn in the view.
4. **The view**: the map, the robot and everything else, in 3-D.
5. **Controls panel**: taking control, driving, Navigate, Behaviors and Gripper.
6. **Window tabs**: switch between the Map window and the Status window.

On a phone, the two side panels slide in over the view. Tap ☰ or ⚙ to
open or close them.

Contents:

- [Title bar](#title-bar)
- [Status strip](#status-strip)
- [Window tabs and the Status window](#window-tabs-and-the-status-window)
- [Displays panel](#displays-panel)
- [The view](#the-view)
- [Controls: taking control](#controls-taking-control)
- [STOP and DISARM / ARM](#stop-and-disarm--arm)
- [Driving: the stick, the keyboard and the speed sliders](#driving-the-stick-the-keyboard-and-the-speed-sliders)
- [Navigate: Set pose and Set goal](#navigate-set-pose-and-set-goal)
- [Behaviors](#behaviors)
- [Gripper](#gripper)
- [Cameras and snapshots](#cameras-and-snapshots)
- [Show touches (`?touches=1`)](#show-touches-touches1)
- [Link status, and what happens when Wi-Fi drops](#link-status-and-what-happens-when-wi-fi-drops)
- [Settings remembered on each device](#settings-remembered-on-each-device)

---

## Title bar

![Title bar, numbered](images/titlebar.png)

1. **☰** opens or closes the Displays panel.
2. **Robot name.** This comes from the robot's config file.
3. **Battery.** The bar shows how full the battery is: green when full,
   turning to red as it empties. ⚡ means the battery is charging, and
   **LOW** appears under 20 %. On wider screens the voltage and current
   are shown next to it. The bar is hidden if the robot doesn't report a
   battery.
4. **View picker**: Top down, Orbit or Follow robot. See [The view](#the-view).
5. **⤢ Full screen view** hides both panels so the view fills the window.
   Press it again to bring them back.
6. **📷 Snapshot** asks the robot to save camera pictures. See
   [Cameras and snapshots](#cameras-and-snapshots). It only appears if
   the robot has snapshot cameras.
7. **STOP** stops the robot. See [STOP and DISARM / ARM](#stop-and-disarm--arm).
8. **DISARM** holds the drives; it reads **ARM** while they are held. See [STOP and DISARM / ARM](#stop-and-disarm--arm).
9. **⚙** opens or closes the Controls panel.

While a behavior that can be paused is running, a blue **PAUSE** (or
**CONTINUE**) button also appears here, so you can reach it without
opening the Controls panel (see [Behaviors](#behaviors)).

## Status strip

![Status strip](images/status-strip.png)

The status strip is one line of short facts, separated by dots:

- **linked** (green) means the page is talking to the robot. You may also
  see **connecting…** or **disconnected** (red). See
  [Link status](#link-status-and-what-happens-when-wi-fi-drops).
- **What the robot is doing**: *idle*, or the running behavior and its
  state, for example *patrol: loop 1 of 2*. You may also see
  **DISARMED** in red.
- **Status items from the config**, for example *Mode: demo*. A yes/no
  item, such as *Localized*, appears only when something is wrong (in
  amber).
- **Who is driving**: *you drive* (blue), *iPad drives* when another
  device has control, or *view only* when this page doesn't have it.

## Window tabs and the Status window

The tabs along the bottom switch windows. **Map** is the normal page.
**Status** shows a calm list of everything the robot reports, which is
handy on a phone or a wall-mounted tablet:

![The Status window](images/status-window.png)

## Displays panel

The Displays panel lists what is drawn in the view (**Displays**) and the
camera pictures floating over it (**Images**).

![Displays panel](images/displays-before.png)

Each row has:

- **▸** opens the row's options (color, point size and so on):

  ![Options of the Lidar display](images/display-options.png)

- **The switch** turns the display on or off. An off display is greyed
  out, and the page stops receiving its data, which saves Wi-Fi. Here the
  Lidar is off (1):

  ![A display turned off](images/display-disabled.png)

- **The dot** shows whether data is arriving: green when it is, amber
  while waiting for the first message, and red when the data has stopped
  (the display is greyed out too). There is no dot when the display is off.
- **≡ (handle)**: press and drag it up or down to reorder the list. A
  blue line shows where the row will land:

  ![Dragging the Lidar row up](images/display-drag.png)

- **Remove**: swipe a row to the left (or select it and press Delete) to
  show a Remove button.

### Adding a display

Press **Add** (1) on the Displays or Images header:

![Before adding](images/displays-before.png)

A sheet lists everything the robot offers that isn't shown yet. Pick one:

![The Add sheet](images/displays-add-sheet.png)

The new display appears at the bottom of the list (2), already switched on:

![After adding Global costmap](images/displays-after.png)

The robot's config decides what you can add. The page can't show topics
the config doesn't list.

### Layouts

![Layout picker](images/layouts.png)

A **layout** is a saved set of displays, with their order, switches and
options. The robot's config provides the first layouts (here *Driving* and
*Planning*). Every change you make is saved into the selected layout at
once, so you can switch to another layout and back without losing
anything.

- **Save as…** copies the current layout under a new name.
- **Reset** puts the selected layout back the way the config had it.

Layouts are saved **on each device**. Your iPad and your phone can have
different layouts, which is usually what you want (fewer displays on the
phone).

## The view

The view draws the map, the robot model, the lidar, the planned path and
anything else you turned on. Pick how you look at it with the view picker:

| Top down | Orbit |
|---|---|
| ![Top down](images/view-top.png) | ![Orbit](images/view-orbit.png) |

- **Top down**: a flat map view looking straight down. Drag with one
  finger to pan, and pinch (or use the mouse wheel) to zoom.
- **Orbit**: a tilted 3-D view. One finger pans, and two fingers zoom and
  turn the view. With a mouse, left-drag turns, right-drag pans, and the
  wheel zooms.
- **Follow robot**: like Orbit, but the camera stays with the robot as it
  moves.

The page remembers where you were looking on each device. If the page
can't use WebGL, the view is replaced by a message, and everything else
still works.

## Controls: taking control

Anyone with the page open can watch. To drive, set goals, run behaviors
or use the gripper, a device must **take control**. Only one device has
control at a time.

| Nobody has control | You have control | Another device has it |
|---|---|---|
| ![](images/control-nobody.png) | ![](images/control-mine.png) | ![](images/control-other.png) |

- **Take control** gives you control. The page names your device
  (*Browser*, *iPad*, *iPhone*, *Mac*).
- **Take control from iPad** takes it from another device. That device
  sees a message saying who took it. Be polite: say so out loud first.
- **Release control** gives it up.
- If your page goes quiet for 10 seconds (the tab is closed, the iPad
  sleeps, Wi-Fi drops), the robot takes control away from it. You have to
  press **Take control** again; control is never handed back by itself.

## STOP and DISARM / ARM

**Any** device can press STOP and DISARM, even without control.

- **STOP** (amber) stops the robot right now. It also cancels a running
  goal and stops every behavior and the gripper. The robot can be driven
  again straight away.
- **DISARM** (red) does everything STOP does, and also tells the robot
  to hold its drives (if the robot has an E-Stop service). The button's
  label always says what a click does: while the drives are held it reads
  **ARM** (green). Driving is blocked until someone with control presses
  **ARM** (or **Arm drives…** in the Drive section) and confirms. Without
  control, ARM only says to take control, so a double tap cannot disarm
  and arm again. If the robot does not report its E-Stop state
  (`estop_state_topic`), the button always reads DISARM; if the page
  cannot release it, it reads **DISARMED**. (The pictures below still
  show the old E-STOP label.)

  ![E-Stop on](images/estop.png)

  ![Re-arm confirmation](images/confirm-rearm.png)

  If the robot has no E-Stop service, DISARM does the same as STOP, and
  the page says so.

- **Esc** on a keyboard is STOP.

These buttons are a convenience, not a safety system. Keep the robot's
own emergency stop button within reach.

## Driving: the stick, the keyboard and the speed sliders

![Driving with the stick](images/teleop-stick.png)

- **The stick**: press the blue knob and push it. Up drives forward, down
  drives backward, and left/right turn. The further you push, the faster
  it goes. **Let go and the robot stops.**
- **Keyboard** (on a computer): arrow keys or W A S D. The robot drives
  while a key is held.
- **Speed** and **Turn** set the top speed when the stick is all the way
  out. They can't go above the limits in the robot's config, and the
  robot checks those limits again on its side.

The stick only works while you have control and the E-Stop is off.

Behind the scenes, your page sends the stick position 20 times a second.
If those messages stop for a quarter of a second (finger lifted, page
hidden, Wi-Fi gone), the robot stops.

## Navigate: Set pose and Set goal

These appear only if the robot uses Nav2 (the config has a `navigation`
section). Both work the same way:

1. Press **Set pose** (where the robot *is*) or **Set goal** (where it
   *should go*).
2. On the map, press where the robot is (or should go), and **drag**
   toward the way it faces. An arrow follows your finger (green for a
   pose, pink for a goal).
3. Check the bar at the bottom, then press **Send** (or **Cancel**).

![Setting a pose: press at 1 and drag to the right](images/set-pose.png)

While a goal runs, the pink arrow stays on the map and the green line is
the planned path. **STOP** cancels the goal.

![A goal running](images/goal-running.png)

Set goal is refused while a behavior such as Patrol runs, so the two
don't fight over the robot.

## Behaviors

Behaviors are things the robot knows how to do, like *Patrol*, *Dock*
and *Undock*. The robot's config decides which ones appear.

![Behaviors](images/behaviors.png)

- The line under the heading (*Off the dock*) says whether the robot is
  docked. Some behaviors are allowed only on or only off the dock, and
  their buttons are greyed out otherwise.
- Each behavior shows its state on the right (*idle*, *loop 1 of 2*,
  *paused*, *no status yet*).
- **Steppers** (here *Loops*) set the behavior's settings. The page
  remembers them.
- The **start button** (here *Patrol*) starts it. Some behaviors ask
  first:

  ![Start patrol?](images/behaviors-confirm.png)

- **PAUSE** / **CONTINUE** appear for behaviors that can be paused. While
  one runs, a copy of the button sits in the title bar (1):

  ![A patrol running, with PAUSE in the title bar](images/behavior-running.png)

- **STOP** stops every behavior.

While a behavior like Patrol runs, the other behaviors and Set goal are
greyed out.

## Gripper

The Gripper section appears only if the robot has a gripper in its
config. Open it with **▸**:

![Gripper sticks and the gripper camera](images/gripper.png)

- Each **stick** moves up to two joints, as its labels say (here: the left
  stick moves the lift up and down and turns the wrist; the right stick
  opens and closes the claw). The further you push, the faster it moves.
  Let go and it stops.
- Under the sticks, each joint shows its position, an **effort bar**
  (amber or red means it is pushing against something, so let go) and
  *ready*, or a reason why it can't move.
- **Home** buttons (here *Home lift*) and **Reset** buttons appear if the
  config has them.
- While the section is open, the **gripper camera** is shown large over
  the view. The 📷 in the section header hides or shows it.

The robot keeps every joint inside the limits in its config.

## Cameras and snapshots

Camera pictures float over the view (top right). **Tap one** to make it
bigger, and tap again to shrink it. Add or remove cameras in the Images
part of the Displays panel.

A camera the robot can save pictures from has a **📷 shutter** in its
corner, which saves that camera's picture. The 📷 in the title bar opens
a sheet where you can type a label and pick one camera or all of them:

![Snapshot sheet](images/snapshot-sheet.png)

The pictures are saved **on the robot**, in a folder for each day. Next to
each picture the robot saves a small record: where the robot was on the
map, what the camera saw (if the robot detects objects), and your label.
The label stays filled in, so a series of pictures can share it. Any
device can take snapshots, even without control. Nothing moves.

## Show touches (`?touches=1`)

iPad screen recordings don't show where your fingers are. Add `?touches=1`
to the page address and the page draws a yellow circle under each finger,
with a short trail:

![A finger on the drive stick](images/touches.png)

The setting is remembered on that device, so a home-screen icon keeps it.
Open the page once with `?touches=0` to turn it off. In demo mode, use
`?demo=1&touches=1`.

## Link status, and what happens when Wi-Fi drops

![Link lost](images/link-lost.png)

The first word of the status strip is the link:

- **linked**: all good.
- **connecting…**: the page is reaching the robot.
- **disconnected** (red): the page has lost the robot. It keeps trying
  again by itself, and you don't need to reload.

When the link drops while you are driving:

1. Your stick messages stop arriving, so **the robot stops within about a
   third of a second**.
2. After 10 seconds without hearing from your page, the robot takes
   control away from you. When the link comes back the page says *view
   only*, and you take control again if you still want it.
3. A running goal or behavior **keeps going**. It doesn't need the page.
   Press STOP once you are back, if you want it stopped.
4. Displays and cameras resume on their own when the link returns.

The same happens when you lock the iPad or switch to another app: the
page stops sending at once, so the robot stops.

## Settings remembered on each device

Each device keeps its own: layouts, the view and its zoom, the speed
sliders, behavior settings (like Loops), the snapshot label, whether the
gripper camera is shown, and the `?touches` choice. Nothing is shared
between devices, and the robot doesn't store them.
