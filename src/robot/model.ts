// Reading a robot against its design: which objects are links, what each
// link's settings are, and how the joints hang the links from the base.
import { apply, eulerOf, frameMatrix, invert, multiply, rotation, tidyVec } from '../model/math';
import type { Bounds, Mat } from '../model/math';
import { everyId } from '../model/ops';
import type { Doc, Scene, SceneNode, Vec3 } from '../model/types';
import { defaultLink, emptyRobot } from './types';
import type { DriveKind, DriveRole, Robot, RobotJoint, RobotLink, RobotSensor } from './types';
import { isWheel, WHEEL_FRICTION } from './wheels';

/** The objects that are links: every top-level solid that is shown. Holes cut nothing at the top level, and pictures are flat. */
export const linkNodes = (scene: Scene): SceneNode[] => scene.filter((n) => !n.hidden && !n.hole && n.type !== 'picture');

/** All the design keeps of its robot, what waits inside groups with it (see `pruned`): what a change to the robot is made to. */
export const wholeRobot = (doc: Doc): Robot => doc.robot ?? emptyRobot();

/** The robots last read, each with the scene it was read against, so that the same design gives the same object. */
const read = new WeakMap<Robot, { scene: Scene; robot: Robot }>();

/** The design's robot as it stands: what names an object that is inside a group is left out, as only an object at the top level is a link. */
export function robotOf(doc: Doc): Robot {
  if (!doc.robot) return emptyRobot();
  const last = read.get(doc.robot);
  if (last?.scene === doc.scene) return last.robot;
  const inside = everyId(doc.scene.flatMap((n) => (n.type === 'group' ? n.children : [])));
  // One that names an object that is nowhere is left in: the checks tell of it.
  const robot = inside.size ? within(doc.robot, (id) => !inside.has(id)) : doc.robot;
  read.set(doc.robot, { scene: doc.scene, robot });
  return robot;
}

/** How many convex pieces each link's parts may be split into, by node, for the links that ask for more than one. */
export const piecesOf = (robot: Robot): Record<string, number> => Object.fromEntries(robot.links.flatMap((l) => (l.collision === 'hull' && l.pieces && l.pieces > 1 ? [[l.node, l.pieces]] : [])));

/**
 * A link's settings, the defaults for an object nobody has touched. Given the object, a wheel from the Wheels parts
 * grips like the rubber it stands for until a friction is typed for it.
 */
export const linkOf = (robot: Robot, node: string, object?: SceneNode): RobotLink => robot.links.find((l) => l.node === node) ?? { ...defaultLink(node), ...(object && isWheel(object) ? { friction: WHEEL_FRICTION } : {}) };

/**
 * The robot with every link and joint that names an object the scene no longer has left off. An object inside a
 * group is still there: its joints wait for the group to be taken apart. So is a group that is open for editing
 * (`apart`): it comes back under its id. The same object when nothing changes.
 */
export function pruned(robot: Robot, scene: Scene, apart: string[] = []): Robot {
  const ids = everyId(scene);
  return within(robot, (id) => ids.has(id) || apart.includes(id));
}

/** The robot with only what names objects that are `there`. The same object when that is all of it. */
function within(robot: Robot, there: (id: string) => boolean): Robot {
  const links = robot.links.filter((l) => there(l.node));
  const joints = robot.joints.filter((j) => there(j.parent) && there(j.child));
  const jointIds = new Set(joints.map((j) => j.id));
  const followers = joints.map((j) => (j.mimic && !jointIds.has(j.mimic.joint) ? { ...j, mimic: undefined } : j));
  const root = robot.root && there(robot.root) ? robot.root : null;
  const sensors = robot.sensors.filter((x) => there(x.link));
  const drive = robot.drive && { kind: robot.drive.kind, roles: Object.fromEntries(Object.entries(robot.drive.roles).filter(([id]) => jointIds.has(id))) };
  const sameDrive = !robot.drive || Object.keys(drive!.roles).length === Object.keys(robot.drive.roles).length;
  if (links.length === robot.links.length && joints.length === robot.joints.length && followers.every((j, i) => j === joints[i]) && root === robot.root && sensors.length === robot.sensors.length && sameDrive) return robot;
  return { ...robot, root, links, joints: followers.map((j) => (j.mimic === undefined ? stripMimic(j) : j)), sensors, ...(drive ? { drive } : {}) };
}

/** A sensor's place in the design: its origin and the frame it is turned to (its X looks along the first column), from the link's frame. */
export function sensorInDesign(sensor: RobotSensor, link: SceneNode): { origin: Vec3; matrix: Mat } {
  const frame = frameMatrix(link);
  const turned = multiply(rotation(link.rot), rotation(sensor.rot));
  return { origin: apply(frame, sensor.origin), matrix: [...turned.slice(0, 9), ...apply(frame, sensor.origin)] as Mat };
}

/** The other way: a place in the design and a turn (as Euler degrees in the design), as the link's frame has them. */
export function sensorInLink(origin: Vec3, rot: Vec3, link: SceneNode): { origin: Vec3; rot: Vec3 } {
  const back = invert(frameMatrix(link));
  const local = multiply(invert(rotation(link.rot)), rotation(rot));
  return { origin: apply(back, origin), rot: eulerOf(local) };
}

/**
 * Where two links meet: the center of the overlap of their boxes, or, along
 * an axis where they stand apart, the middle of the gap. A wheel on an axle
 * gives the hub; two parts set end to end give the center of the faces they touch at.
 */
export function meetingPoint(a: Bounds, b: Bounds): Vec3 {
  return [0, 1, 2].map((i) => (Math.max(a.min[i], b.min[i]) + Math.min(a.max[i], b.max[i])) / 2) as Vec3;
}

const stripMimic = ({ mimic: _mimic, ...rest }: RobotJoint): RobotJoint => rest;

/** A joint's place in the design: its origin and axis taken out of the child's frame into the design's (mm). */
export function jointInDesign(joint: RobotJoint, child: SceneNode): { origin: Vec3; axis: Vec3 } {
  const turn = rotation(child.rot);
  const axis = apply(turn, joint.axis);
  const length = Math.hypot(...axis) || 1;
  return { origin: apply(frameMatrix(child), joint.origin), axis: axis.map((x) => x / length) as Vec3 };
}

/** The other way: a place and direction in the design, as the child's frame has them. */
export function jointInChild(origin: Vec3, axis: Vec3, child: SceneNode): { origin: Vec3; axis: Vec3 } {
  const back = invert(frameMatrix(child));
  const turned = apply(invert(rotation(child.rot)), axis);
  const length = Math.hypot(...turned) || 1;
  return { origin: apply(back, origin), axis: turned.map((x) => x / length) as Vec3 };
}

/**
 * The robot with what the copied objects carried copied with them. `copies` maps each object that was copied to
 * its copy. A copy keeps its original's link settings and sensors. A joint that hung a copied object hangs its
 * copy: from the copy of the parent when that was copied too, else from the same parent, so the copy of a leg is
 * on the body the leg is on. Wheel roles are not copied: a drive has one wheel to a place.
 */
export function withCopies(robot: Robot, copies: Map<string, string>, newId: () => string): Robot {
  if (copies.size === 0) return robot;
  const links = [...robot.links, ...robot.links.filter((l) => copies.has(l.node)).map((l) => ({ ...l, node: copies.get(l.node)! }))];
  const named = (taken: string[], name: string, join: string): string => {
    const base = name.replace(new RegExp(`${join}\\d+$`), '');
    let out = base;
    for (let n = 2; taken.includes(out); n++) out = `${base}${join}${n}`;
    return out;
  };
  const joints = [...robot.joints];
  const jointCopies = new Map<string, string>();
  for (const j of robot.joints) {
    if (!copies.has(j.child)) continue;
    const id = newId();
    jointCopies.set(j.id, id);
    joints.push({ ...j, id, name: named(joints.map((o) => o.name), j.name, ' '), child: copies.get(j.child)!, parent: copies.get(j.parent) ?? j.parent });
  }
  // A copied follower follows the copy of its leader, when the leader was copied with it.
  const followers = joints.map((j, i) => (i >= robot.joints.length && j.mimic && jointCopies.has(j.mimic.joint) ? { ...j, mimic: { ...j.mimic, joint: jointCopies.get(j.mimic.joint)! } } : j));
  const sensors = [...robot.sensors];
  for (const x of robot.sensors) if (copies.has(x.link)) sensors.push({ ...x, id: newId(), name: named(sensors.map((o) => o.name), x.name, '_'), link: copies.get(x.link)! });
  if (links.length === robot.links.length && followers.length === robot.joints.length && sensors.length === robot.sensors.length) return robot;
  return { ...robot, links, joints: followers, sensors };
}

/**
 * The robot after the objects in `nodes` were mirrored along `axis` where they stand (`mirrorNodes`): what is
 * kept in a mirrored object's own frame is mirrored with it. A joint and a sensor stay on the spot of the
 * object they were on, and a joint moves as the mirror image of what it did; a sensor looks the mirrored way.
 *
 * A turning joint's mirror image is written so that its axis points the way it did before, as the two sides of
 * a robot are by custom: a hip about +X stays about +X on the other side. Mirrored along its own axis, the
 * mirrored axis reversed is that one, and the same angle gives the mirror image of the motion. Mirrored across
 * its axis, the mirrored axis is that one and the angles change sign instead: the limits change places, the
 * start is the other way, and a follower follows the other way when only it or only its leader was so mirrored.
 * `stood` is the mirrored objects as they stood before.
 */
const SIDE_REVERSED: Mat = [1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, 0];

export function withMirrored(robot: Robot, stood: SceneNode[], axis: 0 | 1 | 2): Robot {
  const nodes = new Map(stood.map((n) => [n.id, n]));
  /** The turning joints whose angles change sign: those whose axis lies nearer the mirror's plane than its normal. */
  const signed = new Set<string>();
  for (const j of robot.joints) {
    const child = nodes.get(j.child);
    if (!child || j.type === 'prismatic') continue;
    const along = jointInDesign(j, child).axis[axis];
    if (along * along < 0.5) signed.add(j.id);
  }
  const flip = (v: Vec3): Vec3 => v.map((x, i) => (i === axis ? -x || 0 : x)) as Vec3;
  const reflect: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  reflect[axis * 4] = -1;
  let changed = false;
  const joints = robot.joints.map((j) => {
    if (!nodes.has(j.child)) return j;
    changed = true;
    // A slide is mirrored by its mirrored direction; a turn by its mirrored axis reversed, or by its mirrored axis and its angles the other way.
    if (j.type === 'prismatic') return { ...j, origin: flip(j.origin), axis: flip(j.axis) };
    if (!signed.has(j.id)) return { ...j, origin: flip(j.origin), axis: flip(j.axis).map((x) => -x || 0) as Vec3 };
    return { ...j, origin: flip(j.origin), axis: flip(j.axis), lower: -j.upper || 0, upper: -j.lower || 0, ...(j.start !== undefined ? { start: -j.start || 0 } : {}) };
  });
  // A follower's angle is its leader's times a ratio, plus an offset: either changing sign alone turns the ratio round, the follower's the offset too.
  const followers = joints.map((j) => {
    if (!j.mimic || (!signed.has(j.id) && !signed.has(j.mimic.joint))) return j;
    changed = true;
    const own = signed.has(j.id) ? -1 : 1;
    const lead = signed.has(j.mimic.joint) ? -1 : 1;
    return { ...j, mimic: { ...j.mimic, multiplier: j.mimic.multiplier * own * lead || 0, offset: j.mimic.offset * own || 0 } };
  });
  const sensors = robot.sensors.map((x) => {
    if (!nodes.has(x.link)) return x;
    changed = true;
    // Its line of sight (X) and its up (Z) are mirrored; its Y is turned round to keep the frame right-handed.
    return { ...x, origin: flip(x.origin), rot: eulerOf(multiply(reflect, multiply(rotation(x.rot), SIDE_REVERSED))) };
  });
  return changed ? { ...robot, joints: followers, sensors } : robot;
}

/**
 * The robot after groups were taken apart: `parts` are what was in them, as each was and as it came out. What is
 * kept in a part's own frame moved and turned with it; where the group had mirrored it or changed its size, that
 * is done to its joints and sensors too.
 */
export function withUngrouped(robot: Robot, parts: { before: SceneNode; after: SceneNode }[]): Robot {
  const grown = new Map<string, Vec3>();
  let out = robot;
  for (const { before, after } of parts) {
    // Mirrored along the part's own axis: seen with the part unturned, that axis is the design's too.
    for (const axis of [0, 1, 2] as const) if (Boolean(before.flip?.[axis]) !== Boolean(after.flip?.[axis])) out = withMirrored(out, [{ ...before, pos: [0, 0, 0], rot: [0, 0, 0] }], axis);
    const by = after.size.map((v, i) => (before.size[i] > 0 ? v / before.size[i] : 1)) as Vec3;
    if (by.some((v) => Math.abs(v - 1) > 1e-6)) grown.set(after.id, by);
  }
  if (grown.size === 0) return out;
  const place = (origin: Vec3, by: Vec3 | undefined): Vec3 => (by ? tidyVec(origin.map((v, i) => v * by[i]) as Vec3) : origin);
  return {
    ...out,
    joints: out.joints.map((j) => (grown.has(j.child) ? { ...j, origin: place(j.origin, grown.get(j.child)) } : j)),
    sensors: out.sensors.map((x) => (grown.has(x.link) ? { ...x, origin: place(x.origin, grown.get(x.link)) } : x)),
  };
}

export interface Tree {
  /** Links reached from the base, parents before children. */
  order: string[];
  /** The joint each reached link hangs from (the base has none). */
  parentJoint: Map<string, RobotJoint>;
  /** Joints whose child was already reached another way: they close loops. */
  loops: RobotJoint[];
  /** Links no chain of joints reaches from the base. */
  unreached: string[];
}

/** Whether a joint turns about its axis: the only kind that can close a loop, in the app's own solver and in every export. */
export const isHinge = (j: RobotJoint): boolean => j.type === 'revolute' || j.type === 'continuous';

/** Whether a motor moves the joint: it moves, is not passive and follows no other. A joint that closes a loop has none either way. */
export const hasMotor = (j: RobotJoint): boolean => j.type !== 'fixed' && !j.passive && !j.mimic;

/** How well a joint does as the one that closes a loop: not at all unless a hinge, and a passive hinge before one with a motor, which a loop joint cannot have. */
const closes = (j: RobotJoint): number => (!isHinge(j) ? 0 : j.passive ? 2 : 1);

/** The joint between two links, whichever of them hangs from the other. There is only ever use for one: a second takes freedom away and adds none. */
export const jointBetween = (robot: Robot, a: string, b: string): RobotJoint | undefined => robot.joints.find((j) => (j.parent === a && j.child === b) || (j.parent === b && j.child === a));

/**
 * The links as a tree from the base: a breadth-first walk down the joints,
 * taking each link the first time a joint reaches it. Any joint that would
 * reach a link again closes a loop, which URDF cannot hold. Only a hinge can
 * close one, and a passive one before one with a motor, so where the joint
 * that came first into a link closes a loop better than the one that comes
 * second, the two change places.
 */
export function spanningTree(robot: Robot, links: string[]): Tree {
  const order: string[] = [];
  const parentJoint = new Map<string, RobotJoint>();
  const loops: RobotJoint[] = [];
  const have = new Set(links);
  const reached = new Set<string>();
  let swapped = false;
  if (robot.root && have.has(robot.root)) {
    reached.add(robot.root);
    order.push(robot.root);
    for (let i = 0; i < order.length; i++) {
      for (const j of robot.joints) {
        if (j.parent !== order[i] || !have.has(j.child)) continue;
        if (reached.has(j.child)) {
          const first = parentJoint.get(j.child);
          // The link can hang from this joint instead only if this joint's parent does not itself hang from the link.
          const below = (link: string): boolean => {
            for (let at: string | undefined = link; at; at = parentJoint.get(at)?.parent) if (at === j.child) return true;
            return false;
          };
          if (first && closes(first) > closes(j) && !below(j.parent)) {
            parentJoint.set(j.child, j);
            loops.push(first);
            swapped = true;
          } else loops.push(j);
          continue;
        }
        reached.add(j.child);
        parentJoint.set(j.child, j);
        order.push(j.child);
      }
    }
    // A link that changed the joint it hangs from may now come before its parent: walk the tree again, parents first.
    if (swapped) {
      order.length = 1;
      for (let i = 0; i < order.length; i++) for (const j of robot.joints) if (j.parent === order[i] && parentJoint.get(j.child) === j) order.push(j.child);
    }
  }
  // A joint whose parent is never reached cannot be walked over, but still counts as a loop if its child was reached otherwise.
  return { order, parentJoint, loops, unreached: links.filter((id) => !reached.has(id)) };
}

/** The joints of the tree round the loop `loop` closes: those on the way up from each of its two links to where the ways meet. */
export function loopJoints(tree: Tree, loop: RobotJoint): RobotJoint[] {
  const up = (link: string): RobotJoint[] => {
    const path: RobotJoint[] = [];
    for (let j = tree.parentJoint.get(link); j && path.length <= tree.order.length; j = tree.parentJoint.get(j.parent)) path.push(j);
    return path;
  };
  const a = up(loop.parent);
  const b = up(loop.child);
  return [...a.filter((j) => !b.includes(j)), ...b.filter((j) => !a.includes(j))];
}

/**
 * The loops nobody has said the motors of: every moving joint round one still has a motor, and the motors
 * would pull the loop apart. Each as its moving joints, the one that closes it last. None for a robot whose
 * joints get no controllers. A loop with a passive joint or a follower on it has been seen to, unless that joint
 * is on another loop too and was made so for that one: a loop added to a linkage whose motors were already picked
 * has all its own joints with motors, whatever the joints it shares.
 */
export function openLoops(robot: Robot, links: string[]): RobotJoint[][] {
  if (!robot.control) return [];
  const tree = spanningTree(robot, links);
  const rounds = tree.loops.map((loop) => ({ loop, round: loopJoints(tree, loop).filter((j) => j.type !== 'fixed') }));
  const out: RobotJoint[][] = [];
  for (const { loop, round } of rounds) {
    if (loop.passive || round.length === 0) continue;
    const own = round.filter((j) => !rounds.some((other) => other.loop !== loop && other.round.includes(j)));
    if ((own.length ? own : round).every(hasMotor)) out.push([...round, loop]);
  }
  return out;
}

/** The robot with `motors` the only joints among `joints` that have a motor: the rest are passive. */
export function withMotors(robot: Robot, joints: string[], motors: string[]): Robot {
  const among = new Set(joints);
  const driven = new Set(motors);
  return {
    ...robot,
    joints: robot.joints.map((j) => {
      if (!among.has(j.id) || j.type === 'fixed') return j;
      // A passive joint starts where its loop puts it, not at a start of its own.
      const { passive: _passive, ...rest } = j;
      if (driven.has(j.id)) return rest;
      const { start: _start, command: _command, ...free } = rest;
      return { ...free, passive: true as const };
    }),
  };
}

/** The joints among `joints` that close a loop in `robot` and have a motor all the same: a loop joint cannot carry one. */
export function motorsOnLoopJoints(robot: Robot, links: string[], joints: string[]): RobotJoint[] {
  const among = new Set(joints);
  return spanningTree(robot, links).loops.filter((j) => among.has(j.id) && !j.passive && !j.mimic);
}

/** Why a joint cannot follow another: the leader never moves, closes a loop, is left out of the robot, or follows the follower in turn. */
export type FollowFault = 'fixed' | 'loop' | 'left-out' | 'ring';

/**
 * What stops `joint` from following `leader`, or null when it can. A follower is written against its leader's
 * name, so the leader must be a joint every export holds and that moves: one of the tree's, not fixed. Followers
 * may follow followers, as long as the chain does not come round again.
 */
export function followFault(robot: Robot, tree: Tree, joint: RobotJoint, leader: RobotJoint): FollowFault | null {
  if (leader.type === 'fixed') return 'fixed';
  if (tree.loops.some((j) => j.id === leader.id)) return 'loop';
  if (tree.parentJoint.get(leader.child)?.id !== leader.id) return 'left-out';
  const seen = new Set<string>();
  for (let at: RobotJoint | undefined = leader; at && !seen.has(at.id); at = at.mimic && robot.joints.find((j) => j.id === at!.mimic!.joint)) {
    if (at.id === joint.id) return 'ring';
    seen.add(at.id);
  }
  return null;
}

/**
 * The way a driven robot faces, read off its wheel labels: a unit vector along ±X or ±Y of the
 * design. Seen from behind, the right wheels stand to the right of the left ones; a mecanum
 * drive's front wheels stand ahead of its rear ones. +Y when the wheels do not say.
 */
export function driveForward(kind: DriveKind, at: Partial<Record<DriveRole, Vec3[]>>): Vec3 {
  const mean = (ps: Vec3[]): Vec3 | null => (ps.length ? ps.reduce((acc, p) => acc.map((v, i) => v + p[i] / ps.length) as Vec3, [0, 0, 0] as Vec3) : null);
  let ahead: Vec3 | null = null;
  if (kind === 'mecanum') {
    const front = mean([...(at['front-left'] ?? []), ...(at['front-right'] ?? [])]);
    const rear = mean([...(at['rear-left'] ?? []), ...(at['rear-right'] ?? [])]);
    if (front && rear) ahead = [front[0] - rear[0], front[1] - rear[1], 0];
  } else {
    const left = mean(at.left ?? []);
    const right = mean(at.right ?? []);
    // Facing forward, the right side lies a quarter turn clockwise from the front.
    if (left && right) ahead = [left[1] - right[1], right[0] - left[0], 0];
  }
  if (!ahead || Math.hypot(ahead[0], ahead[1]) < 1e-6) return [0, 1, 0];
  return Math.abs(ahead[0]) > Math.abs(ahead[1]) ? [ahead[0] > 0 ? 1 : -1, 0, 0] : [0, ahead[1] > 0 ? 1 : -1, 0];
}

/** The way the robot faces as designed: `driveForward` by its wheel joints placed in the design, or what it is set to face when it has no drive. */
export function robotForward(robot: Robot, nodeById: Map<string, SceneNode>): Vec3 {
  if (!robot.drive) return robot.faces ?? [0, 1, 0];
  const at: Partial<Record<DriveRole, Vec3[]>> = {};
  for (const j of robot.joints) {
    const role = robot.drive.roles[j.id];
    const child = nodeById.get(j.child);
    if (!role || !child) continue;
    (at[role] ??= []).push(jointInDesign(j, child).origin);
  }
  return driveForward(robot.drive.kind, at);
}
