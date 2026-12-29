// What a joint starts with: effort, speed and damping that fit what it moves,
// so that a toy's wheel and an arm's segment both get numbers a simulator can
// follow, instead of one size for every robot.
import type { SceneNode } from '../model/types';
import { motorFigures, motorOf } from './motors';
import type { Robot, RobotJoint } from './types';

/** A printed part's rough density, g/mm³: PLA at the usual infill and shell. */
const PRINTED_DENSITY = 0.3 * 1.24e-3;
const round3 = (x: number): number => Number(x.toPrecision(3));

/** A part's mass in grams before the kernel has weighed it: its box, printed. */
const boxMass = (node: SceneNode): number => node.size[0] * node.size[1] * node.size[2] * PRINTED_DENSITY;

/** What a side of a joint weighs when it sticks straight out, N·m: each part's weight at half its length. */
const lever = (side: SceneNode[], grams: (node: SceneNode) => number | null): number => side.reduce((sum, node) => sum + (((grams(node) ?? boxMass(node)) / 1000) * 9.81 * (Math.max(...node.size) / 1000)) / 2, 0);

/**
 * Effort, velocity and damping for a joint between two sides of a robot
 * (`grams` gives a part's mass when known): torque to hold the heavier side
 * straight out five times over (N·m), since a knee carries the body as much
 * as a shoulder carries the arm; a quarter turn a second (90°/s); and damping
 * that costs a twentieth of the effort at full speed (N·m·s). A continuous
 * joint is a wheel, a turret or a spinner: it only ever spins its child side
 * and never holds it up, so it is fitted to that side alone, at a turn a
 * second. Fitting a free wheel to the body it carries gave it damping that
 * braked the whole robot. Until a motor is chosen for it (which brings its
 * own figures) it spins on a bearing, whose drag is a thousandth of that
 * effort at full speed: a ball bearing's. A twentieth dragged a car's free
 * front wheels so hard that they pushed their knuckles 0.07° out against the
 * steering servos, and the car drifted off its line.
 */
export function jointDefaults(childSide: SceneNode[], parentSide: SceneNode[], grams: (node: SceneNode) => number | null = () => null, continuous = false): Pick<RobotJoint, 'effort' | 'velocity' | 'damping'> {
  const load = continuous ? lever(childSide, grams) : Math.max(lever(childSide, grams), lever(parentSide, grams));
  const effort = round3(Math.max(5 * load, 1e-4));
  const velocity = continuous ? 360 : 90;
  const damping = round3(((continuous ? 0.001 : 0.05) * effort) / ((velocity * Math.PI) / 180));
  return { effort, velocity, damping };
}

/** The drag a motor's figures come with, for a joint of this type: `jointDefaults`' damping, from its effort. */
const fittedDamping = (effort: number, type: RobotJoint['type']): number => (type === 'continuous' ? 0.001 : 0.05) * (effort / ((type === 'continuous' ? 360 : 90) * (type === 'prismatic' ? 0.001 : Math.PI / 180)));

/**
 * Whether the joint's figures are the app's own fit rather than typed by hand or a motor's: the speed is the one a
 * fit gives and the damping the share of the effort a fit makes it, which typing any of the three undoes. Such a joint
 * is fitted anew as its robot grows (see `fitted`). Read off the figures, so that it holds for a design of any age.
 */
export function isFitted(j: RobotJoint): boolean {
  if (j.motor || j.passive || j.type === 'fixed' || !(j.effort > 0) || j.velocity !== (j.type === 'continuous' ? 360 : 90)) return false;
  const damping = fittedDamping(j.effort, j.type);
  return Math.abs(j.damping - damping) <= 0.006 * damping;
}

/**
 * The robot with the figures of every joint the app fitted fitted to the robot as it is now. A joint is fitted when it
 * is made, and what hangs from it comes later: a hip joined before its thigh and calf was left a tenth as strong as
 * the hip joined after. The same object when nothing changes.
 */
export function fitted(robot: Robot, nodes: SceneNode[], grams: (node: SceneNode) => number | null = () => null): Robot {
  let changed = false;
  const joints = robot.joints.map((j) => {
    if (!isFitted(j)) return j;
    const fit = jointFit(robot, nodes, j, grams);
    if (fit.effort === j.effort && fit.damping === j.damping) return j;
    changed = true;
    return { ...j, ...fit };
  });
  return changed ? { ...robot, joints } : robot;
}

/**
 * The two sides a joint separates: the links reached from its child, and from
 * its parent, without crossing it. Where a loop joins them both sides hold
 * the same links.
 */
function jointSides(robot: Robot, nodes: SceneNode[], joint: Pick<RobotJoint, 'id' | 'parent' | 'child'>): [SceneNode[], SceneNode[]] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const reach = (from: string): SceneNode[] => {
    const seen = new Set<string>([from]);
    const queue = [from];
    while (queue.length) {
      const id = queue.shift()!;
      for (const j of robot.joints) {
        if (j.id === joint.id) continue;
        const other = j.parent === id ? j.child : j.child === id ? j.parent : null;
        if (other && byId.has(other) && !seen.has(other)) {
          seen.add(other);
          queue.push(other);
        }
      }
    }
    return [...seen].map((id) => byId.get(id)).filter((n): n is SceneNode => Boolean(n));
  };
  return [reach(joint.child), reach(joint.parent)];
}

/**
 * The defaults that fit `joint` in `robot` (which may already hold it, or not yet). A joint no motor moves turns on a
 * bearing, as a free wheel does: a motor's damping, fitted to the robot it would lift, held a linkage's light bars so
 * hard that they lagged behind the one with the motor and pulled the loop open. The bearing is fitted to what hangs
 * from the joint; round a loop both sides hold the same links, and the joint is fitted to its child alone.
 */
export function jointFit(robot: Robot, nodes: SceneNode[], joint: RobotJoint, grams: (node: SceneNode) => number | null = () => null): Pick<RobotJoint, 'effort' | 'velocity' | 'damping'> {
  const [childSide, parentSide] = jointSides(robot.joints.some((j) => j.id === joint.id) ? robot : { ...robot, joints: [...robot.joints, joint] }, nodes, joint);
  const fit = jointDefaults(childSide, parentSide, grams, joint.type === 'continuous');
  if (joint.type === 'prismatic') {
    // A slide carries the weight itself, whatever its lever: the heavier side, five times over, N; damping in N·s/m.
    const weight = (side: SceneNode[]) => side.reduce((sum, n) => sum + ((grams(n) ?? boxMass(n)) / 1000) * 9.81, 0);
    const effort = round3(Math.max(5 * weight(childSide), 5 * weight(parentSide), 1e-3));
    return { effort, velocity: 90, damping: round3(fittedDamping(effort, 'prismatic')) };
  }
  if (!joint.passive) return fit;
  const looped = parentSide.some((n) => n.id === joint.child);
  return { ...fit, damping: jointDefaults(looped ? nodes.filter((n) => n.id === joint.child) : childSide, [], grams, true).damping };
}

/**
 * `after` with the damping of each joint that lost or gained its motor since `before` fitted anew: a bearing's, or the
 * motor's. What the joint had was for what it was before. A prismatic joint slides on no bearing and is left alone.
 */
export function refitDamping(before: Robot, after: Robot, nodes: SceneNode[], grams: (node: SceneNode) => number | null = () => null): Robot {
  const was = new Map(before.joints.map((j) => [j.id, Boolean(j.passive)]));
  const joints = after.joints.map((j) => {
    if (was.get(j.id) === undefined || was.get(j.id) === Boolean(j.passive) || j.type === 'fixed' || j.type === 'prismatic') return j;
    const motor = !j.passive && j.motor ? motorOf(j.motor) : undefined;
    return { ...j, damping: motor ? motorFigures(motor).damping : jointFit(after, nodes, j, grams).damping };
  });
  return { ...after, joints };
}
