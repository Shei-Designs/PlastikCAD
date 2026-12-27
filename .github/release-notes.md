PlastikCAD is a desktop app for fast solid modeling of 3D parts and robots: drop shapes and parametric parts on the plate, turn some into holes and group them into a part; give the parts joints, motors and sensors and they are a robot to test-drive and export for a simulator. It runs locally; nothing of yours leaves your machine unless you link a Google Drive. Free software under the GPL-3.0.

## New in 0.3.0

**Robots**

- **Wheels and tracks**: a Wheels family in the parts, with a plain wheel, a mecanum wheel and a track. A mecanum robot slides sideways and a robot on tracks drives, in the test drive and in every simulator.
- **Linkages**: joints can close a loop, such as a four-bar or a palletizer's arm. The app asks once which joint has the motor; the others move freely, in every export and the test drive.
- **Import URDF… reads Xacro files** too, with the files they include and a box for their arguments. Inertia, start positions and torque commands are read from the file.
- **Joints**: a start position for each joint, and a command by position or by torque for a controller of your own. Copying or mirroring a link takes its joints, settings and sensors along.
- **Links**: a weighed link takes a center of mass and an inertia. Collision shapes are shown on the plate, take typed sizes, and can be split into convex pieces.
- **Test drive**: *Hold in the air* to try a walker's joints, marks where the robot touches the floor, and two pads on the plate to drive with where there is no keyboard.
- **Simulators agree**: wheels grip, steer and turn much more alike in MuJoCo, Gazebo and Isaac Sim, and a link's friction means the same in each. Export a robot again to get this: one made with an earlier version may drive a little differently.

**Modeling**

- **Inches**: **File → Units…** shows and takes lengths in inches. Designs and exports stay in millimeters.
- **STEP export**: gears, screws, nuts, lead screws and worms go out with their teeth and threads as true surfaces, in much smaller files. An object that cannot be written stops the export and is named, where it used to be left out.
- **New parts**: screw holes in inch sizes, a straight piece of timing belt to cut a slot that holds a belt's end, and a V-belt pulley's mate in the mating wizard.
- **Mesh import**: a file made of open surfaces comes in as one object in its colors, a mesh keeps its file's origin, and a PLY file's point colors run across each face.
- **By touch**: a swipe that begins on a slider scrolls the panel; a drag along it or a tap still sets it.
- **Custom parts**: deleting one says that it cannot be undone, and a part deleted on another device is gone here as well.

## What's in it

- **Shapes and holes** – boxes, cylinders, wedges, domes and more; any object adds material or cuts it away, and groups never bake anything in.
- **Parametric parts** – spur, helical, herringbone, ring, rack, bevel and worm gears with a throated worm wheel, timing pulleys, belts and sprockets, wheels and tracks, metric and inch screws and nuts, screw holes and bearing seats that cut their own fit, aluminium rails, pipes and ducts, fan cutouts, panel connectors, motor mounts, and dev boards (Raspberry Pi, Arduino, ESP32, Jetson) with their holes and sockets.
- **Mating wizard** – pick a gear and add its mate (gear, ring, rack, worm wheel or bevel pair), the other pulley or sprocket of a belt or chain drive, or the sun and planets of a ring gear, with a live preview, meshed and placed at the right centre distance.
- **Array** – a panel that copies the selection in a row, a grid or a circle, and stays open while you turn the view.
- **Text** – seven print-friendly fonts, in Latin, Cyrillic, Greek and Vietnamese, bent round a cylinder or laid along an arc.
- **Pictures and textures** – wrap a picture round an object or tile it over every side; imported meshes keep their own UV layout. Pictures and textures travel in GLB exports.
- **Robot mode** – make the design a robot: links, joints with real motor figures, sensors (camera, lidar, IMU, touch), linkages, a drive on wheels, mecanum wheels or tracks, and a MuJoCo test drive right on the plate. Exports a ROS 2 package (RViz and Gazebo), an SDF model, a MuJoCo model with Python starters, or an Isaac Sim stage.
- **Import and export** – STL, OBJ, PLY, 3MF, GLB/glTF and Collada meshes, STEP solids from a CAD program with their names and colors, SVG and DXF drawings, PNG/JPEG pictures, URDF and Xacro robots, and zip archives of any of these in; STL, 3MF, OBJ, PLY, GLB, STEP, SVG and DXF out. A STEP file carries true surfaces (planes, cylinders, cones, spheres, tori, the teeth of a helical gear, a thread) wherever an object can be rebuilt from what it is.
- **Projects** – autosaved locally, with earlier saves to go back to and a trash, and optional Google Drive sync. A design from an older version opens in a newer one as it is; one from a newer version is offered as a copy without what the older one does not know.
- **Updates** – the desktop app looks for a newer version when it starts (a switch in File → About turns that off) and installs it when you say so. The AppImage updates itself; the `.deb` and `.rpm` are updated by installing the new package.
- **Languages and units** – English and French (File → Language…), millimeters or inches (File → Units…).

## Download

| Platform | File to pick |
| --- | --- |
| Windows | `…_x64-setup.exe` (installer) or `…_x64_en-US.msi` |
| macOS, Apple Silicon (M1 and later) | `…_aarch64.dmg` |
| macOS, Intel | `…_x64.dmg` |
| Linux, any distribution | `…_amd64.AppImage` (make it executable, then run it) |
| Debian / Ubuntu | `…_amd64.deb` |
| Fedora / openSUSE | `….x86_64.rpm` |

## First launch

These builds are not code-signed yet, so the operating system will ask before running them.

- **Windows:** SmartScreen shows "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **macOS:** open the app once, dismiss the warning, then go to **System Settings → Privacy & Security** and choose **Open Anyway**. If macOS reports that the app is damaged, run `xattr -cr /Applications/PlastikCAD.app` in Terminal and open it again.
- **Linux:** no extra steps.
