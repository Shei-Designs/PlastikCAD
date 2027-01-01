// Making and changing the joints, sensors and drive of a robot: what the panels do by hand and the assistant by command,
// so that both give the same. Nothing here knows of the editor.
import { eulerOf, originOf, tidyVec } from '../model/math';
import type { Bounds, Mat } from '../model/math';
import { newId } from '../model/ops';
import type { SceneNode, Vec3 } from '../model/types';
import { fitted, isFitted, jointFit, refitDamping } from './defaults';
import { jointInChild, jointInDesign, meetingPoint, sensorInLink } from './model';
import { motorFigures, motorForPart } from './motors';
import { trackAxle, trackOf } from './tracks';
import { DRIVE_KINDS, SENSOR_KINDS, defaultJoint, defaultSensor } from './types';
import type { DriveKind, DriveRole, Robot, RobotJoint, RobotSensor, SensorKind } from './types';

/** What is known of the robot's links: the objects that are links, the box round one, and its mass in grams once it is weighed. */
export interface Links {
  nodes: SceneNode[];
  bounds: (node: SceneNode) => Bounds;
  grams: (robot: Robot, node: SceneNode) => number | null;
}

export type JointPatch = Partial<Omit<RobotJoint, 'id'>>;

function free(taken: { name: string }[], base: string, join: string): string {
  let name = base;
  for (let n = 2; taken.some((x) => x.name === name); n++) name = `${base}${join}${n}`;
  return name;
}
export const jointName = (robot: Robot, base: string): string => free(robot.joints, base, ' ');
export const sensorName = (robot: Robot, base: string): string => free(robot.sensors, base, '_');

/** The robot with the figures the app fitted fitted to it as it is now: what the panels show and the exports write. */
export const fittedTo = (robot: Robot, links: Links): Robot => fitted(robot, links.nodes, (n) => links.grams(robot, n));

/** `after` with the damping of the joints that lost or gained their motor fitted to what they are now. */
export const refitted = (before: Robot, after: Robot, links: Links): Robot => refitDamping(before, after, links.nodes, (n) => links.grams(after, n));

/**
 * A joint that hangs `child` from `parent`. It starts where the two meet (the middle of where their boxes overlap, or of
 * the gap between them: a wheel's hub on its axle, the end of an arm segment against the last), or, for a child whose
 * file had its own origin, at that origin, which is where a link's mesh is measured from. Its axis is along the child's
 * Z. A Track part is hung by its motor: a continuous joint on its sprocket's axle.
 */
export function newJoint(robot: Robot, parent: SceneNode, child: SceneNode, links: Links): RobotJoint {
  const track = trackOf(child);
  const axle = typeof track === 'string' ? null : jointInChild(trackAxle(track).origin, trackAxle(track).axis, child);
  const origin = axle?.origin ?? jointInChild(originOf(child) ?? meetingPoint(links.bounds(parent), links.bounds(child)), [0, 0, 1], child).origin;
  // A mount from the parts library on either side says which motor turns the joint.
  const motor = motorForPart(parent) ?? motorForPart(child);
  const made: RobotJoint = { ...defaultJoint(newId(), jointName(robot, `${child.name} joint`), parent.id, child.id, tidyVec(origin)), ...(axle ? { type: 'continuous', axis: tidyVec(axle.axis) } : {}) };
  return { ...made, ...jointFit(robot, links.nodes, made, (n) => links.grams(robot, n)), ...(motor ? motorFigures(motor) : {}) };
}

/** The same change to several joints; with a function, each joint's own. */
export function withJoints(robot: Robot, ids: string[], patch: JointPatch | ((joint: RobotJoint) => JointPatch), links: Links): Robot {
  let passive = false;
  // What is typed is typed over what is shown: the fit as it is now.
  const shown = new Map(fittedTo(robot, links).joints.map((j) => [j.id, j]));
  const joints = robot.joints.map((was) => {
    if (!ids.includes(was.id)) return was;
    const j = shown.get(was.id)!;
    const p = typeof patch === 'function' ? patch(j) : patch;
    if ('passive' in p && !('damping' in p)) passive = true;
    // An effort, speed or damping typed by hand makes the motor custom again.
    const byHand = ('effort' in p || 'velocity' in p || 'damping' in p) && !('motor' in p);
    const next = { ...j, ...p, ...(byHand ? { motor: undefined } : {}) };
    // A fit is for one type of joint: a new type is fitted anew. A fixed joint keeps its figures for when it moves again.
    if (p.type && p.type !== j.type && !byHand && p.type !== 'fixed' && (['revolute', 'continuous', 'prismatic'] as const).some((type) => isFitted({ ...j, type }))) return { ...next, ...jointFit({ ...robot, joints: robot.joints.map((o) => (o.id === j.id ? next : o)) }, links.nodes, next, (n) => links.grams(robot, n)) };
    return next;
  });
  const next = { ...robot, joints };
  return passive ? refitted(robot, next, links) : next;
}

/** A joint put at a place and direction given in the design's coordinates, as it is kept: in the child's. */
export function placedIn(joint: RobotJoint, child: SceneNode, origin: Vec3 | null, axis: Vec3): JointPatch {
  const local = jointInChild(origin ?? jointInDesign(joint, child).origin, axis, child);
  // One that only turns stays where it is, to the last digit.
  return { ...(origin ? { origin: tidyVec(local.origin) } : {}), axis: tidyVec(local.axis) };
}

/** The robot without these joints; what followed one of them follows nothing. */
export const withoutJoints = (robot: Robot, ids: string[]): Robot => ({
  ...robot,
  joints: robot.joints.filter((j) => !ids.includes(j.id)).map((j) => (j.mimic && ids.includes(j.mimic.joint) ? (({ mimic: _m, ...rest }) => rest)(j) : j)),
});

/** A sensor on a link, at the link's middle and looking along the design's +X. A touch sensor starts at the link's lowest point, where a foot meets the floor. */
export function newSensor(robot: Robot, kind: SensorKind, link: SceneNode, links: Links): RobotSensor {
  const base = SENSOR_KINDS.find((k) => k.id === kind)?.name.toLowerCase().replace(/\s+/g, '_') ?? kind;
  const bounds = links.bounds(link);
  const at: Vec3 = kind === 'touch' ? [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, bounds.min[2]] : link.pos;
  const local = sensorInLink(at, [0, 0, 0], link);
  return { ...defaultSensor(newId(), sensorName(robot, base), kind, link.id, tidyVec(local.origin)), rot: tidyVec(local.rot) };
}

/** Where a sensor is and how it is turned in the design, as it is kept: in its link's frame. */
export function sensorPlaced(link: SceneNode, origin: Vec3, matrix: Mat): Pick<RobotSensor, 'origin' | 'rot'> {
  const local = sensorInLink(origin, eulerOf(matrix), link);
  return { origin: tidyVec(local.origin), rot: tidyVec(local.rot) };
}

/** The robot with this kind of drive, or none; the roles that fit the new kind are kept. */
export function withDriveKind(robot: Robot, kind: DriveKind | null): Robot {
  const { drive: old, ...rest } = robot;
  const def = DRIVE_KINDS.find((k) => k.id === kind);
  if (!def) return rest;
  const roles = Object.fromEntries(Object.entries(old?.roles ?? {}).filter(([, role]) => def.roles.some((x) => x.id === role)));
  return { ...rest, drive: { kind: def.id, roles } };
}

/** Gives a joint its part in the drive, or none. A joint in the drive has its motor: the part takes "moved by nothing" away. */
export function withDriveRole(robot: Robot, joint: string, role: DriveRole | null, links: Links): Robot {
  if (!robot.drive) return robot;
  const { [joint]: _old, ...roles } = robot.drive.roles;
  const joints = role && robot.joints.some((j) => j.id === joint && j.passive) ? robot.joints.map((j) => (j.id === joint ? (({ passive: _passive, ...rest }) => rest)(j) : j)) : robot.joints;
  return refitted(robot, { ...robot, joints, drive: { ...robot.drive, roles: role ? { ...roles, [joint]: role } : roles } }, links);
}
