// The reference robots: a rover, a long rover, a rover on two wheels, a car, an arm, a quadruped, a linkage, a
// palletizer's arm, a five-bar and a rover carrying a lift built from
// shapes, and a rover on mecanum wheels and one on tracks from the Wheels parts, which the
// tests export and simulate and which fixtures/robots holds for opening in
// the app. Each is as large as the motors in the
// catalogue can drive: the rover and car on 37 mm gearmotors (TurtleBot and
// 1/10 RC car class), the quadruped and arm on STS3215 smart servos (Pupper
// and SO-101 class), so that they sit at a believable size in a world.
import { defaultParams } from '../geometry/shapes';
import { emptyDoc } from '../model/file';
import type { Doc, SceneNode, ShapeKind, Vec3 } from '../model/types';
import { jointFit } from './defaults';
import { linkNodes } from './model';
import { motorFigures, motorOf } from './motors';
import { defaultJoint, defaultLink, defaultSensor } from './types';
import type { CollisionKind, DriveRole, Robot, RobotJoint } from './types';
import { getGenerator } from '../parts/generators';
import { sanitizeParams } from '../parts/generators/types';
import { mecanumRollers } from '../parts/generators/wheels';
import { trackFigures, trackInPart } from '../parts/generators/track';

let next = 0;
const id = (): string => `fx${String(++next).padStart(6, '0')}`;

function shape(kind: ShapeKind, name: string, pos: Vec3, size: Vec3, rot: Vec3 = [0, 0, 0], color = '#8fa3bf'): SceneNode {
  return { id: id(), name, type: 'shape', shape: kind, params: defaultParams(kind), pos, rot, size, hole: false, color };
}

/** A joint from `parent` to `child` at `origin` in the child's frame; its motor figures are fitted once the robot is whole. */
function joint(name: string, parent: SceneNode, child: SceneNode, origin: Vec3, over: Partial<RobotJoint>): RobotJoint {
  return { ...defaultJoint(id(), name, parent.id, child.id, origin), ...over };
}

/** The design, with every joint's effort, velocity and damping fitted to the sides it moves. */
function design(name: string, scene: SceneNode[], robot: Robot): Doc {
  // An id that follows from the name: the files written from these stay the same from one run to the next.
  const doc = { ...emptyDoc(), id: `fx${name.toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 32) };
  doc.name = name;
  doc.scene = scene;
  const nodes = linkNodes(scene);
  doc.robot = { ...robot, joints: robot.joints.map((j) => ({ ...j, ...(j.motor ? motorFigures(motorOf(j.motor)!) : jointFit(robot, nodes, j)), ...(j.velocity !== 90 ? { velocity: j.velocity } : {}) })) };
  return doc;
}

/**
 * A box on four wheels: the wheels lie along X (cylinders turned 90° about Y), so it drives along Y. `track` is
 * from the wheels of one side to the other's and `base` from the back axle to the front one, mm: the rover is wider
 * than it is long, and the long rover, which has to drag its wheels much farther sideways to turn, twice as long as wide.
 * `perSide` wheels a side stand evenly from the back axle to the front one.
 */
function rover(name = 'Reference rover', track = 280, base = 220, perSide = 2): Doc {
  const body = shape('box', 'Body', [0, 0, 80], [track - 40, base + 100, 80]);
  const places = Array.from({ length: perSide }, (_, i) => -1 + (2 * i) / (perSide - 1));
  const where = (sy: number) => (sy < 0 ? 'back' : sy > 0 ? 'front' : 'middle');
  const wheels = [-1, 1].flatMap((sx) => places.map((sy) => shape('cylinder', `Wheel ${sx < 0 ? 'left' : 'right'} ${where(sy)}`, [(sx * track) / 2, (sy * base) / 2, 50], [100, 100, 40], [0, 90, 0], '#e8853a')));
  const joints = wheels.map((w) => joint(`${w.name} joint`, body, w, [0, 0, 0], { type: 'continuous', motor: '37d-70' }));
  const sideOf = (w: SceneNode) => (w.pos[0] < 0 ? 'left' : 'right');
  // A coarse scanner on the body's top, above the wheels: 130 mm up, so a range much past 4 m would read the floor at the far end.
  const lidar = { ...defaultSensor(id(), 'Lidar', 'lidar', body.id, [0, 0, 50]), lidar: { samples: 36, hfov: 360, min: 100, max: 4000 } };
  // An IMU at the body's center, for odometry.
  const imu = defaultSensor(id(), 'IMU', 'imu', body.id, [0, 0, 0]);
  // A small color camera at the front of the body's top, turned to look the way the rover drives (+Y) and tilted 20° down at the floor ahead; its near clip is short so the floor at the bottom of the picture stays inside it.
  const camera = { ...defaultSensor(id(), 'Camera', 'camera', body.id, [0, base / 2 + 55, 40]), rot: [0, 20, 90] as Vec3, camera: { hfov: 80, width: 320, height: 240, near: 50, far: 10000 } };
  return design(name, [body, ...wheels], {
    root: body.id,
    base: 'free',
    links: [{ ...defaultLink(body.id), collision: 'box' }, ...wheels.map((w) => ({ ...defaultLink(w.id), collision: 'cylinder' as CollisionKind, friction: 1 }))],
    joints,
    sensors: [lidar, imu, camera],
    drive: { kind: 'differential', roles: Object.fromEntries(joints.map((j, i) => [j.id, sideOf(wheels[i])])) },
    control: true,
  });
}

/** A rover on three wheels a side, which slide as it turns: twice as long as wide, as the long rover. Not a reference robot: the tests make it. */
export const sixWheeledRover = (): Doc => rover('Six-wheeled rover', 280, 400, 3);

/**
 * A rover on two wheels and a ball caster: the wheels lie along X and it drives along Y, as the rover does. It turns
 * about the middle of its axle, which is the middle of its body, without sliding a wheel sideways, so it turns as
 * much as it is told; the caster, which has next to no grip, is dragged round behind. Its weight (a battery's, say)
 * is low and well behind the axle, so that braking as hard as its wheels grip does not tip it onto its nose.
 */
function twoWheeled(): Doc {
  const body = shape('box', 'Body', [0, 0, 50], [220, 240, 40]);
  const wheels = [-1, 1].map((sx) => shape('cylinder', `Wheel ${sx < 0 ? 'left' : 'right'}`, [sx * 135, 0, 50], [100, 100, 40], [0, 90, 0], '#e8853a'));
  const caster = shape('sphere', 'Caster', [0, -90, 15], [30, 30, 30], [0, 0, 0], '#5b6b82');
  const joints = wheels.map((w) => joint(`${w.name} joint`, body, w, [0, 0, 0], { type: 'continuous', motor: '37d-70' }));
  const imu = defaultSensor(id(), 'IMU', 'imu', body.id, [0, 0, 0]);
  return design('Reference two-wheeled rover', [body, ...wheels, caster], {
    root: body.id,
    base: 'free',
    links: [
      { ...defaultLink(body.id), collision: 'box', mass: { kind: 'measured', grams: 900, center: [0, -60, -10] } },
      ...wheels.map((w) => ({ ...defaultLink(w.id), collision: 'cylinder' as CollisionKind, friction: 1 })),
      { ...defaultLink(caster.id), collision: 'sphere', friction: 0.05 },
    ],
    joints: [...joints, joint('Caster mount', body, caster, [0, 0, 0], { type: 'fixed' })],
    sensors: [imu],
    drive: { kind: 'differential', roles: { [joints[0].id]: 'left', [joints[1].id]: 'right' } },
    control: true,
  });
}

/** A part from the library as it stands in a design: `natural` is the box its generator makes. */
function part(generator: string, name: string, params: Record<string, string | number>, natural: Vec3, pos: Vec3, rot: Vec3, color = '#e8853a'): SceneNode {
  const def = getGenerator(generator);
  return { id: id(), name, type: 'part', part: def.id, params: sanitizeParams(def, params), natural, pos, rot, size: natural, hole: false, color };
}

/**
 * The rover on four mecanum wheels from the Wheels parts, each of the hand its corner wants: it drives along Y
 * like the rover, and slides along X on its rollers. `size` is the wheel's, of those the part offers; the rover
 * is as much larger or smaller than the one on 100 mm wheels.
 */
export function mecanumRover(size = '100'): Doc {
  const figures = mecanumRollers(sanitizeParams(getGenerator('mecanum-wheel'), { size }));
  const d = 2 * figures.radius;
  const k = d / 100;
  const body = shape('box', 'Body', [0, 0, 80 * k], [240 * k, 320 * k, 80 * k]);
  const corners = [-1, 1].flatMap((sx) => [-1, 1].map((sy) => ({ sx, sy })));
  // Front left and rear right take a left wheel, the other two a right one.
  const wheels = corners.map(({ sx, sy }) => part('mecanum-wheel', `Wheel ${sy < 0 ? 'rear' : 'front'} ${sx < 0 ? 'left' : 'right'}`, { size, hand: sx * sy < 0 ? 'left' : 'right' }, [d, d, figures.width], [sx * (125 * k + figures.width / 2), sy * 110 * k, d / 2], [0, 90, 0]));
  const joints = wheels.map((w) => joint(`${w.name} joint`, body, w, [0, 0, 0], { type: 'continuous', motor: '37d-70' }));
  const imu = defaultSensor(id(), 'IMU', 'imu', body.id, [0, 0, 0]);
  return design('Reference mecanum rover', [body, ...wheels], {
    root: body.id,
    base: 'free',
    // The wheels are left as they come: robot mode gives a wheel part its rollers and its grip.
    links: [{ ...defaultLink(body.id), collision: 'box' }],
    joints,
    sensors: [imu],
    drive: { kind: 'mecanum', roles: Object.fromEntries(joints.map((j, i) => [j.id, `${corners[i].sy < 0 ? 'rear' : 'front'}-${corners[i].sx < 0 ? 'left' : 'right'}` as DriveRole])) },
    control: true,
  });
}

/**
 * A rover on two tracks from the Wheels parts, a Track part each side with its rail to the body: it drives along
 * Y like the rover. The left track is the right one mirrored, as a user makes it. Each hangs from the body by a
 * joint on its sprocket's axle, which is its part in the drive. `settings` are the Track part's.
 */
export function trackedRover(settings: Record<string, string | number> = {}): Doc {
  const figures = trackFigures(sanitizeParams(getGenerator('track'), settings));
  const { min, max } = figures.box;
  const natural: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const center = min.map((v, i) => (v + max[i]) / 2) as Vec3;
  const long = Math.max(300, natural[0]);
  const body = shape('box', 'Body', [0, 0, 30 + 25], [140, long, 50]);
  // Standing as the part comes, turned to run along Y; the rail is then on the side toward -X, which is the body's for the track on the right.
  const tracks = [-1, 1].map((sx): SceneNode => ({ ...part('track', `Track ${sx < 0 ? 'left' : 'right'}`, settings, natural, [sx * (75 + natural[1] / 2), 0, natural[2] / 2], [0, 0, 90]), ...(sx < 0 ? { flip: [false, true, false] as [boolean, boolean, boolean] } : {}) }));
  // On the sprocket's axle, in the middle of the track's width, as the part's own frame has it.
  const axle = trackInPart([0, 0], figures.width / 2).map((v, i) => v - center[i]) as Vec3;
  const joints = tracks.map((t) => joint(`${t.name} joint`, body, t, axle, { type: 'continuous', axis: [0, 1, 0], motor: '37d-70' }));
  const imu = defaultSensor(id(), 'IMU', 'imu', body.id, [0, 0, 0]);
  return design('Reference tracked rover', [body, ...tracks], {
    root: body.id,
    base: 'free',
    // The tracks are left as they come: robot mode gives a track part the wheels that stand in for its belt, and its grip.
    links: [{ ...defaultLink(body.id), collision: 'box' }],
    joints,
    sensors: [imu],
    drive: { kind: 'differential', roles: { [joints[0].id]: 'left', [joints[1].id]: 'right' } },
    control: true,
  });
}

/** A three-joint arm on a plate bolted to the bench: a turret turning about Z, then two segments turning about X. */
function arm(): Doc {
  const plate = shape('box', 'Base plate', [0, 0, 7.5], [120, 120, 15]);
  const turret = shape('cylinder', 'Turret', [0, 0, 37.5], [75, 75, 45], [0, 0, 0], '#e8853a');
  const upper = shape('box', 'Upper arm', [0, 0, 150], [30, 30, 180]);
  const fore = shape('box', 'Forearm', [0, 0, 315], [24, 24, 150]);
  return design('Reference arm', [plate, turret, upper, fore], {
    root: plate.id,
    base: 'fixed',
    links: [{ ...defaultLink(plate.id), collision: 'box' }, { ...defaultLink(turret.id), collision: 'cylinder' }, { ...defaultLink(upper.id), collision: 'box' }, { ...defaultLink(fore.id), collision: 'box' }],
    joints: [
      joint('Turret joint', plate, turret, [0, 0, -22.5], { axis: [0, 0, 1], lower: -170, upper: 170, motor: 'sts3215' }),
      joint('Shoulder', turret, upper, [0, 0, -90], { axis: [1, 0, 0], lower: -90, upper: 90, motor: 'sts3215' }),
      joint('Elbow', upper, fore, [0, 0, -75], { axis: [1, 0, 0], lower: -120, upper: 120, motor: 'xl430' }),
    ],
    sensors: [],
    control: true,
  });
}

/** A body on four two-segment legs, hips and knees turning about Y, feet on the floor. */
function quadruped(): Doc {
  const body = shape('box', 'Body', [0, 0, 230], [260, 120, 60]);
  const scene = [body];
  const joints: RobotJoint[] = [];
  const links = [{ ...defaultLink(body.id), collision: 'box' as CollisionKind }];
  const feet: Robot['sensors'] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const leg = `${sy < 0 ? 'rear' : 'front'} ${sx < 0 ? 'left' : 'right'}`;
      const upper = shape('box', `Upper leg ${leg}`, [sx * 110, sy * 72, 150], [24, 24, 100], [0, 0, 0], '#e8853a');
      const lower = shape('box', `Lower leg ${leg}`, [sx * 110, sy * 72, 50], [20, 20, 100]);
      scene.push(upper, lower);
      links.push({ ...defaultLink(upper.id), collision: 'box' }, { ...defaultLink(lower.id), collision: 'box', friction: 1 });
      joints.push(joint(`Hip ${leg}`, body, upper, [0, 0, 50], { axis: [0, 1, 0], lower: -60, upper: 60, motor: 'sts3215' }), joint(`Knee ${leg}`, upper, lower, [0, 0, 50], { axis: [0, 1, 0], lower: -90, upper: 90, motor: 'sts3215' }));
      // The foot feels the floor: a touch sensor at the shin's bottom.
      feet.push(defaultSensor(id(), `Foot ${leg}`, 'touch', lower.id, [0, 0, -50]));
    }
  }
  // An IMU at the body's center: what a gait controller reads first.
  const imu = defaultSensor(id(), 'IMU', 'imu', body.id, [0, 0, 0]);
  return design('Reference quadruped', scene, { root: body.id, base: 'free', links, joints, sensors: [...feet, imu], control: true });
}

/** A car: driven rear wheels, and front wheels on knuckles that steering joints turn, as an Ackermann drive. */
function car(): Doc {
  const body = shape('box', 'Body', [0, 0, 70], [200, 440, 80]);
  const rear = [-1, 1].map((sx) => shape('cylinder', `Rear wheel ${sx < 0 ? 'left' : 'right'}`, [sx * 120, -160, 45], [90, 90, 36], [0, 90, 0], '#e8853a'));
  const knuckles = [-1, 1].map((sx) => shape('box', `Knuckle ${sx < 0 ? 'left' : 'right'}`, [sx * 122, 160, 45], [40, 40, 40]));
  const front = [-1, 1].map((sx) => shape('cylinder', `Front wheel ${sx < 0 ? 'left' : 'right'}`, [sx * 162, 160, 45], [90, 90, 36], [0, 90, 0], '#e8853a'));
  const drive = rear.map((w) => joint(`${w.name} joint`, body, w, [0, 0, 0], { type: 'continuous', motor: '37d-70' }));
  const steer = knuckles.map((k) => joint(`${k.name} steering`, body, k, [0, 0, 0], { axis: [0, 0, 1], lower: -30, upper: 30, motor: 'mg996r' }));
  const roll = front.map((w, i) => joint(`${w.name} joint`, knuckles[i], w, [0, 0, 0], { type: 'continuous' }));
  const scene = [body, ...rear, ...knuckles, ...front];
  // A depth camera at the front of the body's top, looking the way the car drives (+Y), mounted upside down (rolled 180°) as a bracket often has it.
  const depth = { ...defaultSensor(id(), 'Depth', 'depth', body.id, [0, 225, 40]), rot: [180, 0, 90] as Vec3, camera: { hfov: 80, width: 320, height: 240, near: 100, far: 10000 } };
  return design('Reference car', scene, {
    root: body.id,
    base: 'free',
    links: [{ ...defaultLink(body.id), collision: 'box' }, ...knuckles.map((k) => ({ ...defaultLink(k.id), collision: 'box' as CollisionKind })), ...[...rear, ...front].map((w) => ({ ...defaultLink(w.id), collision: 'cylinder' as CollisionKind, friction: 1 }))],
    joints: [...drive, ...steer, ...roll],
    sensors: [depth],
    drive: { kind: 'ackermann', roles: { [drive[0].id]: 'left', [drive[1].id]: 'right', [steer[0].id]: 'steer-left', [steer[1].id]: 'steer-right' } },
    control: false,
  });
}

/**
 * A four-bar linkage on a plate bolted down: a crank and a rocker carry a coupler, which stays level as they swing.
 * The crank has the motor; the other three joints are passive, and the one from the rocker to the coupler closes the loop.
 */
function linkage(): Doc {
  const plate = shape('box', 'Plate', [0, 0, 7.5], [60, 200, 15]);
  const crank = shape('box', 'Crank', [0, -50, 65], [10, 10, 100], [0, 0, 0], '#e8853a');
  const rocker = shape('box', 'Rocker', [0, 50, 65], [10, 10, 100]);
  // Beside the two bars, as a bar pinned to them is, so that it touches neither.
  const coupler = shape('box', 'Coupler', [14, 0, 115], [10, 110, 10]);
  const hinge = (name: string, parent: SceneNode, child: SceneNode, origin: Vec3, over: Partial<RobotJoint> = {}) => joint(name, parent, child, origin, { axis: [1, 0, 0], lower: -60, upper: 60, ...over });
  const joints = [
    hinge('Crank joint', plate, crank, [0, 0, -50], { motor: 'sts3215' }),
    hinge('Rocker joint', plate, rocker, [0, 0, -50], { passive: true }),
    hinge('Coupler joint', crank, coupler, [-14, -50, 0], { lower: -120, upper: 120, passive: true }),
    hinge('Closing joint', rocker, coupler, [-14, 50, 0], { lower: -120, upper: 120, passive: true }),
  ];
  const scene = [plate, crank, rocker, coupler];
  return design('Reference linkage', scene, { root: plate.id, base: 'fixed', links: scene.map((n) => ({ ...defaultLink(n.id), collision: 'box' as CollisionKind })), joints, sensors: [], control: true });
}

/** A hinge about X between two bars of a linkage. */
const barHinge = (name: string, parent: SceneNode, child: SceneNode, origin: Vec3, over: Partial<RobotJoint> = {}): RobotJoint => joint(name, parent, child, origin, { axis: [1, 0, 0], lower: -60, upper: 60, ...over });

/** The design of a linkage bolted down, each of its links colliding as its box. */
const bolted = (name: string, scene: SceneNode[], joints: RobotJoint[]): Doc =>
  design(name, scene, { root: scene[0].id, base: 'fixed', links: scene.map((n) => ({ ...defaultLink(n.id), collision: 'box' as CollisionKind })), joints, sensors: [], control: true });

/**
 * A palletizer's arm: the shoulder and the elbow have motors, and two parallelograms keep the plate at the wrist level
 * whatever they do. The second hangs from the elbow plate the first holds level, so that the two loops share its joint.
 */
export function palletizer(): Doc {
  const plate = shape('box', 'Plate', [0, 0, 7.5], [80, 160, 15]);
  const upper = shape('box', 'Upper arm', [0, 0, 75], [10, 10, 120], [0, 0, 0], '#e8853a');
  const rod = shape('box', 'Lower rod', [0, -40, 75], [10, 10, 120]);
  const elbow = shape('box', 'Elbow plate', [14, -20, 155], [10, 50, 50]);
  const fore = shape('box', 'Forearm', [0, 60, 135], [10, 120, 10], [0, 0, 0], '#e8853a');
  const upperRod = shape('box', 'Upper rod', [28, 60, 175], [10, 120, 10]);
  const wrist = shape('box', 'Wrist plate', [14, 120, 155], [10, 10, 50]);
  return bolted('Palletizer', [plate, upper, rod, elbow, fore, upperRod, wrist], [
    barHinge('Shoulder', plate, upper, [0, 0, -60], { motor: 'sts3215' }),
    barHinge('Rod foot', plate, rod, [0, 0, -60], { passive: true }),
    barHinge('Elbow', upper, fore, [0, -60, 0], { motor: 'sts3215' }),
    barHinge('Elbow plate joint', upper, elbow, [-14, 20, -20], { passive: true }),
    barHinge('Rod top', rod, elbow, [-14, -20, -20], { passive: true }),
    barHinge('Upper rod joint', elbow, upperRod, [-14, -60, 0], { passive: true }),
    barHinge('Wrist joint', fore, wrist, [-14, 0, -20], { passive: true }),
    barHinge('Upper rod end', upperRod, wrist, [14, 0, 20], { passive: true }),
  ]);
}

/** A five-bar: two cranks with a motor each carry two bars that meet at the tip, which goes where the two put it. */
export function fiveBar(): Doc {
  const plate = shape('box', 'Plate', [0, 0, 7.5], [60, 200, 15]);
  const cranks = [-1, 1].map((s) => shape('box', `Crank ${s < 0 ? 'left' : 'right'}`, [0, s * 50, 55], [10, 10, 80], [0, 0, 0], '#e8853a'));
  const long = Math.hypot(50, 70);
  const lean = (Math.atan2(50, 70) * 180) / Math.PI;
  const bars = [-1, 1].map((s) => shape('box', `Bar ${s < 0 ? 'left' : 'right'}`, [s < 0 ? 14 : 28, s * 25, 130], [10, 10, long], [s * lean, 0, 0]));
  return bolted('Five-bar', [plate, ...cranks, ...bars], [
    ...cranks.map((c) => barHinge(`${c.name} joint`, plate, c, [0, 0, -40], { motor: 'sts3215', lower: -45, upper: 45 })),
    ...bars.map((b, i) => barHinge(`${b.name} joint`, cranks[i], b, [i ? -28 : -14, 0, -long / 2], { passive: true, lower: -120, upper: 120 })),
    barHinge('Tip joint', bars[0], bars[1], [-14, 0, long / 2], { passive: true, lower: -120, upper: 120 }),
  ]);
}

/** The rover carrying a four-bar lift on its back whose crank begins 20 degrees over: a drive and a loop with a start in one robot. */
export function liftRover(): Doc {
  const doc = rover('Lift rover');
  const body = doc.scene[0];
  const [crank, rocker] = [-1, 1].map((s) => shape('box', s < 0 ? 'Crank' : 'Rocker', [60, s * 50, 170], [10, 10, 100], [0, 0, 0], '#e8853a'));
  const coupler = shape('box', 'Coupler', [74, 0, 220], [10, 110, 10]);
  const added = [crank, rocker, coupler];
  const robot = doc.robot!;
  return design(doc.name, [...doc.scene, ...added], {
    ...robot,
    links: [...robot.links, ...added.map((n) => ({ ...defaultLink(n.id), collision: 'box' as CollisionKind }))],
    joints: [
      ...robot.joints,
      barHinge('Crank joint', body, crank, [0, 0, -50], { motor: 'sts3215', start: 20 }),
      barHinge('Rocker joint', body, rocker, [0, 0, -50], { passive: true }),
      barHinge('Coupler joint', crank, coupler, [-14, -50, 0], { passive: true, lower: -120, upper: 120 }),
      barHinge('Closing joint', rocker, coupler, [-14, 50, 0], { passive: true, lower: -120, upper: 120 }),
    ],
  });
}

export const ROBOTS: { file: string; make: () => Doc }[] = [
  { file: 'rover', make: () => rover() },
  { file: 'car', make: car },
  { file: 'arm', make: arm },
  { file: 'quadruped', make: quadruped },
  { file: 'linkage', make: linkage },
  { file: 'mecanum', make: () => mecanumRover() },
  { file: 'tracked', make: () => trackedRover() },
  // Last, so that the others' objects keep the ids they had.
  { file: 'long', make: () => rover('Reference long rover', 200, 400) },
  { file: 'two', make: twoWheeled },
  { file: 'palletizer', make: palletizer },
  { file: 'five-bar', make: fiveBar },
  { file: 'lift', make: liftRover },
];
