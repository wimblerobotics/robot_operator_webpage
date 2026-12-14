# How-to walkthroughs

[Manual home](README.md) · [Reference](reference.md)

Each walkthrough is a few steps long. Words in **bold** are buttons or
labels you will see on the page. You can try every one of them in demo
mode (`?demo=1`) before trying it with your robot.

---

## 1. First connection

**What you need:** the robot running `ros2 launch robot_operator
operator_launch.py`, and your tablet or phone on the same network as the
robot.

1. On the robot computer, check that the launch printed an address such
   as `http://192.168.1.50:8080/`. If it says `127.0.0.1`, only that
   computer can open the page. See
   [step 8](#8-set-the-page-up-for-your-own-robot) to open it to your
   network, and read the security notes there first.
2. On the tablet, open that address in Safari (or any browser).
3. Wait for **linked** at the start of the status strip. The map, the
   robot and the camera pictures appear within a few seconds.

   ![Linked](images/status-strip.png)

4. If it stays on **connecting…**, the page loaded but can't reach the
   robot's data link (port 8765). Check that `foxglove_bridge` is running
   and that no firewall blocks that port.

**Add it to the home screen** (iPad and iPhone): in Safari tap **Share**,
then **Add to Home Screen**, then **Add**. The icon opens the page full
screen, without Safari's address bar. On Android Chrome, use the ⋮ menu
and **Add to Home screen**.

On a phone the page fits like this. The side panels open with ☰ and ⚙:

![On a phone](images/phone.png)

## 2. Tell the robot where it is

Use this when the robot is lost: its lidar points don't line up with the
walls on the map. You need control (**Take control** in the Controls
panel).

1. In **Navigate**, press **Set pose**.
2. Find where the robot really is on the map. Press there and, keeping
   your finger down, **drag in the direction the robot faces**. A green
   arrow follows your finger.

   ![Press at 1, drag toward the robot's heading](images/set-pose.png)

3. Check the bar at the bottom (*pose estimate: x 4.00, y 3.70, 0°*),
   then press **Send**. Press **Cancel** to give up, or press and drag
   again to try once more.
4. Watch the lidar points (red dots) settle onto the walls. If they
   don't, do it again a little more carefully. Driving forward a metre
   often helps the robot lock on.

## 3. Send the robot somewhere

You need control, and the robot must know where it is (step 2).

1. In **Navigate**, press **Set goal**.
2. Press where the robot should go and drag toward the way it should face
   when it gets there. A pink arrow follows your finger.
3. Press **Send**.
4. The pink arrow stays on the map and a green line shows the robot's
   planned path:

   ![Goal running](images/goal-running.png)

5. To stop it on the way, press **STOP**.

If the page says the goal was refused, a behavior such as Patrol is
probably running. Stop or finish it first.

## 4. Drive safely by hand

1. Look at the robot, or at its camera picture, and make sure the way is
   clear.
2. Press **Take control**. The status strip now says **you drive**.
3. Set **Speed** and **Turn** low the first time, for example 0.2 m/s.
4. Press the blue knob and push it gently. Up drives forward, and left and
   right turn. **To stop, just let go.**

   ![Pushing the stick forward and a little left](images/teleop-stick.png)

5. On a computer you can use the arrow keys (or W A S D) instead. **Esc**
   is STOP.
6. Something wrong? Press **STOP**. For anything serious, press
   **E-STOP** (and the robot's own emergency button if you can reach it).
   After an E-STOP, check the robot, then press **Re-arm drives…** and
   confirm before driving again.

   ![E-Stop on, with Re-arm](images/estop.png)

7. When you are done, press **Release control**, so another device can
   take it without surprises.

Good habits:

- The page stops sending if you switch apps, lock the screen or lose
  Wi-Fi, and the robot then stops within a third of a second. Don't count
  on that as your brakes, though: let go of the stick first.
- If someone else needs to drive, they press **Take control from …**.
  Your page tells you who took it.

## 5. Run and pause a behavior

Here the example is the demo robot's **Patrol**. Your robot's behaviors
depend on its config.

1. Take control.
2. In **Behaviors**, set the options, for example **Loops** with − and +.
   The page remembers them for next time.
3. Press the behavior's button (**Patrol**). If it asks *Start patrol
   (loops 2)?*, press **Start**.

   ![Confirm](images/behaviors-confirm.png)

4. The state on the right and the status strip show how it is going (*loop
   1 of 2*). A **PAUSE** button appears in the title bar (1):

   ![Patrol running](images/behavior-running.png)

5. Press **PAUSE** to make the robot wait where it is. The button turns
   into **CONTINUE**; press it to carry on.
6. Press **STOP** to end the behavior completely.

A greyed-out behavior button means it isn't allowed right now. For example,
**Undock** only works on the dock, and nothing else starts while Patrol is
running.

## 6. Take a snapshot

You don't need control for this.

- **One camera:** press the 📷 in the corner of that camera's picture.
- **A choice of cameras, with a label:** press 📷 in the title bar, type a
  label if you like (*egg on table*), and pick a camera or **All cameras**.

  ![Snapshot sheet](images/snapshot-sheet.png)

A message lists the pictures the robot saved. They are on the
robot, under `~/robot_operator/snapshots/<date>/` unless the config
says otherwise, each with a `.json` record of where the robot was and what
it saw.

## 7. Record a video that shows your touches

An iPad screen recording doesn't show your fingers. To show them:

1. Open the page with `?touches=1` added to its address, for example
   `http://192.168.1.50:8080/?touches=1`. (From a home-screen icon, open
   it once in Safari with `?touches=1`; the icon will remember it, because
   the setting is stored on the device.)
2. Start the recording from Control Center (**Screen Recording**).
3. Use the page as usual. A yellow circle follows each finger:

   ![A finger on the stick](images/touches.png)

4. Stop the recording. To turn the circles off, open the page once with
   `?touches=0`.

## 8. Set the page up for your own robot

1. **Copy the example config** and open it in your editor:

   ```bash
   cp src/robot_operator_webpage/robot_operator/config/example_robot.yaml ~/my_robot.yaml
   ```

2. **Name and frames.** Set `robot.name`, and `map_frame` and `base_frame`
   if yours aren't `map` and `base_link`.
3. **Topics.** Run `ros2 topic list` on the robot and fix each topic in
   `displays` and `images` (cameras must be `.../compressed` topics). Keep
   `max_rate_hz` on anything fast, such as lidar, point clouds and cameras;
   that is what keeps Wi-Fi from clogging. Delete what you don't have.
4. **Battery and E-Stop.** Point `status.battery_topic` at your
   `sensor_msgs/BatteryState`, and `safety.estop_service` at your E-Stop
   (`std_srvs/SetBool`). Leave out anything you don't have.
5. **Driving.** Set `teleop.cmd_vel_topic` to an input of your velocity
   mux (for example a `twist_mux` input with a high priority and a short
   timeout), `stamped: true` if your robot wants `TwistStamped`, and
   *low* speed caps to start with.
6. **Navigation.** Keep the `navigation` section if you run Nav2; delete it
   to hide Set pose and Set goal.
7. **Behaviors.** Add a block for each service or action you want as a
   button. Copy from the examples in the file; the
   [configuration reference](../../robot_operator/README.md#behaviors-and-docked_topic)
   explains every field. Delete the section to hide Behaviors.
8. **Gripper.** Only if you have one: see `config/demo_robot.yaml` for a
   complete example with a lift, a wrist and a claw.
9. **Start it:**

   ```bash
   ros2 launch robot_operator operator_launch.py config:=$HOME/my_robot.yaml
   ```

   Open `http://127.0.0.1:8080/` on the robot itself (or through an SSH
   tunnel: `ssh -L 8080:127.0.0.1:8080 -L 8765:127.0.0.1:8765 robot`, then
   open `http://localhost:8080/` on your laptop). Check that every display
   has a green dot. A dot that stays amber means a wrong topic name.
10. **Open it to your home network** once it works. Set

    ```yaml
    network:
      address: auto              # this machine's address inside the subnet
      subnet: 192.168.1.0/24     # your home network
    ```

    and restart. **Anyone who can reach that address can take control and
    drive the robot.** There is no password. Only do this on a network
    where you trust every device, never forward the ports on your router,
    and use a VPN or SSH tunnel for access from outside. The
    [security model](../../README.md#security-model-read-before-opening-it-to-your-network)
    explains this in full.
11. **Test the stops before anything else**: take control, drive slowly,
    let go (the robot should stop), press STOP while driving, press E-STOP
    and re-arm, and close the page while driving (the robot should stop
    within a third of a second).
