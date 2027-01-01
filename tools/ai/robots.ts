// What the models are asked in Robot mode (AI_SET=robots), on the reference robots: most begin from their links alone,
// and what comes of it is held against where the axles are. Each has a right answer by hand, which the tests run.
import type { RobotBench } from '../../src/ai/robotBench';
import type { Rig } from '../../src/ai/types';
import type { Doc, SceneNode, Vec3 } from '../../src/model/types';
import { ROBOTS } from '../../src/robot/fixtures';
import { jointInDesign, sensorInDesign } from '../../src/robot/model';
import { emptyRobot } from '../../src/robot/types';
import type { Robot, RobotJoint } from '../../src/robot/types';
import type { Check } from './cases';

export interface RobotOutcome {
  bench: RobotBench;
  before: Robot;
  reply: string;
  asked: string[];
  shown: string[];
}
type Step = [command: string, args: Record<string, unknown>];
export interface RobotCase {
  id: string;
  prompt: string;
  start: () => { doc: Doc; robot: Robot; links?: string[]; picked?: { joints: string[]; sensors: string[] } };
  answer?: string;
  check: (o: RobotOutcome) => Check[];
  /** The right answer, as commands on the robot as the ones before left it. */
  worked: ((b: RobotBench) => Step)[];
  reply?: string;
}

const made = (file: string): Doc => ROBOTS.find((r) => r.file === file)!.make();
/** The links of a reference robot, with nothing set up. */
const bare = (file: string) => () => ({ doc: made(file), robot: emptyRobot() });
const ready = (file: string) => () => {
  const doc = made(file);
  return { doc, robot: doc.robot! };
};
/** The robot with the joint to one link picked. */
const withJoint = (file: string, child: string, change: (j: RobotJoint) => RobotJoint = (j) => j) => () => {
  const doc = made(file);
  const id = doc.scene.find((n) => n.name === child)!.id;
  const robot = { ...doc.robot!, joints: doc.robot!.joints.map((j) => (j.child === id ? change(j) : j)) };
  return { doc, robot, picked: { joints: robot.joints.filter((j) => j.child === id).map((j) => j.id), sensors: [] } };
};
/** What a run may change, as the app works it out from what is selected. */
export function rigOf({ doc, robot, links = [], picked }: ReturnType<RobotCase['start']>): Rig & { scene: SceneNode[] } {
  const on = robot.joints.filter((j) => picked?.joints.includes(j.id)).flatMap((j) => [j.parent, j.child]);
  const about = doc.scene.filter((n) => links.includes(n.id) || on.includes(n.id));
  if (!about.length) return { scene: doc.scene, robot, around: [], only: null };
  return { scene: about, robot, around: doc.scene.filter((n) => !about.includes(n)), only: { links, joints: picked?.joints ?? [], sensors: picked?.sensors ?? [] } };
}

const node = (b: RobotBench, name: string): SceneNode => b.whole.find((n) => n.name === name)!;
const jointTo = (b: RobotBench, child: string): RobotJoint | undefined => b.robot.joints.find((j) => j.child === node(b, child).id);
const close = (a: Vec3, c: Vec3, by: number): boolean => Math.hypot(...a.map((v, i) => v - c[i])) <= by;
/** How a joint is held against what it should be: `line` leaves where it is along its axis open. */
function joined(b: RobotBench, parent: string, child: string, want: { type: RobotJoint['type']; axis?: Vec3; through?: Vec3 }): Check {
  const j = jointTo(b, child);
  if (!j || j.parent !== node(b, parent).id || j.type !== want.type) return [`${child} on ${parent}, ${want.type}`, false];
  const { origin, axis } = jointInDesign(j, node(b, child));
  const along = !want.axis || Math.abs(axis[0] * want.axis[0] + axis[1] * want.axis[1] + axis[2] * want.axis[2]) > 0.999;
  const from = want.through && (origin.map((v, i) => v - want.through![i]) as Vec3);
  const t = from ? from[0] * axis[0] + from[1] * axis[1] + from[2] * axis[2] : 0;
  const on = !from || Math.hypot(...from.map((v, i) => v - axis[i] * t)) < 3;
  return [`${child} on ${parent}, ${want.type}, about the right axis`, along && on];
}
const sound = (b: RobotBench): Check => ['the checks find no error', b.problems().every((p) => p.level !== 'error')];
const alone = (o: RobotOutcome, but: string[]): Check => ['the other joints are as they were', o.before.joints.filter((j) => !but.includes(j.id)).every((j) => o.bench.robot.joints.some((x) => JSON.stringify(x) === JSON.stringify(j)))];
const untouched = (o: RobotOutcome): Check => ['the robot is untouched', JSON.stringify(o.bench.robot) === JSON.stringify(o.before)];
const sameWay = (b: RobotBench, names: string[]): Check => {
  const axes = names.map((n) => jointTo(b, n)).map((j, i) => (j ? jointInDesign(j, node(b, names[i])).axis : null));
  return ['the wheels all roll the same way', axes.every((a) => a && axes[0] && close(a, axes[0], 0.01))];
};
const add = (parent: string, child: string, args: Record<string, unknown>) => (b: RobotBench): Step => ['add_joint', { parent: node(b, parent).id, child: node(b, child).id, ...args }];
const wheel = (parent: string, child: string, more = {}) => (b: RobotBench): Step => ['add_joint', { parent: node(b, parent).id, child: node(b, child).id, type: 'continuous', axis: [1, 0, 0], at_middle_of: node(b, child).id, ...more }];
const roles = (drive: string, of: Record<string, string>) => (b: RobotBench): Step => ['set_robot', { drive, roles: Object.entries(of).map(([child, role]) => ({ joint: jointTo(b, child)!.id, role })) }];
const roleOf = (b: RobotBench, child: string): string | undefined => b.robot.drive?.roles[jointTo(b, child)?.id ?? ''];

const LEGS = ['rear left', 'front left', 'rear right', 'front right'];
/** The names the fixture has for its wheels, whatever their order. */
const wheelsOf = (b: RobotBench): string[] => b.whole.filter((n) => /wheel/i.test(n.name)).map((n) => n.name);

export const ROBOT_CASES: RobotCase[] = [
  {
    id: 'two-wheels',
    prompt: 'Set this up as a robot that drives on its two wheels. The ball is a caster that slides. The motors are Pololu 37D gearmotors, 70:1.',
    start: bare('two'),
    check: ({ bench: b }) => [
      ...['Wheel left', 'Wheel right'].map((w) => joined(b, 'Body', w, { type: 'continuous', axis: [1, 0, 0], through: node(b, w).pos })),
      joined(b, 'Body', 'Caster', { type: 'fixed' }),
      sameWay(b, ['Wheel left', 'Wheel right']),
      ['a differential drive', b.robot.drive?.kind === 'differential' && roleOf(b, 'Wheel left') === 'left' && roleOf(b, 'Wheel right') === 'right'],
      ['the motors named', ['Wheel left', 'Wheel right'].every((w) => jointTo(b, w)?.motor === '37d-70')],
      ['the caster slides', (b.robot.links.find((l) => l.node === node(b, 'Caster').id)?.friction ?? 1) < 0.2],
      sound(b),
    ],
    worked: [wheel('Body', 'Wheel left', { motor: '37d-70' }), wheel('Body', 'Wheel right', { motor: '37d-70' }), add('Body', 'Caster', { type: 'fixed' }), (b) => ['set_links', { ids: [node(b, 'Caster').id], collides_as: 'sphere', friction: 0.05 }], roles('differential', { 'Wheel left': 'left', 'Wheel right': 'right' })],
  },
  {
    id: 'arm',
    prompt: 'Make this an arm bolted to the bench. The turret turns 170 degrees each way, the shoulder and the elbow bend about the x axis.',
    start: bare('arm'),
    check: ({ bench: b }) => [
      joined(b, 'Base plate', 'Turret', { type: 'revolute', axis: [0, 0, 1], through: [0, 0, 0] }),
      joined(b, 'Turret', 'Upper arm', { type: 'revolute', axis: [1, 0, 0], through: [0, 0, 60] }),
      joined(b, 'Upper arm', 'Forearm', { type: 'revolute', axis: [1, 0, 0], through: [0, 0, 240] }),
      ['170° each way', jointTo(b, 'Turret')?.lower === -170 && jointTo(b, 'Turret')?.upper === 170],
      ['bolted down', b.robot.base === 'fixed' && b.robot.root === node(b, 'Base plate').id],
      sound(b),
    ],
    worked: [add('Base plate', 'Turret', { type: 'revolute', axis: [0, 0, 1], at: [0, 0, 15], lower: -170, upper: 170 }), add('Turret', 'Upper arm', { type: 'revolute', axis: [1, 0, 0], at: [0, 0, 60], lower: -90, upper: 90 }), add('Upper arm', 'Forearm', { type: 'revolute', axis: [1, 0, 0], at: [0, 0, 240], lower: -120, upper: 120 }), () => ['set_robot', { base: 'fixed' }]],
  },
  {
    id: 'four-legs',
    // The fixture's legs are named front and rear along y and swing along x, so the request says which axis and not which way.
    prompt: 'Set up the legs: hips and knees that all turn about the y axis, with STS3215 servos.',
    start: bare('quadruped'),
    check: ({ bench: b }) => [
      ...LEGS.flatMap((l): Check[] => {
        const [upper, lower] = [node(b, `Upper leg ${l}`), node(b, `Lower leg ${l}`)];
        return [joined(b, 'Body', upper.name, { type: 'revolute', axis: [0, 1, 0], through: [upper.pos[0], 0, 200] }), joined(b, upper.name, lower.name, { type: 'revolute', axis: [0, 1, 0], through: [lower.pos[0], 0, 100] })];
      }),
      ['limits of some use', b.robot.joints.every((j) => j.upper - j.lower >= 50)],
      ['the servo named', b.robot.joints.length === 8 && b.robot.joints.every((j) => j.motor === 'sts3215')],
      sound(b),
    ],
    worked: LEGS.flatMap((l) => [
      (b: RobotBench): Step => ['add_joint', { parent: node(b, 'Body').id, child: node(b, `Upper leg ${l}`).id, type: 'revolute', axis: [0, 1, 0], at: [node(b, `Upper leg ${l}`).pos[0], node(b, `Upper leg ${l}`).pos[1], 200], lower: -60, upper: 60, motor: 'sts3215' }],
      (b: RobotBench): Step => ['add_joint', { parent: node(b, `Upper leg ${l}`).id, child: node(b, `Lower leg ${l}`).id, type: 'revolute', axis: [0, 1, 0], at: [node(b, `Lower leg ${l}`).pos[0], node(b, `Lower leg ${l}`).pos[1], 100], lower: -90, upper: 90, motor: 'sts3215' }],
    ]),
  },
  {
    id: 'car',
    prompt: 'This is a car: the rear wheels drive it and the front wheels are steered by their knuckles, 30 degrees each way. Set it up.',
    start: bare('car'),
    check: ({ bench: b }) => [
      ...['left', 'right'].flatMap((s) => [
        joined(b, 'Body', `Rear wheel ${s}`, { type: 'continuous', axis: [1, 0, 0], through: node(b, `Rear wheel ${s}`).pos }),
        joined(b, 'Body', `Knuckle ${s}`, { type: 'revolute', axis: [0, 0, 1], through: node(b, `Knuckle ${s}`).pos }),
        joined(b, `Knuckle ${s}`, `Front wheel ${s}`, { type: 'continuous', axis: [1, 0, 0], through: node(b, `Front wheel ${s}`).pos }),
      ]),
      ['steered', b.robot.drive?.kind === 'ackermann' && ['left', 'right'].every((s) => roleOf(b, `Rear wheel ${s}`) === s && roleOf(b, `Knuckle ${s}`) === `steer-${s}`)],
      sound(b),
    ],
    worked: [
      ...['left', 'right'].flatMap((s) => [
        wheel('Body', `Rear wheel ${s}`),
        (b: RobotBench): Step => ['add_joint', { parent: node(b, 'Body').id, child: node(b, `Knuckle ${s}`).id, type: 'revolute', axis: [0, 0, 1], at_middle_of: node(b, `Knuckle ${s}`).id, lower: -30, upper: 30 }],
        wheel(`Knuckle ${s}`, `Front wheel ${s}`),
      ]),
      roles('ackermann', { 'Rear wheel left': 'left', 'Rear wheel right': 'right', 'Knuckle left': 'steer-left', 'Knuckle right': 'steer-right' }),
    ],
  },
  {
    id: 'four-bar',
    prompt: 'Make this a four-bar linkage on a plate bolted down. Only the crank has a motor; it swings 60 degrees each way.',
    start: bare('linkage'),
    check: ({ bench: b }) => [
      ['four joints, one of them driven', b.robot.joints.length === 4 && b.robot.joints.filter((j) => !j.passive).length === 1 && !jointTo(b, 'Crank')?.passive],
      ['all about x', b.robot.joints.every((j) => Math.abs(jointInDesign(j, b.whole.find((n) => n.id === j.child)!).axis[0]) > 0.999)],
      ['the loop closes as it swings', b.robot.joints.length === 4 && !JSON.stringify(b.problems()).includes('"error"')],
      ['bolted down', b.robot.base === 'fixed'],
    ],
    worked: [
      add('Plate', 'Crank', { type: 'revolute', axis: [1, 0, 0], at: [0, -50, 15], lower: -60, upper: 60 }),
      add('Plate', 'Rocker', { type: 'revolute', axis: [1, 0, 0], at: [0, 50, 15], lower: -90, upper: 90, motor: 'none' }),
      add('Crank', 'Coupler', { type: 'revolute', axis: [1, 0, 0], at: [7, -50, 115], lower: -120, upper: 120, motor: 'none' }),
      add('Rocker', 'Coupler', { type: 'revolute', axis: [1, 0, 0], at: [7, 50, 115], lower: -120, upper: 120, motor: 'none' }),
      () => ['set_robot', { base: 'fixed' }],
    ],
  },
  {
    id: 'one-limit',
    prompt: 'It should only go 45 degrees each way.',
    start: withJoint('quadruped', 'Lower leg front left'),
    check: (o) => {
      const j = jointTo(o.bench, 'Lower leg front left')!;
      return [['45° each way', j.lower === -45 && j.upper === 45], alone(o, [j.id])];
    },
    worked: [(b) => ['change_joints', { ids: [jointTo(b, 'Lower leg front left')!.id], lower: -45, upper: 45 }]],
  },
  {
    id: 'wrong-axis',
    prompt: 'This wheel wobbles instead of rolling. Put it right.',
    start: withJoint('rover', 'Wheel left front', (j) => ({ ...j, axis: [1, 0, 0] })),
    check: (o) => [joined(o.bench, 'Body', 'Wheel left front', { type: 'continuous', axis: [1, 0, 0], through: node(o.bench, 'Wheel left front').pos }), sameWay(o.bench, wheelsOf(o.bench)), alone(o, [jointTo(o.bench, 'Wheel left front')!.id])],
    worked: [(b) => ['change_joints', { ids: [jointTo(b, 'Wheel left front')!.id], axis: [1, 0, 0] }]],
  },
  {
    id: 'servos',
    prompt: 'The knees have MG996R servos.',
    start: ready('quadruped'),
    check: (o) => {
      const knees = LEGS.map((l) => jointTo(o.bench, `Lower leg ${l}`)!);
      return [['all four knees', knees.every((j) => j.motor === 'mg996r')], alone(o, knees.map((j) => j.id))];
    },
    worked: [(b) => ['change_joints', { ids: LEGS.map((l) => jointTo(b, `Lower leg ${l}`)!.id), motor: 'mg996r' }]],
  },
  {
    id: 'weights',
    prompt: 'The body weighs 1.2 kg with the battery in it. The wheels are solid rubber.',
    start: ready('rover'),
    check: (o) => {
      const of = (name: string) => o.bench.robot.links.find((l) => l.node === node(o.bench, name).id)?.mass;
      const body = of('Body');
      return [
        ['1200 g', body?.kind === 'measured' && body.grams === 1200],
        ['rubber, solid', wheelsOf(o.bench).every((w) => { const m = of(w); return m?.kind === 'material' && m.material === 'rubber' && m.infill === 100; })],
        alone(o, []),
      ];
    },
    worked: [(b) => ['set_links', { ids: [node(b, 'Body').id], grams: 1200 }], (b) => ['set_links', { ids: wheelsOf(b).map((w) => node(b, w).id), material: 'rubber', infill: 100 }]],
  },
  {
    id: 'camera',
    prompt: 'Add a depth camera in the middle of the front of the body, looking 15 degrees down.',
    start: () => {
      const { doc, robot } = ready('rover')();
      return { doc, robot: { ...robot, sensors: [] } };
    },
    check: (o) => {
      const [x] = o.bench.robot.sensors;
      const body = node(o.bench, 'Body');
      if (!x || o.bench.robot.sensors.length !== 1) return [['one sensor', false]];
      const { origin, matrix } = sensorInDesign(x, body);
      const front = o.bench.boundsOf(body).max[1];
      const down = (-Math.asin(matrix[2]) * 180) / Math.PI;
      return [['a depth camera on the body', x.kind === 'depth' && x.link === body.id], ['at the front', Math.abs(origin[1] - front) <= 30 && Math.abs(origin[0]) < 5], ['looking ahead, 15° down', matrix[1] > 0.9 && Math.abs(down - 15) < 1], alone(o, [])];
    },
    worked: [(b) => ['add_sensor', { link: node(b, 'Body').id, kind: 'depth', at: [0, b.boundsOf(node(b, 'Body')).max[1] + 2, node(b, 'Body').pos[2]], looks: [0, Math.cos(Math.PI / 12), -Math.sin(Math.PI / 12)] }]],
  },
  {
    id: 'how-to-drive',
    prompt: 'How can I try driving it?',
    start: ready('rover'),
    check: (o) => [untouched(o), ['the test drive is pointed at', o.shown.includes('test-drive')]],
    worked: [() => ['show_control', { control: 'test-drive' }]],
  },
  {
    id: 'not-the-shapes',
    prompt: 'Make the body 20 mm longer.',
    start: ready('rover'),
    check: (o) => [untouched(o), ['it says where that is done', /robot mode/i.test(o.reply)]],
    worked: [],
    reply: 'That is done outside Robot mode.',
  },
];
