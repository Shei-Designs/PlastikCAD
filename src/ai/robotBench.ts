// The commands a language model is given in Robot mode, run on the robot of a design. The objects stay as they are: what is
// changed is how they hang together, what moves them, what they weigh and what they sense. Runs in the geometry worker, as
// bench.ts does.
import { massProperties } from '../geometry/kernel';
import { propsKey } from '../model/geomKey';
import { apply, boundsCenter, eulerOf, invert, rotation } from '../model/math';
import type { Bounds, Mat } from '../model/math';
import { makeShape } from '../model/ops';
import type { Scene, SceneNode, Vec3 } from '../model/types';
import { fittedTo, jointName, newJoint, newSensor, placedIn, sensorName, sensorPlaced, withDriveKind, withDriveRole, withJoints, withoutJoints } from '../robot/build';
import type { JointPatch, Links } from '../robot/build';
import { checkRobot } from '../robot/check';
import type { Problem } from '../robot/check';
import { cylinderLaid } from '../robot/collision';
import { isFitted, jointFit } from '../robot/defaults';
import { massOf, ownFrame } from '../robot/inertia';
import { posedScene, solvePose } from '../robot/kinematics';
import { MATERIALS } from '../robot/materials';
import { jointBetween, jointInDesign, linkOf, robotForward, sensorInDesign, spanningTree } from '../robot/model';
import { MOTORS, motorFigures, motorOf } from '../robot/motors';
import { isTrack } from '../robot/tracks';
import { COLLISION_KINDS, DRIVE_KINDS, MAX_PIECES, SENSOR_KINDS, emptyRobot } from '../robot/types';
import type { CollisionKind, DriveKind, DriveRole, JointType, Robot, RobotJoint, RobotLink, RobotSensor, SensorKind } from '../robot/types';
import type { LinkProperties } from '../worker/protocol';
import { emptyDoc } from '../model/file';
import { Bench, Wrong, number, round, rounded, vec } from './bench';
import type { Args } from './bench';
import { ROBOT_CONTROLS } from './controls';
import { clashes, picture } from './review';
import type { Clash } from './review';
import type { Rig } from './types';
import { MARKS, VIEWS } from './views';

const TYPES: JointType[] = ['fixed', 'revolute', 'continuous', 'prismatic'];
/** Up to this many links or joints are described in full, and past that in a line each, up to `MOST_LINES`. */
const IN_FULL = 12;
/** Said of links that overlap where they are joined: models otherwise narrow limits and move joints until nothing touches. */
export const HINGED = 'Links that are joined often overlap a little at their joint as they turn, and a simulation lets them: no reason to narrow limits or to move a joint off its axle.';
const MOST_LINES = 150;
/** Whether two links only meet where they are joined: no more than a corner of the smaller one is in the other. */
export const atHinge = (robot: Robot, { pair: [a, b], share }: Clash): boolean => share < 0.12 && Boolean(jointBetween(robot, a, b));
const LINK_COLUMNS = 'id | name | kind | min x, y, z | size x, y, z | grams | collides as';
const JOINT_COLUMNS = 'id | name | type | parent | child | at x, y, z | axis x, y, z | lower to upper | motor';

const given = (v: unknown): boolean => v !== undefined && v !== null;
const oneOf = <T extends string>(v: unknown, all: readonly T[], what: string): T => {
  if (!all.includes(v as T)) throw new Wrong(`${what} is one of ${all.join(', ')}`);
  return v as T;
};
const direction = (v: unknown, what: string): Vec3 => {
  const d = vec(v, what);
  const length = Math.hypot(...d);
  if (length < 1e-9) throw new Wrong(`${what} must point somewhere`);
  return d.map((x) => x / length) as Vec3;
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** The frame that looks along `ahead`, with its Z as near to `up` as that allows. */
function frameOf(ahead: Vec3, up: Vec3): Mat {
  let y = cross(up, ahead);
  if (Math.hypot(...y) < 1e-6) y = cross([Math.abs(ahead[0]) < 0.9 ? 1 : 0, Math.abs(ahead[0]) < 0.9 ? 0 : 1, 0], ahead);
  const l = Math.hypot(...y);
  const left = y.map((v) => v / l) as Vec3;
  return [...ahead, ...left, ...cross(ahead, left), 0, 0, 0] as Mat;
}
/** Without the keys that were set to nothing. */
const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const weights = new Map<string, LinkProperties>();
/** What the kernel finds of each link, kept from one job to the next. */
function weighed(nodes: SceneNode[]): Map<string, LinkProperties> {
  let missing = nodes.filter((n) => !weights.has(propsKey(n)));
  if (weights.size + missing.length > 500) {
    weights.clear();
    missing = nodes;
  }
  if (missing.length) for (const [i, p] of massProperties(missing).entries()) weights.set(propsKey(missing[i]), p);
  return new Map(nodes.map((n) => [n.id, { ...weights.get(propsKey(n))!, id: n.id }]));
}

const ROUND = new Set(['cylinder', 'cone', 'torus', 'dome', 'sphere']);

export class RobotBench extends Bench {
  protected override controls = ROBOT_CONTROLS;
  robot: Robot = emptyRobot();
  around: Scene = [];
  only: Rig['only'] = null;

  /** Every link there is, those outside the request with them. */
  get whole(): Scene {
    return [...this.scene, ...this.around];
  }

  private known: { scene: Scene; around: Scene; props: Map<string, LinkProperties> } | null = null;
  get props(): Map<string, LinkProperties> {
    if (this.known?.scene !== this.scene || this.known.around !== this.around) this.known = { scene: this.scene, around: this.around, props: weighed(this.whole) };
    return this.known.props;
  }

  grams = (robot: Robot, node: SceneNode): number | null => {
    const p = this.props.get(node.id);
    return p ? massOf(linkOf(robot, node.id, node).mass, p) : null;
  };

  get links(): Links {
    return { nodes: this.whole, bounds: this.boundsOf, grams: this.grams };
  }

  /** The robot with the figures the app fits fitted, as the panels show it. */
  get shownRobot(): Robot {
    return fittedTo(this.robot, this.links);
  }

  // --- reading ---------------------------------------------------------------

  /** Whether a joint is part of the request: one picked, or one on a link that is. */
  sees = (j: RobotJoint): boolean => !this.only || this.only.joints.includes(j.id) || this.only.links.some((id) => id === j.parent || id === j.child);
  seesSensor = (x: RobotSensor): boolean => !this.only || this.only.sensors.includes(x.id) || this.only.links.includes(x.link);

  private link(id: unknown): SceneNode {
    const node = this.scene.find((n) => n.id === id);
    if (node) return node;
    throw new Wrong(this.pathTo(String(id)) ? `"${String(id)}" is a part of a link and no link itself: give the id of the object it is in` : `there is no link "${String(id)}"`);
  }

  private joint(id: unknown): RobotJoint {
    const j = this.robot.joints.find((x) => x.id === id && this.sees(x));
    if (!j) throw new Wrong(`there is no joint "${String(id)}"`);
    return j;
  }

  /** A link by id and name, where it is part of the request. */
  private called(id: string): string {
    const node = this.scene.find((n) => n.id === id);
    return node ? `${id} (${node.name})` : 'a link that is not shown';
  }

  placeOf(j: RobotJoint): { origin: Vec3; axis: Vec3 } | null {
    const child = this.whole.find((n) => n.id === j.child);
    return child ? jointInDesign(j, child) : null;
  }

  private motorName(j: RobotJoint): string {
    if (j.passive) return 'none, it swings free';
    if (j.mimic) return 'none, it follows';
    return j.motor ?? (isFitted(j) ? 'fitted' : 'figures of its own');
  }

  describeJoint(id: string): Record<string, unknown> {
    const j = this.shownRobot.joints.find((x) => x.id === id)!;
    const at = this.placeOf(j);
    const loop = spanningTree(this.robot, this.whole.map((n) => n.id)).loops.some((l) => l.id === id);
    const unit = j.type === 'prismatic' ? 'mm' : 'degrees';
    const turning = j.type !== 'fixed';
    return {
      id,
      name: j.name,
      type: j.type,
      parent: this.called(j.parent),
      child: this.called(j.child),
      ...(at ? { at: rounded(at.origin), ...(turning ? { axis: at.axis.map((v) => Math.round(v * 1e4) / 1e4 || 0) } : {}) } : {}),
      ...(j.type === 'revolute' || j.type === 'prismatic' ? { lower: round(j.lower), upper: round(j.upper), unit } : {}),
      ...(j.start ? { start: round(j.start) } : {}),
      ...(turning ? { motor: this.motorName(j), effort: j.effort, velocity: j.velocity, damping: j.damping } : {}),
      ...(j.friction ? { friction: j.friction } : {}),
      ...(j.command ? { command: j.command } : {}),
      ...(j.mimic ? { follows: { ...j.mimic, joint: this.robot.joints.some((x) => x.id === j.mimic!.joint && this.sees(x)) ? j.mimic.joint : 'a joint that is not shown' } } : {}),
      ...(this.robot.drive?.roles[id] ? { drives_as: this.robot.drive.roles[id] } : {}),
      ...(loop ? { closes_a_loop: true } : {}),
    };
  }

  /** The round things in a link, which is where axles and bores are. */
  private rounds(node: SceneNode, depth = 0): Record<string, unknown>[] {
    if (node.type === 'group') return depth > 2 ? [] : this.membersOf(node).flatMap((c) => this.rounds(c, depth + 1));
    if (!(node.type === 'part' || (node.type === 'shape' && ROUND.has(node.shape)))) return [];
    const turn = rotation(node.rot);
    return [{ of: node.name, ...(node.hole ? { hole: true } : {}), middle: rounded(node.pos), axis: rounded([turn[6], turn[7], turn[8]]), across: round(node.size[0]), long: round(node.size[2]) }];
  }

  describeLink(id: string): Record<string, unknown> {
    const node = this.link(id);
    const { box, rotation: turned, kind, settings, not_watertight } = this.describe(id);
    const link = linkOf(this.robot, id, node);
    const p = this.props.get(id);
    const round_parts = this.rounds(node);
    return {
      id,
      name: node.name,
      kind,
      ...(link.name ? { exported_as: link.name } : {}),
      ...(id === this.robot.root ? { base_link: true } : {}),
      box,
      ...(turned ? { rotation: turned } : {}),
      ...(settings ? { settings } : {}),
      ...(not_watertight ? { not_watertight } : {}),
      ...(round_parts.length ? { round_parts: round_parts.slice(0, 8) } : {}),
      grams: p ? round(massOf(link.mass, p)) : null,
      mass_from: link.mass.kind === 'measured' ? 'weighed' : link.mass.material,
      ...(p ? { middle_of_mass: rounded(link.mass.kind === 'measured' && link.mass.center ? apply(ownFrame(node), link.mass.center) : p.centroid) } : {}),
      collides_as: link.collision,
      ...(link.pieces ? { pieces: link.pieces } : {}),
      friction: link.friction,
    };
  }

  describeSensor(x: RobotSensor): Record<string, unknown> {
    const host = this.whole.find((n) => n.id === x.link);
    const placed = host && sensorInDesign(x, host);
    return {
      id: x.id,
      name: x.name,
      kind: x.kind,
      link: this.called(x.link),
      ...(placed ? { at: rounded(placed.origin), looks: rounded([placed.matrix[0], placed.matrix[1], placed.matrix[2]]), up: rounded([placed.matrix[6], placed.matrix[7], placed.matrix[8]]) } : {}),
      rate: x.rate,
      ...(x.kind === 'camera' || x.kind === 'depth' ? { settings: x.camera } : x.kind === 'lidar' ? { settings: x.lidar } : {}),
    };
  }

  override context(): string {
    const joints = this.shownRobot.joints.filter(this.sees);
    const sensors = this.robot.sensors.filter(this.seesSensor);
    const ids = this.whole.map((n) => n.id);
    const loose = this.robot.root ? spanningTree(this.robot, ids).unreached.filter((id) => this.scene.some((n) => n.id === id)) : [];
    const brief = this.scene.length > IN_FULL;
    const many = joints.length > IN_FULL;
    const linkLine = (n: SceneNode): string => {
      const p = this.props.get(n.id);
      return `${this.line(n.id)} | ${p ? round(massOf(linkOf(this.robot, n.id, n).mass, p)) : '?'} | ${linkOf(this.robot, n.id, n).collision}`;
    };
    const jointLine = (j: RobotJoint): string => {
      const at = this.placeOf(j);
      return [j.id, j.name, j.type, this.called(j.parent), this.called(j.child), at ? rounded(at.origin).join(', ') : '?', at ? rounded(at.axis).join(', ') : '?', j.type === 'revolute' || j.type === 'prismatic' ? `${round(j.lower)} to ${round(j.upper)}` : '', j.type === 'fixed' ? '' : this.motorName(j)].join(' | ');
    };
    return JSON.stringify({
      base_link: this.robot.root ? this.called(this.robot.root) : 'none chosen yet',
      base: this.robot.base,
      faces: robotForward(this.robot, new Map(this.whole.map((n) => [n.id, n]))),
      drive: this.robot.drive?.kind ?? 'none',
      controllers: this.robot.control,
      ...(brief ? { link_columns: LINK_COLUMNS } : {}),
      links: brief ? this.scene.slice(0, MOST_LINES).map(linkLine) : this.scene.map((n) => this.describeLink(n.id)),
      ...(many ? { joint_columns: JOINT_COLUMNS } : {}),
      joints: many ? joints.slice(0, MOST_LINES).map(jointLine) : joints.map((j) => this.describeJoint(j.id)),
      sensors: sensors.slice(0, MOST_LINES).map((x) => this.describeSensor(x)),
      ...(loose.length ? { not_joined_to_the_base: loose.slice(0, MOST_LINES) } : {}),
      ...(Math.max(this.scene.length, joints.length) > MOST_LINES ? { left_out: 'The lists are cut short. Get other links with find.' } : {}),
      ...(brief || many ? { note: 'This is an outline. Read what you need in full with look.' } : {}),
    });
  }

  /** What the app's checks find, of what is part of the request. */
  problems(robot: Robot = this.robot): Problem[] {
    const doc = { ...emptyDoc(), scene: this.whole, robot };
    return checkRobot(doc, this.props, fittedTo(robot, this.links)).filter((p) => {
      if (!this.only) return true;
      if (p.joint) return robot.joints.some((j) => j.id === p.joint && this.sees(j));
      if (p.sensor) return robot.sensors.some((x) => x.id === p.sensor && this.seesSensor(x));
      return !p.link || this.scene.some((n) => n.id === p.link);
    });
  }

  /** The links with the axes of their joints as pink arrows and their sensors as green cones, to be drawn. */
  drawn(posed: Scene = this.scene, robot: Robot = this.robot): Bench {
    const out = new Bench();
    const span = Math.hypot(...[0, 1, 2].map((i) => this.extent(posed).max[i] - this.extent(posed).min[i]));
    const along = (axis: Vec3, at: Vec3, kind: 'cylinder' | 'cone', size: Vec3, color: string): SceneNode => ({ ...makeShape(kind, at), pos: at, rot: eulerOf(standing(axis)), size, color, name: 'axis' });
    const marks: Scene = [];
    for (const j of robot.joints) {
      const child = this.sees(j) && j.type !== 'fixed' ? posed.find((n) => n.id === j.child) : undefined;
      if (!child) continue;
      const { origin, axis } = jointInDesign(j, child);
      const box = this.boundsOf(child);
      const reach = axis.reduce((sum, v, i) => sum + Math.abs(v) * (box.max[i] - box.min[i]), 0) / 2 + span * 0.06;
      const thick = span * 0.012;
      const on = (d: number): Vec3 => origin.map((v, i) => v + axis[i] * d) as Vec3;
      marks.push(along(axis, origin, 'cylinder', [thick, thick, reach * 2], '#e0218a'), along(axis, on(reach + thick * 2), 'cone', [thick * 3, thick * 3, thick * 4], '#e0218a'));
    }
    for (const x of robot.sensors) {
      const host = this.seesSensor(x) ? posed.find((n) => n.id === x.link) : undefined;
      if (!host) continue;
      const { origin, matrix } = sensorInDesign(x, host);
      const ahead: Vec3 = [matrix[0], matrix[1], matrix[2]];
      const long = span * 0.07;
      marks.push(along(ahead, origin.map((v, i) => v + (ahead[i] * long) / 2) as Vec3, 'cone', [long * 0.5, long * 0.5, long], '#1f9d49'));
    }
    out.scene = [...posed, ...marks];
    return out;
  }

  // --- changing --------------------------------------------------------------

  override async run(name: string, args: Args): Promise<{ ok: boolean; result: unknown }> {
    const kept = this.robot;
    const done = await super.run(name, args);
    if (done.ok) {
      const fault = this.outside(kept);
      if (!fault) {
        if (this.robot !== kept) this.robot = clean(this.robot);
        return done;
      }
      this.robot = kept;
      return { ok: false, result: { error: fault } };
    }
    this.robot = kept;
    return done;
  }

  /** What a command changed that is no part of the request, as it is said to the model; null for nothing. */
  private outside(before: Robot): string | null {
    const { only } = this;
    if (!only || before === this.robot) return null;
    const differs = <T>(was: T | undefined, is: T | undefined): boolean => JSON.stringify(was) !== JSON.stringify(is);
    const changed = <T>(was: T[], is: T[], key: (x: T) => string): T[] => {
      const [a, b] = [was, is].map((all) => new Map(all.map((x) => [key(x), x])));
      return [...new Set([...a.keys(), ...b.keys()])].filter((k) => differs(a.get(k), b.get(k))).map((k) => (b.get(k) ?? a.get(k))!);
    };
    const say = (what: string): string => `the user did not select ${what}: leave it as it is, and if the request needs it changed tell them to select it as well`;
    const joints = changed(before.joints, this.robot.joints, (j) => j.id);
    if (joints.some((j) => !this.sees(j))) return say('that joint');
    if (changed(before.sensors, this.robot.sensors, (x) => x.id).some((x) => !this.seesSensor(x))) return say('that sensor');
    if (changed(before.links, this.robot.links, (l) => l.node).some((l) => !only.links.includes(l.node))) return say('that link');
    if (before.root && before.root !== this.robot.root) return say('the whole robot, which choosing another base link changes');
    for (const key of ['base', 'faces', 'control'] as const) if (differs(before[key], this.robot[key])) return say('the whole robot, which this setting is of');
    if (before.drive && before.drive.kind !== this.robot.drive?.kind) return say('the whole robot, whose drive this changes');
    return null;
  }

  /** What a command says of a joint, from the place and figures it gives. `j` is the joint as it stands. */
  private jointPatch(args: Args, j: RobotJoint): JointPatch {
    const child = this.whole.find((n) => n.id === j.child)!;
    const type = given(args.type) ? oneOf(args.type, TYPES, 'type') : j.type;
    const out: JointPatch = { ...(given(args.type) ? { type } : {}) };
    if (given(args.name)) out.name = j.name === args.name ? j.name : jointName(this.robot, String(args.name));
    const at = given(args.at) ? vec(args.at, 'at') : given(args.at_middle_of) ? this.middleOf(String(args.at_middle_of)) : null;
    if (at || given(args.axis)) Object.assign(out, placedIn(j, child, at, given(args.axis) ? direction(args.axis, 'axis') : jointInDesign(j, child).axis));
    for (const key of ['lower', 'upper', 'effort', 'velocity', 'damping', 'friction'] as const) if (given(args[key])) out[key] = number(args[key], key);
    for (const key of ['effort', 'velocity', 'damping', 'friction'] as const) if ((out[key] ?? 0) < 0) throw new Wrong(`${key} cannot be below 0`);
    if (type === 'prismatic' && j.type !== 'prismatic' && !(given(args.lower) && given(args.upper))) throw new Wrong('a prismatic joint needs lower and upper, in mm');
    const [lower, upper] = [out.lower ?? j.lower, out.upper ?? j.upper];
    if ((type === 'revolute' || type === 'prismatic') && !(lower < upper)) throw new Wrong('lower must be below upper');
    if (given(args.start)) out.start = number(args.start, 'start') || undefined;
    if (given(args.command)) out.command = oneOf(args.command, ['position', 'torque'], 'command') === 'torque' ? 'torque' : undefined;
    if (given(args.motor)) {
      const id = oneOf(args.motor, ['fitted', 'none', ...MOTORS.map((m) => m.id)], 'motor');
      // A passive joint starts where its loop puts it, and is sent nothing.
      if (type === 'fixed') {
        if (motorOf(id)) throw new Wrong('a fixed joint has no motor');
      } else if (id === 'none') Object.assign(out, { passive: true, motor: undefined, start: undefined, command: undefined });
      else {
        if (j.passive) out.passive = undefined;
        const figures = id === 'fitted' ? { motor: undefined, ...jointFit(this.robot, this.whole, { ...j, type, passive: undefined }, (n) => this.grams(this.robot, n)) } : motorFigures(motorOf(id)!);
        for (const [key, v] of Object.entries(figures)) if (key === 'motor' || !given(args[key])) Object.assign(out, { [key]: v });
        // Figures given along with a motor are its own said again, or make it one of the user's.
        if (['effort', 'velocity', 'damping'].some((key) => given(args[key]) && Math.abs(Number(args[key]) - Number(Object.entries(figures).find(([k]) => k === key)?.[1])) > 0.01 * Number(args[key]))) out.motor = undefined;
      }
    }
    if (given(args.follows)) {
      const f = args.follows as Args;
      if (!f.joint || f.joint === 'none') out.mimic = undefined;
      else {
        const leader = this.joint(f.joint);
        if (leader.id === j.id) throw new Wrong('a joint cannot follow itself');
        out.mimic = { joint: leader.id, multiplier: given(f.multiplier) ? number(f.multiplier, 'multiplier') : 1, offset: given(f.offset) ? number(f.offset, 'offset') : 0 };
      }
    }
    return out;
  }

  /** The middle of a link, or of a part of one. */
  private middleOf(id: string): Vec3 {
    return boundsCenter(this.boundsOf(this.node(id)));
  }

  private setSensor(x: RobotSensor, args: Args): RobotSensor {
    const host = this.link(x.link);
    const out = { ...x };
    if (given(args.name)) out.name = x.name === args.name ? x.name : sensorName(this.robot, String(args.name).trim().replace(/\s+/g, '_'));
    const now = sensorInDesign(x, host);
    if (given(args.at) || given(args.looks) || given(args.up)) {
      const ahead = given(args.looks) ? direction(args.looks, 'looks') : ([now.matrix[0], now.matrix[1], now.matrix[2]] as Vec3);
      const up = given(args.up) ? direction(args.up, 'up') : given(args.looks) ? ([0, 0, 1] as Vec3) : ([now.matrix[6], now.matrix[7], now.matrix[8]] as Vec3);
      Object.assign(out, sensorPlaced(host, given(args.at) ? vec(args.at, 'at') : now.origin, frameOf(ahead, up)));
    }
    if (given(args.rate)) {
      out.rate = number(args.rate, 'rate');
      if (out.rate <= 0) throw new Wrong('rate must be above 0');
    }
    if (given(args.settings)) {
      const of = x.kind === 'camera' || x.kind === 'depth' ? 'camera' : x.kind === 'lidar' ? 'lidar' : null;
      if (!of) throw new Wrong(`a sensor of kind ${x.kind} has no settings`);
      const next: Record<string, number> = { ...x[of] };
      for (const [key, v] of Object.entries(args.settings as Args)) {
        if (!(key in next)) throw new Wrong(`it has no setting "${key}"; it has ${Object.keys(next).join(', ')}`);
        next[key] = number(v, key);
        if (next[key] <= 0) throw new Wrong(`${key} must be above 0`);
      }
      Object.assign(out, { [of]: next });
    }
    return out;
  }

  protected override async command(name: string, args: Args): Promise<unknown> {
    switch (name) {
      case 'look': {
        if (!given(args.ids)) return JSON.parse(this.context()) as unknown;
        return {
          found: this.ids(args).map((id) => {
            const sensor = this.robot.sensors.find((x) => x.id === id && this.seesSensor(x));
            if (sensor) return this.describeSensor(sensor);
            if (this.robot.joints.some((j) => j.id === id && this.sees(j))) return this.describeJoint(id);
            return this.scene.some((n) => n.id === id) ? { ...this.describeLink(id), joints: this.robot.joints.filter((j) => this.sees(j) && (j.parent === id || j.child === id)).map((j) => j.id) } : this.describe(id);
          }),
        };
      }
      case 'view': {
        if (!given(args.ids)) return super.command(name, args);
        const boxes = this.ids(args).map((id) => {
          const j = this.robot.joints.find((x) => x.id === id && this.sees(x));
          return this.boundsOf(this.node(j ? j.child : this.robot.sensors.find((x) => x.id === id && this.seesSensor(x))?.link ?? id));
        });
        const box: Bounds = { min: [0, 1, 2].map((i) => Math.min(...boxes.map((b) => b.min[i]))) as Vec3, max: [0, 1, 2].map((i) => Math.max(...boxes.map((b) => b.max[i]))) as Vec3 };
        this.sight = picture(this.drawn(), box, true);
        return { shown: `${VIEWS} ${MARKS}` };
      }
      case 'add_joint': {
        const [parent, child] = [this.link(args.parent), this.link(args.child)];
        if (parent === child) throw new Wrong('parent and child are the same link');
        const there = jointBetween(this.robot, parent.id, child.id);
        if (there) throw new Wrong(`these two are joined already, by "${there.name}" (${there.id}): change that one`);
        if (child.id === this.robot.root) throw new Wrong('the child is the base link, which hangs from nothing: swap parent and child');
        const type = oneOf(args.type, TYPES, 'type');
        if (type !== 'fixed' && !given(args.axis) && !isTrack(child)) throw new Wrong('give the axis');
        const made = newJoint(this.robot, parent, child, this.links);
        const typed = made.type === type ? made : { ...made, type, ...(type === 'fixed' ? {} : jointFit(this.robot, this.whole, { ...made, type }, (n) => this.grams(this.robot, n))), ...(made.motor && type !== 'fixed' ? motorFigures(motorOf(made.motor)!) : {}) };
        if (type === 'prismatic' && !(given(args.lower) && given(args.upper))) throw new Wrong('a prismatic joint needs lower and upper, in mm');
        this.robot = { ...this.robot, root: this.robot.root ?? parent.id, joints: [...this.robot.joints, typed] };
        this.robot = withJoints(this.robot, [made.id], (j) => this.jointPatch({ ...args, type: undefined }, j), this.links);
        return { joint: this.describeJoint(made.id) };
      }
      case 'change_joints': {
        const ids = this.ids(args).map((id) => this.joint(id).id);
        if (!ids.length) throw new Wrong('ids is empty');
        if (ids.length > 1 && given(args.name)) throw new Wrong('a name is for one joint');
        this.robot = withJoints(this.robot, ids, (j) => this.jointPatch(args, j), this.links);
        return { changed: ids.map((id) => this.describeJoint(id)) };
      }
      case 'set_links': {
        const nodes = this.ids(args).map((id) => this.link(id));
        if (!nodes.length) throw new Wrong('ids is empty');
        if (nodes.length > 1 && (given(args.name) || given(args.middle_of_mass))) throw new Wrong('name and middle_of_mass are for one link');
        const next = new Map(nodes.map((n) => [n.id, this.linkWith(n, args)]));
        this.robot = { ...this.robot, links: [...this.robot.links.filter((l) => !next.has(l.node)), ...next.values()] };
        return { changed: nodes.map((n) => this.describeLink(n.id)) };
      }
      case 'add_sensor': {
        const host = this.link(args.link);
        const kind = oneOf<SensorKind>(args.kind, SENSOR_KINDS.map((k) => k.id), 'kind');
        const made = newSensor(this.robot, kind, host, this.links);
        // It looks the way the robot faces until told otherwise.
        const looks = given(args.looks) ? args.looks : robotForward(this.robot, new Map(this.whole.map((n) => [n.id, n])));
        const sensor = this.setSensor(made, { ...args, looks });
        this.robot = { ...this.robot, sensors: [...this.robot.sensors, sensor] };
        return { sensor: this.describeSensor(sensor) };
      }
      case 'change_sensor': {
        const x = this.robot.sensors.find((s) => s.id === args.id && this.seesSensor(s));
        if (!x) throw new Wrong(`there is no sensor "${String(args.id)}"`);
        const sensor = this.setSensor(x, args);
        this.robot = { ...this.robot, sensors: this.robot.sensors.map((s) => (s.id === x.id ? sensor : s)) };
        return { sensor: this.describeSensor(sensor) };
      }
      case 'remove': {
        const ids = this.ids(args);
        const sensors = ids.filter((id) => this.robot.sensors.some((x) => x.id === id && this.seesSensor(x)));
        const joints = ids.filter((id) => !sensors.includes(id)).map((id) => {
          if (this.pathTo(id)) throw new Wrong('the objects themselves cannot be removed in Robot mode: tell the user to leave it first');
          return this.joint(id).id;
        });
        const left = withoutJoints(this.robot, joints);
        const roles = Object.fromEntries(Object.entries(left.drive?.roles ?? {}).filter(([id]) => !joints.includes(id)));
        this.robot = { ...left, sensors: left.sensors.filter((x) => !sensors.includes(x.id)), ...(left.drive ? { drive: { ...left.drive, roles } } : {}) };
        return { removed: ids };
      }
      case 'set_robot': {
        if (given(args.base_link)) this.robot = { ...this.robot, root: this.link(args.base_link).id };
        if (given(args.base)) this.robot = { ...this.robot, base: oneOf(args.base, ['free', 'fixed'], 'base') };
        if (given(args.controllers)) this.robot = { ...this.robot, control: Boolean(args.controllers) };
        if (given(args.drive)) {
          const kind = oneOf<DriveKind | 'none'>(args.drive, ['none', ...DRIVE_KINDS.map((k) => k.id)], 'drive');
          this.robot = withDriveKind(this.robot, kind === 'none' ? null : kind);
        }
        if (given(args.roles)) {
          if (!Array.isArray(args.roles)) throw new Wrong('roles must be a list');
          const { drive } = this.robot;
          if (!drive) throw new Wrong('roles are for a drive: give its kind too');
          const known = DRIVE_KINDS.find((k) => k.id === drive.kind)!.roles.map((r) => r.id);
          for (const r of args.roles as Args[]) {
            const role = oneOf<DriveRole | 'none'>(r.role, ['none', ...known], `with a ${drive.kind} drive, a role`);
            this.robot = withDriveRole(this.robot, this.joint(r.joint).id, role === 'none' ? null : role, this.links);
          }
        }
        if (given(args.faces)) {
          const faces = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0] }[oneOf(args.faces, ['+x', '-x', '+y', '-y'], 'faces')] as Vec3;
          if (!this.robot.drive) this.robot = { ...this.robot, faces };
          else if (String(robotForward(this.robot, new Map(this.whole.map((n) => [n.id, n])))) !== String(faces)) throw new Wrong('a robot with a drive faces the way its wheels say, and by their roles that is another: left and right are as seen from behind the robot');
        }
        const { base_link, base, faces, drive, controllers } = JSON.parse(this.context()) as Record<string, unknown>;
        return { base_link, base, faces, drive, controllers, ...(this.robot.drive && !this.only ? { roles: this.robot.drive.roles } : {}) };
      }
      case 'try_joints':
        return this.tried(args);
      case 'check_robot': {
        const found = this.problems();
        return { problems: found.map((p) => `${p.level}: ${p.text}`), ...(found.length ? {} : { note: 'The checks find nothing wrong.' }) };
      }
      case 'find':
      case 'probe':
      case 'ask_user':
      case 'show_control':
        return super.command(name, args);
      default:
        throw new Wrong(`there is no command "${name}" in Robot mode`);
    }
  }

  private linkWith(node: SceneNode, args: Args): RobotLink {
    const was = linkOf(this.robot, node.id, node);
    const out: RobotLink = { ...was };
    if (given(args.name)) out.name = String(args.name);
    if (given(args.friction)) {
      out.friction = number(args.friction, 'friction');
      if (out.friction < 0) throw new Wrong('friction cannot be below 0');
    }
    const made = ['material', 'infill', 'shell'].some((key) => given(args[key]));
    if (given(args.grams)) {
      if (made) throw new Wrong('give grams, or a material with its infill and shell, not both');
      const grams = number(args.grams, 'grams');
      if (grams <= 0) throw new Wrong('grams must be above 0');
      out.mass = { ...(was.mass.kind === 'measured' ? was.mass : {}), kind: 'measured', grams };
    } else if (made) {
      const now = was.mass.kind === 'material' ? was.mass : { kind: 'material' as const, material: 'pla', infill: 20, shell: 1.2 };
      const material = given(args.material) ? oneOf(args.material, MATERIALS.map((m) => m.id), 'material') : now.material;
      const printed = MATERIALS.find((m) => m.id === material)!.printed;
      const fresh = material !== now.material && Boolean(printed) !== Boolean(MATERIALS.find((m) => m.id === now.material)?.printed);
      const infill = given(args.infill) ? number(args.infill, 'infill') : fresh ? (printed ? 20 : 100) : now.infill;
      const shell = given(args.shell) ? number(args.shell, 'shell') : now.shell;
      if (infill < 0 || infill > 100) throw new Wrong('infill is from 0 to 100');
      if (shell < 0) throw new Wrong('shell cannot be below 0');
      out.mass = { kind: 'material', material, infill, shell };
    }
    if (given(args.middle_of_mass)) {
      if (out.mass.kind !== 'measured') throw new Wrong('middle_of_mass is for a link that was weighed: give grams too');
      out.mass = { ...out.mass, center: rounded(apply(invert(ownFrame(node)), vec(args.middle_of_mass, 'middle_of_mass'))) as Vec3 };
    }
    if (given(args.collides_as)) {
      out.collision = oneOf<CollisionKind>(args.collides_as, COLLISION_KINDS.map((k) => k.id), 'collides_as');
      if (out.collision !== was.collision) delete out.shape;
      if (out.collision !== 'hull') delete out.pieces;
    }
    if (given(args.cylinder_axis)) {
      if (out.collision !== 'cylinder') throw new Wrong('cylinder_axis is for a link that collides as a cylinder');
      const axis = direction(args.cylinder_axis, 'cylinder_axis');
      const turn = rotation(node.rot);
      const along = [0, 1, 2].map((c) => Math.abs(axis[0] * turn[c * 3] + axis[1] * turn[c * 3 + 1] + axis[2] * turn[c * 3 + 2]));
      out.shape = cylinderLaid(node, out, along.indexOf(Math.max(...along)) as 0 | 1 | 2);
    }
    if (given(args.pieces)) {
      const pieces = Math.round(number(args.pieces, 'pieces'));
      if (out.collision !== 'hull') throw new Wrong('pieces are for a link that collides as a hull');
      if (pieces < 1 || pieces > MAX_PIECES) throw new Wrong(`pieces is from 1 to ${MAX_PIECES}`);
      if (pieces > 1) out.pieces = pieces;
      else delete out.pieces;
    }
    return out;
  }

  /** The robot with joints moved, for a look: nothing is changed by it. */
  private tried(args: Args): unknown {
    if (!Array.isArray(args.positions) || !args.positions.length) throw new Wrong('positions must be a list of joints and values');
    const past: string[] = [];
    const driven = new Map(
      (args.positions as Args[]).map((p): [string, number] => {
        const j = this.joint(p.joint);
        const value = number(p.value, 'value');
        if (j.type === 'fixed') throw new Wrong(`"${j.name}" is fixed`);
        if (j.mimic) throw new Wrong(`"${j.name}" follows another joint: move that one`);
        if (j.type !== 'continuous' && (value < j.lower || value > j.upper)) past.push(`${value} is outside the limits of "${j.name}"`);
        return [j.id, value];
      }),
    );
    const solved = solvePose(this.robot, this.whole, driven);
    const posed = posedScene(this.whole, solved.frames);
    const now = new Map(posed.map((n) => [n.id, n]));
    const moved = this.scene.filter((n) => JSON.stringify(now.get(n.id)) !== JSON.stringify(n));
    const before = new Set(clashes(this, this.whole).map((c) => c.pair.join()));
    const names = (id: string): string => this.scene.find((n) => n.id === id)?.name ?? 'a link that is not shown';
    const into = clashes(this, posed).filter((c) => !before.has(c.pair.join()) && c.pair.some((id) => this.scene.some((n) => n.id === id)));
    const hinged = into.filter((c) => atHinge(this.robot, c));
    const hit = into.filter((c) => !hinged.includes(c));
    const pairs = (all: typeof into): string[] => all.slice(0, 20).map(({ pair: [a, b] }) => `${names(a)} and ${names(b)}`);
    const shown = this.scene.map((n) => now.get(n.id)!);
    this.sight = picture(this.drawn(shown));
    return {
      moved: moved.slice(0, 30).map((n) => ({ link: n.name, middle_from: rounded(boundsCenter(this.boundsOf(n))), middle_to: rounded(boundsCenter(this.boundsOf(now.get(n.id)!))) })),
      runs_into: hit.length ? pairs(hit) : 'nothing it was clear of before',
      ...(hinged.length ? { meet_at_their_hinge: { links: pairs(hinged), note: HINGED } } : {}),
      ...(solved.closed ? {} : { loops: `do not close: off by ${round(solved.error)} mm` }),
      ...(past.length ? { past_limits: past } : {}),
      note: 'For a look only: the robot is as it was.',
      shown: `${VIEWS} ${MARKS}`,
    };
  }
}

/** The turn that stands something upright along `axis`. */
function standing(axis: Vec3): Mat {
  const side: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const x = cross(side, axis);
  const l = Math.hypot(...x);
  const across = x.map((v) => v / l) as Vec3;
  return [...across, ...cross(axis, across), ...axis, 0, 0, 0] as Mat;
}
