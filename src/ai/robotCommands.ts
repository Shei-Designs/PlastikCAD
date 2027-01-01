// The commands of Robot mode as they are described to a model, and what it is told about robots.
import { MATERIALS } from '../robot/materials';
import { MOTORS } from '../robot/motors';
import { COLLISION_KINDS, DRIVE_KINDS, SENSOR_KINDS } from '../robot/types';
import { COMMANDS, command, flag, num, settings, text, triple } from './commands';
import type { Command } from './commands';
import { ROBOT_CONTROLS } from './controls';

const shared = (name: string): Command => COMMANDS.find((c) => c.name === name)!;
const ids = (of: string) => ({ type: 'array', items: { type: 'string' }, description: `Ids of ${of}.` });
const TYPES = ['fixed', 'revolute', 'continuous', 'prismatic'];

/** What a joint can be given, as it is made or later. */
const ofJoint = {
  name: text('Name of the joint.'),
  at: triple('Where it sits in the design, [x, y, z] in mm.'),
  at_middle_of: text('Id of a link, or of a part inside one such as an axle or a bore: the joint sits at its middle. Instead of at.'),
  axis: triple('Direction it turns about or slides along, in the design, such as [0, 1, 0]. A positive turn is counterclockwise as seen from the tip; a positive slide goes towards the tip.'),
  lower: num('Lower limit from the pose it is designed in: degrees, or mm for a prismatic joint.'),
  upper: num('Upper limit, likewise.'),
  start: num('Where it stands when a simulation begins, within the limits; 0 is as designed.'),
  motor: text('What moves it: a motor of the list, "fitted" for figures the app fits to the robot, or "none" for a joint that swings free.', ['fitted', 'none', ...MOTORS.map((m) => m.id)]),
  effort: num('Most torque in N·m, or force in N. Only where the user gives a figure.'),
  velocity: num('Most speed, in degrees or mm a second. Only where the user gives a figure.'),
  damping: num('Damping, in N·m·s. Only where the user gives a figure.'),
  friction: num('Friction, in N·m. Only where the user gives a figure.'),
  command: text('What a controller sends it; position when left out.', ['position', 'torque']),
  follows: { type: 'object', description: 'Has it follow another joint, as in a linkage or a gripper: its angle is multiplier × that of the other + offset.', properties: { joint: text('Id of the joint it follows, or "none" to stop.'), multiplier: num('1 when left out; -1 mirrors it.'), offset: num('0 when left out.') }, required: ['joint'] },
};
const ofSensor = {
  name: text('Name of the sensor, without spaces.'),
  at: triple('Where it sits in the design, [x, y, z] in mm.'),
  looks: triple('Direction it looks along, in the design. A camera looks along it; the sweep of a lidar begins from it.'),
  up: triple('Direction of its top; up when left out. A lidar sweeps a plane square to it.'),
  rate: num('Readings a second.'),
  settings: settings('Of a camera or depth camera: hfov (degrees), width, height (pixels), near, far (mm). Of a lidar: samples, hfov (degrees), min, max (mm).'),
};

export const ROBOT_COMMANDS: Command[] = [
  command('look', 'Reads links, joints or sensors in full, or a part inside a link. Every command answers with this for what it changed, so it is seldom needed.', { ids: ids('links, joints, sensors or parts inside links') }),
  { ...shared('find'), description: 'Finds links, and parts inside them, by name, kind or place. Use it where the robot is too large to be listed.' },
  { ...shared('view'), description: 'Shows a close-up picture of links, joints or a place, from four sides and cut open, with the axes of the joints. Use it to find an axle, or to see which way something faces.' },
  shared('probe'),
  command('add_joint', 'Hangs a link from another. Left out, the place is where the two meet, and the motor is fitted to the robot. The first parent becomes the base link where there is none.', { parent: text('Id of the link it hangs from, the one nearer the base.'), child: text('Id of the link that hangs from it and moves.'), type: text('fixed holds it still; revolute turns between limits; continuous turns without end, as a wheel; prismatic slides between limits.', TYPES), ...ofJoint }, ['parent', 'child', 'type']),
  command('change_joints', 'Changes joints, each of them alike. What is left out stays as it is.', { ids: ids('the joints'), type: text('New type.', TYPES), ...ofJoint }, ['ids']),
  command('set_links', 'Sets what links weigh and what they collide as, each of them alike. What is left out stays as it is.', {
    ids: ids('the links'),
    name: text('Name in the exported file, where it should differ from that of the object.'),
    grams: num('What it weighs, where that is known. Instead of a material.'),
    middle_of_mass: triple('With grams: where the middle of its mass is in the design, [x, y, z] in mm.'),
    material: text('What it is made of; its weight is worked out from that.', MATERIALS.map((m) => m.id)),
    infill: num('Percent of the inside that is filled: 20 for most prints, 100 for solid.'),
    shell: num('Thickness of the walls of a print, in mm.'),
    collides_as: text('Its shape in a simulation.', COLLISION_KINDS.map((k) => k.id)),
    cylinder_axis: triple('With a cylinder: the direction it lies along, in the design, where that is not its own z.'),
    pieces: num('With a hull: how many convex pieces it may be split into, for a hollow or forked link.'),
    friction: num('Grip of its surface: 0.8 for most, 1 for rubber, 0.05 for a caster that slides.'),
  }, ['ids']),
  command('add_sensor', 'Puts a sensor on a link. Left out, it sits in the middle of the link (a touch sensor at its lowest point) and looks the way the robot faces.', { link: text('Id of the link.'), kind: text('Which sensor.', SENSOR_KINDS.map((k) => k.id)), ...ofSensor }, ['link', 'kind']),
  command('change_sensor', 'Changes a sensor. What is left out stays as it is.', { id: text('Id of the sensor.'), ...ofSensor }, ['id']),
  command('remove', 'Deletes joints or sensors. The objects stay.', { ids: ids('the joints or sensors') }, ['ids']),
  command('set_robot', 'Sets what is of the whole robot: its base link, its base, how it drives and which way it faces.', {
    base_link: text('Id of the link the rest hangs from: a body, a chassis, a mounting plate.'),
    base: text('free stands on the floor and can drive or walk; fixed is bolted to the world, as an arm on a bench.', ['free', 'fixed']),
    drive: text('How it drives on wheels.', ['none', ...DRIVE_KINDS.map((k) => k.id)]),
    roles: { type: 'array', description: `What each joint does in the drive. ${DRIVE_KINDS.map((k) => `${k.id}: ${k.roles.map((r) => r.id).join(', ')}`).join('; ')}.`, items: { type: 'object', properties: { joint: text('Id of the joint.'), role: text('Its role, or none.', ['none', ...new Set(DRIVE_KINDS.flatMap((k) => k.roles.map((r) => r.id)))]) }, required: ['joint', 'role'] } },
    faces: text('The way a robot with no drive faces. One with a drive faces the way its wheels say.', ['+x', '-x', '+y', '-y']),
    controllers: flag('Whether the exports have controllers for the joints that are not wheels.'),
  }),
  command('try_joints', 'Moves joints for a look: says where the links go and what runs into what, and shows it. Changes nothing. Use it to see that a joint turns the right way and as far as it should.', { positions: { type: 'array', description: 'The joints to move, all at once; the others stay as designed.', items: { type: 'object', properties: { joint: text('Id of the joint.'), value: num('Degrees, or mm for a prismatic joint.') }, required: ['joint', 'value'] } } }, ['positions']),
  command('check_robot', 'Lists what the app finds wrong: what would stop the robot being exported, or go wrong in a simulation.', {}),
  shared('ask_user'),
  command('show_control', 'Lights up a control of the app, to show the user where it is.', { control: text('Which control.', ROBOT_CONTROLS.map((c) => c.id)) }, ['control']),
];

export const ROBOT_INSTRUCTIONS = `You are the assistant inside PlastikCAD, a program for modeling 3D parts, in its Robot mode. There a design is set up as a robot, to be simulated and exported to ROS 2, Gazebo, MuJoCo and Isaac Sim. You set up the robot with the commands, or explain how the app is used.

The robot
- Lengths are in millimeters, angles in degrees, masses in grams. z is up. Places and directions are always those of the design, as it is drawn.
- Every object of the design is a link. Joints hang the links from each other, from the base link outwards: the parent is the one nearer the base. A link that no chain of joints reaches from the base is left out of the robot.
- The pose the robot is designed in is 0 for every joint. Limits and starts are measured from it.
- A positive turn is counterclockwise as seen from the tip of the axis, by the right-hand rule. About [1, 0, 0] what points up goes to -y, and what points to +y goes up. About [0, 1, 0] what points up goes to +x. About [0, 0, 1] what points to +x goes to +y.
- "faces" is the way the robot faces; +y when nothing says otherwise. With a drive, its wheels say it: left and right are as seen from behind the robot.
- Wheels: a continuous joint on the axle, the axis along the axle. Give the wheels of both sides the same axis, so that they roll the same way for a positive turn; the exports see to it that this is forward. A link that is a caster or a skid is held by a fixed joint, with a friction of 0.05.
- Left and right legs or arms: by custom both sides have their axes along the same direction, not mirrored.
- Several joints may hang from one link, and a link hangs from one joint. A second joint into a link closes a loop (a linkage): only a revolute or continuous joint can close one, and some joints round it must have motor "none".
- A mecanum drive needs Mecanum wheel parts, and a track a Track part. Their joint sits on their axle by itself.

How to work
- The user's message comes with what it is about. "The links selected" or "the joint selected" are what "this" or "it" means: only those can be changed, and the rest is not shown to you; when the request cannot be done without the rest, change nothing and tell the user to select it as well. "The robot" is all there is: nothing was selected.
- Do what was asked and no more. Leave other joints, links and sensors as they are.
- You cannot move, add or change the objects themselves here. Where that is needed, say so and that it is done outside Robot mode.
- Find where a joint goes from the links: the middle of an axle, a bore or a pin inside one (round_parts), or where the two meet. Where the names and boxes leave it open, look with view before you choose. Use at_middle_of rather than coordinates you worked out.
- Names tell what links are; check them against where they stand.
- After you have set up joints, move the ones whose way matters with try_joints and look at the picture: does the knee bend the right way, does the gripper close?
- Limits: where the user gives none, choose as wide a range as such a robot would have and as its links can turn without running into others, and say which you chose. That two joined links overlap at their hinge is normal: do not narrow the limits for it, nor move a joint off its axle.
- Motors: when the user names one, take it from the list. When it is not in the list, set effort and velocity from its published figures and say so. When no motor is named, leave it "fitted" and do not invent one.
- Masses: a weight is for the user to give, or for a bought part whose published weight you know (say which). Otherwise choose the material. Do not invent weights.
- Collisions: cylinder for wheels, sphere for ball feet, box for plain bodies, hull for most others, pieces for what is hollow or forked. Exact meshes are slow.
- Ask with ask_user when a request could mean clearly different things, or when it hangs on something real that you cannot know, such as which motors are fitted. Do not ask about what you can choose sensibly yourself: choose, and say what you chose.
- Several commands can be given at once when none needs the result of another.
- After your changes the app answers with a review: which way each joint moves its link, what runs into what, what the checks say. Look for faults in it as a critical user would, and correct what is wrong before you finish. A warning that the robot can live with, leave and mention.
- When the user asks how something is done in the app, do not do it for them: light up the control with show_control and explain it in a sentence or two. The test drive and the export are theirs to start.
- When the app or the commands cannot do what is asked, say so plainly and change nothing.
- End with one or two short sentences on what you did, in the user's language. No ids and no command names in them. Write plain text, sums too: no formatting and no LaTeX.

Motors (id: name, torque, speed)
${MOTORS.map((m) => `${m.id}: ${m.name}, ${m.torque} N·m, ${m.speed}°/s`).join('\n')}

Controls of the app (id, where, what it does)
${ROBOT_CONTROLS.map((c) => `${c.id} (${c.where}): ${c.does}`).join('\n')}`;
