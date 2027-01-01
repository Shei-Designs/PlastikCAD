// What a model is told of a robot it has worked on: which way each joint moves its link, what runs into what on the way,
// and what the app's checks say. All of it is reckoned from the robot as it is, not from what was asked for.
import { apply, boundsCenter, rotation, unionBounds } from '../model/math';
import type { Bounds } from '../model/math';
import type { SceneNode, Vec3 } from '../model/types';
import { massOf } from '../robot/inertia';
import { posedScene, solvePose } from '../robot/kinematics';
import { jointInDesign, linkOf, robotForward, sensorInDesign, spanningTree } from '../robot/model';
import type { Robot, RobotJoint } from '../robot/types';
import { clashes } from './review';
import { HINGED, atHinge } from './robotBench';
import type { RobotBench } from './robotBench';

const r1 = (v: number): number => Math.round(v * 10) / 10 || 0;
const at = (v: Vec3): string => `[${v.map(r1).join(', ')}]`;
/** So many changed joints are swept for what runs into what, and told of in full. */
const MOST_SWEPT = 24;
const MOST_FACTS = 80;

/** A direction in words, by the way the robot faces. */
function wayOf(d: Vec3, ahead: Vec3): string {
  const size = Math.hypot(...d);
  const left: Vec3 = [-ahead[1], ahead[0], 0];
  const dot = (a: Vec3): number => (d[0] * a[0] + d[1] * a[1] + d[2] * a[2]) / size;
  const ways: [number, string, string][] = [
    [dot(ahead), 'forward', 'backward'],
    [dot(left), "to the robot's left", "to the robot's right"],
    [dot([0, 0, 1]), 'up', 'down'],
  ];
  return ways.filter(([v]) => Math.abs(v) > 0.25).sort((a, b) => Math.abs(b[0]) - Math.abs(a[0])).map(([v, plus, minus]) => (v > 0 ? plus : minus)).join(' and ');
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The joints, links and sensors that are not as they were. */
export function robotChanges(now: Robot, before: Robot): { joints: string[]; links: string[]; sensors: string[] } {
  const differ = <T>(a: T[], b: T[], key: (x: T) => string): string[] => {
    const was = new Map(b.map((x) => [key(x), x]));
    return a.filter((x) => !same(x, was.get(key(x)))).map(key);
  };
  return { joints: differ(now.joints, before.joints, (j) => j.id), links: differ(now.links, before.links, (l) => l.node), sensors: differ(now.sensors, before.sensors, (x) => x.id) };
}

export function robotReview(b: RobotBench, before: Robot): { facts: string[]; spot: Bounds | null } {
  const { robot } = b;
  const facts: string[] = [];
  const nodes = new Map(b.whole.map((n) => [n.id, n]));
  const shown = new Set(b.scene.map((n) => n.id));
  const named = (id: string): string => (shown.has(id) ? `"${nodes.get(id)!.name}"` : 'a link that is not shown');
  const ahead = robotForward(robot, nodes);
  const changes = robotChanges(robot, before);
  const floor = Math.min(...b.whole.map((n) => b.boundsOf(n).min[2]));
  const shownRobot = b.shownRobot;
  const jointOf = (id: string): RobotJoint => shownRobot.joints.find((j) => j.id === id)!;

  if (robot.root !== before.root && robot.root) facts.push(`The base link is ${named(robot.root)}.`);
  if (robot.base !== before.base) facts.push(robot.base === 'free' ? 'The base stands free on the floor.' : 'The base is bolted to the world.');
  const faced = wayName(ahead);
  if (!same(robot.drive, before.drive)) facts.push(robot.drive ? `The drive is ${robot.drive.kind}, and by its wheels the robot faces ${faced}: ${Object.entries(robot.drive.roles).filter(([id]) => b.sees(jointOf(id))).map(([id, role]) => `"${jointOf(id).name}" is ${role}`).join(', ') || 'no joint has a role yet'}.` : 'The robot has no drive.');
  else if (!same(robot.faces, before.faces)) facts.push(`The robot faces ${faced}.`);

  const asItStands = new Set(clashes(b, b.whole).map((c) => c.pair.join()));
  const swept = changes.joints.map(jointOf);
  const hinged = new Set<string>();
  for (const j of swept.slice(0, MOST_SWEPT)) {
    const child = nodes.get(j.child);
    if (!child) continue;
    const { origin, axis } = jointInDesign(j, child);
    const [who, whom] = [named(j.child), named(j.parent)];
    if (j.type === 'fixed') {
      facts.push(`"${j.name}" holds ${who} still against ${whom}.`);
      continue;
    }
    facts.push(`"${j.name}" (${j.type}) hangs ${who} from ${whom}, at ${at(origin)}, its axis along [${axis.map((v) => Math.round(v * 100) / 100 || 0).join(', ')}].`);
    const middle = boundsCenter(b.boundsOf(child));
    const off = offAxis(middle, origin, axis);
    const drives = robot.drive?.roles[j.id];
    const pose = (value: number) => solvePose(shownRobot, b.whole, new Map([[j.id, value]]));
    if (j.type === 'continuous' || off < 1) {
      // Something that turns in place shows its way by its top, as a wheel does.
      const box = b.boundsOf(child);
      const top: Vec3 = [middle[0], middle[1], box.max[2]];
      const frame = pose(10).frames.get(child.id);
      const went = frame ? (apply(frame, top).map((v, i) => v - top[i]) as Vec3) : null;
      if (went && Math.hypot(...went) > 0.1 && Math.abs(axis[2]) < 0.9) facts.push(`A positive turn of "${j.name}" takes the top of ${who} ${wayOf(went, ahead)}${drives && j.type === 'continuous' ? ' (the exports turn the axes of drive wheels so that forward is positive: either way is right)' : ''}.`);
      if (j.type === 'continuous' && off > 0.5) facts.push(`The middle of ${who} is ${r1(off)} mm off the axis of "${j.name}", so it swings round it and does not turn in place.`);
    }
    const own = roundAxis(child);
    if (own && j.type === 'continuous') {
      const angle = (Math.acos(Math.min(1, Math.abs(own[0] * axis[0] + own[1] * axis[1] + own[2] * axis[2]))) * 180) / Math.PI;
      if (angle > 1) facts.push(`The axis of "${j.name}" is ${r1(angle)}° away from the axis ${who} is round about.`);
    }
    // Followers and passive joints go where others take them: they are met on the way of those.
    if (j.mimic || j.passive) continue;
    const ends = j.type === 'continuous' ? [] : [j.lower, j.upper];
    const unit = j.type === 'prismatic' ? ' mm' : '°';
    if (off >= 1 || j.type === 'prismatic') {
      for (const end of ends.filter((v) => v !== 0)) {
        const frame = pose(end).frames.get(child.id);
        const went = frame ? (apply(frame, middle).map((v, i) => v - middle[i]) as Vec3) : null;
        if (went && Math.hypot(...went) > 0.1) facts.push(`With "${j.name}" at ${r1(end)}${unit} the middle of ${who} has gone ${r1(Math.hypot(...went))} mm ${wayOf(went, ahead)}.`);
      }
    }
    const met = new Map<string, number>();
    const meet = new Set<string>();
    const range = j.type === 'continuous' ? [45, 90, 135, 180, 225, 270, 315] : [0.25, 0.5, 0.75, 1].flatMap((f) => [j.upper * f, j.lower * f]).sort((a, c) => Math.abs(a) - Math.abs(c));
    let open = 0;
    for (const value of range.filter((v) => v >= (j.type === 'continuous' ? 0 : j.lower) && (j.type === 'continuous' || v <= j.upper))) {
      const solved = pose(value);
      if (!solved.closed) open++;
      for (const c of clashes(b, posedScene(b.whole, solved.frames))) {
        const key = c.pair.join();
        if (asItStands.has(key) || !c.pair.some((id) => shown.has(id))) continue;
        if (atHinge(robot, c)) meet.add(key);
        else if (!met.has(key)) met.set(key, value);
      }
    }
    for (const key of meet) if (!met.has(key)) hinged.add(key.split(',').map(named).join(' and '));
    for (const [key, value] of [...met].slice(0, 6)) facts.push(`With "${j.name}" at ${r1(value)}${unit} ${key.split(',').map(named).join(' runs into ')}.`);
    if (open) facts.push(`The loop "${j.name}" is on does not close over its whole range.`);
  }
  if (hinged.size) facts.push(`These meet at their hinge as they turn: ${[...hinged].slice(0, 12).join('; ')}. ${HINGED}`);
  if (swept.length > MOST_SWEPT) facts.push(`${swept.length - MOST_SWEPT} more joints were changed and not moved to look: try them with try_joints.`);

  for (const x of robot.sensors.filter((s) => changes.sensors.includes(s.id))) {
    const host = nodes.get(x.link);
    if (!host) continue;
    const { origin, matrix } = sensorInDesign(x, host);
    const looks: Vec3 = [matrix[0], matrix[1], matrix[2]];
    const level = Math.hypot(looks[0], looks[1]);
    const tilt = (Math.atan2(-looks[2], level) * 180) / Math.PI;
    facts.push(`The ${x.kind} "${x.name}" is on ${named(x.link)} at ${at(origin)}, ${r1(origin[2] - floor)} mm above the lowest point of the robot, and looks ${level > 0.05 ? wayOf([looks[0], looks[1], 0], ahead) : 'straight'}${Math.abs(tilt) > 0.5 ? `${level > 0.05 ? ', ' : ' '}${r1(Math.abs(tilt))}° ${tilt > 0 ? 'down' : 'up'}` : ''}.`);
    if (x.kind === 'camera' || x.kind === 'depth' || x.kind === 'lidar') {
      const solids = b.whole.filter((n) => !n.hole && !b.isOpen(n));
      const near = [2, 5, 10].map((d) => origin.map((v, i) => v + looks[i] * d) as Vec3);
      const blocked = solids.find((n) => near.some((p) => b.solidAt(p, [n])));
      if (blocked) facts.push(`Material of ${named(blocked.id)} is right in front of "${x.name}", so it sees that and little else.`);
    }
  }
  for (const id of changes.links) {
    const node = nodes.get(id);
    if (!node) continue;
    const link = linkOf(robot, id, node);
    const p = b.props.get(id);
    facts.push(`${named(id)} weighs ${p ? r1(massOf(link.mass, p)) : '?'} g (${link.mass.kind === 'measured' ? 'as weighed' : `from ${link.mass.material}`}), collides as ${link.collision === 'none' ? 'nothing' : `a ${link.collision}`}, friction ${link.friction}.`);
  }
  const gone = [...before.joints.filter((j) => !robot.joints.some((x) => x.id === j.id)), ...before.sensors.filter((x) => !robot.sensors.some((y) => y.id === x.id))];
  if (gone.length) facts.push(`Removed: ${gone.map((x) => `"${x.name}"`).join(', ')}.`);

  const old = new Set(b.problems(before).map((p) => p.text));
  for (const p of b.problems()) facts.push(`The checks, ${p.level}: ${p.text}${old.has(p.text) ? ' (It was so before the request: leave it, and mention it only if it matters.)' : ''}`);
  if (!b.only && robot.root) {
    const joined = spanningTree(robot, b.whole.map((n) => n.id)).order;
    const grams = joined.reduce((sum, id) => sum + (b.grams(robot, nodes.get(id)!) ?? 0), 0);
    facts.push(`${joined.length} of ${b.whole.length} links are joined to the base and weigh ${r1(grams)} g together.`);
  }
  const rest = robot.joints.filter((j) => b.sees(j)).length - changes.joints.length;
  if (rest > 0) facts.push(`${rest} other ${rest === 1 ? 'joint is' : 'joints are'} as before the request.`);

  // Where all of it is in one small place, that is looked at close up.
  const places = [...swept.map((j) => j.child), ...robot.sensors.filter((x) => changes.sensors.includes(x.id)).map((x) => x.link), ...changes.links].filter((id) => shown.has(id));
  const spot = places.length ? unionBounds(places.map((id) => b.boundsOf(nodes.get(id)!))) : null;
  const across = (box: Bounds): number => Math.hypot(...box.max.map((v, i) => v - box.min[i]));
  const small = spot && across(spot) < 0.35 * across(b.extent()) ? spot : null;
  const kept = facts.length > MOST_FACTS ? [...facts.slice(0, MOST_FACTS), `${facts.length - MOST_FACTS} more findings are left out.`] : facts;
  return { facts: kept, spot: small };
}

const wayName = (d: Vec3): string => (Math.abs(d[0]) > Math.abs(d[1]) ? (d[0] > 0 ? '+x' : '-x') : d[1] > 0 ? '+y' : '-y');

/** How far a point is from the line of an axis. */
function offAxis(p: Vec3, origin: Vec3, axis: Vec3): number {
  const d = p.map((v, i) => v - origin[i]);
  const along = d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2];
  return Math.hypot(...d.map((v, i) => v - axis[i] * along));
}

/** The axis something is round about, where it is a single round shape or a wheel of the library. */
function roundAxis(node: SceneNode): Vec3 | null {
  const round = (node.type === 'shape' && ['cylinder', 'cone', 'torus'].includes(node.shape)) || (node.type === 'part' && (node.part === 'wheel' || node.part === 'mecanum-wheel'));
  if (!round) return null;
  const m = rotation(node.rot);
  return [m[6], m[7], m[8]];
}
