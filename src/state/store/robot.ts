// Robot mode: links, joints and sensors over the design's objects, the
// drive, trying a pose, and the export of the robot description.
import { viewing } from '../../viewing';
import { zipSync } from 'fflate';
import { mark, plural, tr } from '../../i18n';
import { zipTime } from '../../io/format';
import { eulerOf, originOf, tidyVec } from '../../model/math';
import type { Mat } from '../../model/math';
import { newId } from '../../model/ops';
import type { Doc, SceneNode, Vec3 } from '../../model/types';
import * as platform from '../../platform';
import { tell } from '../../ui/ask';
import { geometry } from '../geometry';
import { narrowWindow } from '../persist';
import { checkRobot, gathered } from '../../robot/check';
import { buildIsaacStage, buildMjcfModel, buildRobotPackage, buildSdfModel, exportSummary, EXPORT_FORMATS, packageName } from '../../robot/export';
import type { ExportFormat } from '../../robot/export';
import { EXACT_FIT, fitFollowers, solvePose } from '../../robot/kinematics';
import { jointBetween, jointInChild, jointInDesign as jointInDesignOf, linkNodes, linkOf, meetingPoint, motorsOnLoopJoints, openLoops, piecesOf, robotOf, sensorInDesign, sensorInLink, spanningTree, wholeRobot, withMotors } from '../../robot/model';
import { withMecanumWheel } from '../../robot/replaceWheel';
import { trackAxle, trackOf } from '../../robot/tracks';
import { snapPointsOf } from '../../robot/snaps';
import type { SnapPoint } from '../../viewer/Viewer';
import { fitted, isFitted, jointFit, refitDamping } from '../../robot/defaults';
import { AS_JOINT, FITTED, motorFigures, motorForPart, motorOf } from '../../robot/motors';
import { massOf } from '../../robot/inertia';
import { DRIVE_KINDS, defaultJoint, defaultSensor, SENSOR_KINDS } from '../../robot/types';
import type { DriveKind, DriveRole, Robot, RobotJoint, RobotLink, RobotSensor, SensorKind } from '../../robot/types';
import { massProps } from '../massProps';
import { sim } from '../sim';
import { setPrefs, commit, endMerge, endWork, fail, getState, notify, previewingAlign, record, set, startWork } from './core';
import type { EditorState } from './core';
import { cancelPlacing } from './placing';
import { cancelMate } from './parts';
import { refreshAlignBounds, stopAligning } from './tools';
import { exportName, reportSaved } from './exporting';
import { inUnit, lengthText } from '../../units';

// --- robot mode ---------------------------------------------------------------

/** The panels turn to links and joints; whatever was being carried or lined up is let go of. */
export function enterRobotMode(): void {
  if (viewing()) return;
  if (getState().mating) cancelMate();
  if (getState().aligning) stopAligning();
  cancelPlacing();
  set({ robot: true, joint: null, bin: false, selection: [] });
}

export function leaveRobotMode(): void {
  if (getState().aligning) stopAligning();
  cancelLoopMotors();
  set({ robot: false, checks: false, joint: null, sensor: null, jointPick: null, pose: null });
}
export const toggleRobotMode = (): void => (getState().robot ? leaveRobotMode() : enterRobotMode());

/** Opens the list of what the checks found, or puts it away. On a narrow window the left panel lies over the plate, so it makes way. */
export function showChecks(open: boolean): void {
  set({ checks: open });
  if (open && narrowWindow() && getState().prefs.leftPanel) setPrefs({ leftPanel: false });
}

export function selectJoint(id: string | null): void {
  if (getState().aligning) stopAligning();
  set(id ? { joint: id, sensor: null, selection: [], jointPick: null, pose: null } : { joint: null, jointPick: null, pose: null });
}

/** Picks these joints together; one or none is picked as ever. */
export function selectJoints(ids: string[]): void {
  if (ids.length < 2) return selectJoint(ids[0] ?? null);
  if (getState().aligning) stopAligning();
  set({ joints: ids, joint: null, sensor: null, selection: [], jointPick: null, pose: null });
}

/** Adds a joint to those picked, or takes it out. */
export function toggleJoint(id: string): void {
  const { joint, joints } = getState();
  const picked = joints.length ? joints : joint ? [joint] : [];
  selectJoints(picked.includes(id) ? picked.filter((j) => j !== id) : [...picked, id]);
}

export function selectSensor(id: string | null): void {
  if (getState().aligning) stopAligning();
  set(id ? { sensor: id, joint: null, selection: [], jointPick: null, pose: null } : { sensor: null, jointPick: null });
}

// --- the motors of a loop -------------------------------------------------------

/** What waits on the open question of the loops' motors. */
let settleLoopMotors: ((answered: boolean) => void) | null = null;

/**
 * Before an export or a test drive: where the joints round a loop all still have a motor, asks which of them
 * do, on the plate, and makes the rest passive. Resolves once no loop is left without its answer: at once for a
 * robot with none, false if the user backed out.
 */
function askLoopMotors(): Promise<boolean> {
  const doc = getState().doc;
  const open = openLoops(robotOf(doc), linkNodes(doc.scene).map((n) => n.id));
  if (open.length === 0) return Promise.resolve(true);
  cancelLoopMotors();
  if (getState().aligning) stopAligning();
  set({ loopMotors: { joints: [...new Set(open.flat().map((j) => j.id))], motors: [] }, selection: [], joint: null, sensor: null, jointPick: null, pose: null });
  return new Promise((resolve) => {
    settleLoopMotors = resolve;
  });
}

/** Picks a joint of the open loops as one with a motor, or lets it go again. */
export function toggleLoopMotor(id: string): void {
  const asked = getState().loopMotors;
  if (!asked || !asked.joints.includes(id)) return;
  set({ loopMotors: { ...asked, motors: asked.motors.includes(id) ? asked.motors.filter((m) => m !== id) : [...asked.motors, id] } });
}

/**
 * Why the joints picked so far cannot be the answer, or null when they can: none is picked, a loop would have a
 * motor on every joint, or a picked joint is where a loop has to close. `names` is told of that last.
 */
export function loopMotorsFault(s: EditorState = getState()): { kind: 'none' | 'all' } | { kind: 'closes'; name: string } | null {
  const asked = s.loopMotors;
  if (!asked) return null;
  if (asked.motors.length === 0) return { kind: 'none' };
  const links = linkNodes(s.doc.scene).map((n) => n.id);
  const robot = robotOf(s.doc);
  if (openLoops(robot, links).some((loop) => loop.every((j) => asked.motors.includes(j.id)))) return { kind: 'all' };
  const stuck = motorsOnLoopJoints(withMotors(robot, asked.joints, asked.motors), links, asked.joints)[0];
  return stuck ? { kind: 'closes', name: stuck.name } : null;
}

/**
 * Takes the picked joints as the motors: every other joint round the loops becomes passive, as one undoable step.
 * With `none`, no motor moves the loops at all (a suspension, a linkage something else pushes): every joint round
 * them becomes passive, whatever was picked.
 */
export function confirmLoopMotors(none = false): void {
  const asked = getState().loopMotors;
  if (!asked || (!none && loopMotorsFault())) return;
  // Let go of first: the box closing must not be taken for backing out.
  const settle = settleLoopMotors;
  settleLoopMotors = null;
  set({ loopMotors: null });
  editRobot((r) => refitted(r, withMotors(r, asked.joints, none ? [] : asked.motors)));
  settle?.(true);
}

/** Drops the question; what waited on it does not go ahead. */
export function cancelLoopMotors(): void {
  if (getState().loopMotors) set({ loopMotors: null });
  const settle = settleLoopMotors;
  settleLoopMotors = null;
  settle?.(false);
}

/** Starts the test drive, once any loop has its motors. */
export async function testDrive(): Promise<void> {
  if (!(await askLoopMotors())) return;
  // The list of checks makes way for the robot, and on a tablet for the pad that turns it.
  set({ checks: false });
  await sim.start(getState().doc);
}

/** Replaces the robot as one undoable step, like `commit` does the scene. A pose was for the robot as it was. */
function commitRobot(robot: Robot, merge?: string): void {
  record(merge);
  set({ doc: { ...getState().doc, robot }, pose: null });
  // The dots know what is left to line up; not while one is only being looked at.
  if (getState().aligning && !previewingAlign()) refreshAlignBounds();
}

/** The link whose points and round shapes are on offer: the picked joint's child or parent, or the picked sensor's. */
export function jointPickLink(s: EditorState = getState()): SceneNode | null {
  if (!s.jointPick) return null;
  const sensor = s.sensor ? s.doc.robot?.sensors.find((x) => x.id === s.sensor) : undefined;
  const joint = !s.sensor && s.joint ? s.doc.robot?.joints.find((j) => j.id === s.joint) : undefined;
  const id = sensor?.link ?? (s.jointPick === 'parent' ? joint?.parent : joint?.child);
  return s.doc.scene.find((n) => n.id === id) ?? null;
}

/**
 * The picked joint or sensor is placed by a click on one of these: the
 * corners, edge middles, face centers and axis ends of the joint's two links,
 * or of the sensor's one.
 */
export function jointSnaps(s: EditorState = getState()): SnapPoint[] {
  const link = jointPickLink(s);
  return link ? snapPointsOf(link) : [];
}

/** Shows the snap points of one of the picked joint's links (or the picked sensor's link) to click on. */
export const startJointPick = (side: 'child' | 'parent' = 'child'): void => set({ jointPick: getState().joint || getState().sensor ? side : null, pose: null });
export const stopJointPick = (): void => set({ jointPick: null });

/** Puts the picked joint (or sensor) on a snap point; a point that carries an axis (the end of a cylinder) gives a joint that axis too, pointing the way it did. */
export function pickJointSnap(point: SnapPoint): void {
  if (getState().sensor) {
    const sensor = robotOf(getState().doc).sensors.find((x) => x.id === getState().sensor);
    const link = sensor && getState().doc.scene.find((n) => n.id === sensor.link);
    if (sensor && link) placeSensor(sensor.id, point.at, sensorInDesign(sensor, link).matrix);
    set({ jointPick: null });
    return;
  }
  const joint = getState().joint && robotOf(getState().doc).joints.find((j) => j.id === getState().joint);
  const child = joint && getState().doc.scene.find((n) => n.id === joint.child);
  if (!joint || !child) return;
  const placed = jointInDesignOf(joint, child);
  const axis = point.axis ?? placed.axis;
  const back = axis[0] * placed.axis[0] + axis[1] * placed.axis[1] + axis[2] * placed.axis[2] < -1e-6;
  placeJoint(joint.id, point.at, back ? [-axis[0], -axis[1], -axis[2]] : axis);
  set({ jointPick: null });
}

// --- sensors, drive and control ---------------------------------------------------

const sensorName = (robot: Robot, base: string): string => {
  let name = base;
  for (let n = 2; robot.sensors.some((x) => x.name === name); n++) name = `${base}_${n}`;
  return name;
};

/** Fixes a sensor to a link at the link's center, looking along the design's +X, and picks it. */
export function addSensor(link: string, kind: SensorKind): string | null {
  const node = getState().doc.scene.find((n) => n.id === link);
  if (!node) return null;
  const id = newId();
  const base = SENSOR_KINDS.find((k) => k.id === kind)?.name.toLowerCase().replace(/\s+/g, '_') ?? kind;
  // A touch sensor starts at the link's lowest point, where a foot meets the floor; the others at its middle.
  const bounds = geometry.bounds(node);
  const at: Vec3 = kind === 'touch' ? [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, bounds.min[2]] : node.pos;
  const local = sensorInLink(at, [0, 0, 0], node);
  editRobot((r) => ({ ...r, sensors: [...r.sensors, { ...defaultSensor(id, sensorName(r, base), kind, link, tidyVec(local.origin)), rot: tidyVec(local.rot) }] }));
  selectSensor(id);
  return id;
}

export function updateSensor(id: string, patch: Partial<Omit<RobotSensor, 'id'>>, merge?: string): void {
  editRobot((r) => ({ ...r, sensors: r.sensors.map((x) => (x.id === id ? { ...x, ...patch } : x)) }), merge);
}

/** Puts the sensor at a place in the design, turned as `matrix` says there (it is kept in its link's frame). */
export function placeSensor(id: string, origin: Vec3, matrix: Mat, merge?: string): void {
  const sensor = robotOf(getState().doc).sensors.find((x) => x.id === id);
  const link = sensor && getState().doc.scene.find((n) => n.id === sensor.link);
  if (!sensor || !link) return;
  const local = sensorInLink(origin, eulerOf(matrix), link);
  updateSensor(id, { origin: tidyVec(local.origin), rot: tidyVec(local.rot) }, merge);
}

export function deleteSensor(id: string): void {
  editRobot((r) => ({ ...r, sensors: r.sensors.filter((x) => x.id !== id) }));
  if (getState().sensor === id) set({ sensor: null });
}

/** Sets which wheel joints the differential drive turns on each side; nothing on either side removes the drive. */
/** Picks how the robot drives, or none; the roles that fit the new kind are kept. */
export function setDriveKind(kind: DriveKind | null): void {
  editRobot((r) => {
    const { drive: old, ...rest } = r;
    const def = DRIVE_KINDS.find((k) => k.id === kind);
    if (!def) return rest;
    const roles = Object.fromEntries(Object.entries(old?.roles ?? {}).filter(([, role]) => def.roles.some((x) => x.id === role)));
    return { ...rest, drive: { kind: def.id, roles } };
  });
}

/** Gives a joint its part in the drive, or none. A joint in the drive has its motor: the part takes "moved by nothing" away. */
export function setDriveRole(joint: string, role: DriveRole | null): void {
  editRobot((r) => {
    if (!r.drive) return r;
    const { [joint]: _old, ...roles } = r.drive.roles;
    const joints = role && r.joints.some((j) => j.id === joint && j.passive) ? r.joints.map((j) => (j.id === joint ? (({ passive: _passive, ...rest }) => rest)(j) : j)) : r.joints;
    return refitted(r, { ...r, joints, drive: { ...r.drive, roles: role ? { ...roles, [joint]: role } : roles } });
  });
}

export const setControl = (control: boolean): void => editRobot((r) => ({ ...r, control }));
/** Which way a robot with no drive faces: along ±X or ±Y of the design. */
export const setFaces = (faces: Vec3): void => editRobot((r) => ({ ...r, faces }));

export const setScripts = (scripts: boolean): void => editRobot((r) => ({ ...r, scripts }));

/**
 * Moves the picked joint to `value` for a look, every other free joint going
 * where the loops close; null puts the robot back. The design is not touched.
 */
export function setPose(value: number | null): void {
  const joint = getState().joint;
  if (value === null || !joint) return void set({ pose: null });
  const pose = getState().pose;
  const start = pose?.joint === joint ? pose.solved.values : undefined;
  const solved = solvePose(robotOf(getState().doc), getState().doc.scene, new Map([[joint, value]]), start);
  set({ pose: { joint, value, solved } });
}

/**
 * Finds how the passive joints of a linkage follow the picked one, by
 * sweeping it over its range with the loops closed, and writes that as each
 * one's mimic: exact for a parallelogram, a fit with a reported error else.
 */
export function fitJointFollowers(id: string): void {
  const robot = robotOf(getState().doc);
  const fits = fitFollowers(robot, getState().doc.scene, id);
  const fitted = [...fits].filter(([, fit]) => fit.closed);
  if (fitted.length === 0) {
    notify(fits.size ? tr('The linkage does not close over the whole range of this joint; narrow its limits and try again.') : tr('No other joint moves with this one.'), 'error');
    return;
  }
  editRobot((r) => ({ ...r, joints: r.joints.map((j) => (fits.has(j.id) && fits.get(j.id)!.closed ? { ...j, mimic: { joint: id, multiplier: fits.get(j.id)!.multiplier, offset: fits.get(j.id)!.offset } } : j)) }));
  const worst = Math.max(...fitted.map(([, fit]) => fit.error));
  const names = fitted.map(([jid]) => robot.joints.find((j) => j.id === jid)?.name ?? jid).join(', ');
  notify(
    worst < EXACT_FIT
      ? plural(fitted.length, '{names} now follows this joint exactly.', '{names} now follow this joint exactly.', { names })
      : plural(fitted.length, '{names} now follows this joint, off by up to {error} over the range (a line cannot do better).', '{names} now follow this joint, off by up to {error} over the range (a line cannot do better).', { names, error: worst.toFixed(1) }),
    'ok',
  );
}

/** Changes the robot, with whatever of it waits inside groups. */
const editRobot = (change: (robot: Robot) => Robot, merge?: string): void => commitRobot(change(wholeRobot(getState().doc)), merge);

export function setRobotRoot(node: string | null): void {
  editRobot((r) => ({ ...r, root: node }));
}

export type LinkPatch = Partial<Omit<RobotLink, 'node'>>;

export const updateLink = (node: string, patch: LinkPatch, merge?: string): void => updateLinks(new Map([[node, patch]]), merge);

/** Changes the settings of several links as one step, each by its own patch. */
export function updateLinks(patches: Map<string, LinkPatch>, merge?: string): void {
  const { scene } = getState().doc;
  editRobot((r) => ({ ...r, links: [...r.links.filter((l) => !patches.has(l.node)), ...[...patches].map(([node, patch]) => ({ ...linkOf(r, node, scene.find((n) => n.id === node)), ...patch }))] }), merge);
}

/**
 * Makes the link's object a Mecanum wheel part where it stands, as one step: what the checks offer for a wheel of
 * a mecanum drive that is not one. What is picked stays picked: the checks stay in view for the next wheel.
 * A wheel that had to be made wider says so.
 */
export function replaceWithMecanum(link: string): void {
  const { doc } = getState();
  const next = doc.robot && withMecanumWheel(doc.scene, doc.robot, link);
  if (!next) return;
  commit(next.scene, { robot: () => next.robot });
  if (next.widened) {
    const { units } = getState().prefs;
    const name = next.scene.find((n) => n.id === link)?.name ?? '';
    notify(tr('{name} is {now} wide, up from {was}: its rollers need the room.', { name, now: lengthText(next.widened.now, units, 1), was: lengthText(next.widened.was, units, 1) }));
  }
}

const jointName = (robot: Robot, base: string): string => {
  let name = base;
  for (let n = 2; robot.joints.some((j) => j.name === name); n++) name = `${base} ${n}`;
  return name;
};

/**
 * Hangs `child` from `parent` by a new joint, and picks it. The joint starts
 * where the two meet (the middle of where their boxes overlap, or of the gap
 * between them: a wheel's hub on its axle, the end of an arm segment against
 * the last), or, for a child whose file had its own origin, at that origin,
 * which is where a link's mesh is measured from. Its axis is along the child's Z. A Track part is hung by its
 * motor: a continuous joint on its sprocket's axle.
 */
export function addJoint(parent: string, child: string): string | null {
  const childNode = getState().doc.scene.find((n) => n.id === child);
  const parentNode = getState().doc.scene.find((n) => n.id === parent);
  if (!childNode || !parentNode || parent === child) return null;
  // Joined already: that joint is the one to work on.
  const there = jointBetween(robotOf(getState().doc), parent, child);
  if (there) {
    selectJoint(there.id);
    return there.id;
  }
  const track = trackOf(childNode);
  const axle = typeof track === 'string' ? null : jointInChild(trackAxle(track).origin, trackAxle(track).axis, childNode);
  const origin = axle?.origin ?? jointInChild(originOf(childNode) ?? meetingPoint(geometry.bounds(parentNode), geometry.bounds(childNode)), [0, 0, 1], childNode).origin;
  const id = newId();
  // A mount from the parts library on either side says which motor turns the joint.
  const motor = motorForPart(parentNode) ?? motorForPart(childNode);
  editRobot((r) => {
    const made: RobotJoint = { ...defaultJoint(id, jointName(r, `${childNode.name} joint`), parent, child, tidyVec(origin)), ...(axle ? { type: 'continuous', axis: tidyVec(axle.axis) } : {}) };
    return { ...r, root: robotOf(getState().doc).root ? r.root : parent, joints: [...r.joints, { ...made, ...jointFit(r, linkNodes(getState().doc.scene), made, (n) => weighed(r, n)), ...(motor ? motorFigures(motor) : {}) }] };
  });
  selectJoint(id);
  return id;
}

/** The link's mass in grams as the kernel has weighed it, or null before it has. */
function weighed(robot: Robot, node: SceneNode): number | null {
  const p = massProps.known([node]).get(node.id);
  return p ? massOf(linkOf(robot, node.id).mass, p) : null;
}

/** `robot` with the figures the app fitted fitted to it as it is now: what the panels show and the exports write. */
const fittedNow = (robot: Robot): Robot => fitted(robot, linkNodes(getState().doc.scene), (n) => weighed(robot, n));

/** `after` with the damping of the joints that lost or gained their motor fitted to what they are now. */
const refitted = (before: Robot, after: Robot): Robot => refitDamping(before, after, linkNodes(getState().doc.scene), (n) => weighed(after, n));

export const setBase = (base: Robot['base']): void => editRobot((r) => ({ ...r, base }));

export type JointPatch = Partial<Omit<RobotJoint, 'id'>>;

export const updateJoint = (id: string, patch: JointPatch, merge?: string): void => updateJoints([id], patch, merge);

/** The same change to several joints as one step; with a function, each joint's own. */
export function updateJoints(ids: string[], patch: JointPatch | ((joint: RobotJoint) => JointPatch), merge?: string): void {
  editRobot((r) => {
    let passive = false;
    // What is typed is typed over what is shown: the fit as it is now.
    const shown = new Map(fittedNow(r).joints.map((j) => [j.id, j]));
    const joints = r.joints.map((was) => {
      if (!ids.includes(was.id)) return was;
      const j = shown.get(was.id)!;
      const p = typeof patch === 'function' ? patch(j) : patch;
      if ('passive' in p && !('damping' in p)) passive = true;
      // An effort, speed or damping typed by hand makes the motor custom again.
      const byHand = ('effort' in p || 'velocity' in p || 'damping' in p) && !('motor' in p);
      const next = { ...j, ...p, ...(byHand ? { motor: undefined } : {}) };
      // A fit is for one type of joint: a new type is fitted anew. A fixed joint keeps its figures for when it moves again.
      if (p.type && p.type !== j.type && !byHand && p.type !== 'fixed' && (['revolute', 'continuous', 'prismatic'] as const).some((type) => isFitted({ ...j, type }))) return { ...next, ...jointFit({ ...r, joints: r.joints.map((o) => (o.id === j.id ? next : o)) }, linkNodes(getState().doc.scene), next, (n) => weighed(r, n)) };
      return next;
    });
    const next = { ...r, joints };
    return passive ? refitted(r, next) : next;
  }, merge);
}

export const setJointMotor = (id: string, motor: string): void => setJointMotors([id], motor);

/** Gives the joints a motor from the table, and its figures; the figures of another joint (`joint:<id>`); or figures fitted to the robot (`FITTED`). */
export function setJointMotors(ids: string[], motor: string): void {
  if (motor.startsWith(AS_JOINT)) {
    const from = robotOf(getState().doc).joints.find((j) => j.id === motor.slice(AS_JOINT.length));
    if (from) updateJoints(ids, { motor: from.motor, effort: from.effort, velocity: from.velocity, damping: from.damping });
    return;
  }
  if (motor === FITTED) {
    const nodes = linkNodes(getState().doc.scene);
    const robot = robotOf(getState().doc);
    updateJoints(ids, (j) => ({ motor: undefined, ...jointFit(robot, nodes, j, (n) => weighed(robot, n)) }));
    return;
  }
  const m = motorOf(motor);
  if (m) updateJoints(ids, motorFigures(m));
}

/** A joint put at a place and direction given in the design's coordinates, as it is kept: in the child's. */
function placedIn(joint: RobotJoint, origin: Vec3 | null, axis: Vec3): JointPatch {
  const child = getState().doc.scene.find((n) => n.id === joint.child);
  if (!child) return {};
  const local = jointInChild(origin ?? jointInDesignOf(joint, child).origin, axis, child);
  // One that only turns stays where it is, to the last digit.
  return { ...(origin ? { origin: tidyVec(local.origin) } : {}), axis: tidyVec(local.axis) };
}

/** Puts the joint at a place and direction given in the design's coordinates (it is kept in the child's). */
export const placeJoint = (id: string, origin: Vec3, axis: Vec3, merge?: string): void => updateJoints([id], (j) => placedIn(j, origin, axis), merge);

/** Turns each joint's axis to a direction given in the design's coordinates, where it is. */
export const setJointAxes = (ids: string[], axis: Vec3): void => updateJoints(ids, (j) => placedIn(j, null, axis));

/** Where the picked joint or sensor sits in the design (mm), as `doc` has it; null when none is picked or its link is gone. */
export function markerOriginIn(doc: Doc): Vec3 | null {
  const robot = robotOf(doc);
  if (getState().sensor) {
    const sensor = robot.sensors.find((x) => x.id === getState().sensor);
    const link = sensor && doc.scene.find((n) => n.id === sensor.link);
    return sensor && link ? sensorInDesign(sensor, link).origin : null;
  }
  const joint = getState().joint ? robot.joints.find((j) => j.id === getState().joint) : undefined;
  const child = joint && doc.scene.find((n) => n.id === joint.child);
  return joint && child ? jointInDesignOf(joint, child).origin : null;
}

/** The link the picked sensor sits on, or the one the picked joint hangs from. */
export function markerLink(): string | null {
  const robot = robotOf(getState().doc);
  if (getState().sensor) return robot.sensors.find((x) => x.id === getState().sensor)?.link ?? null;
  return robot.joints.find((j) => j.id === getState().joint)?.parent ?? null;
}

/** Puts the picked joint or sensor at `origin` (design mm), keeping the way it is turned or its axis. */
export function placeMarker(origin: Vec3, merge?: string): void {
  if (getState().sensor) {
    const sensor = robotOf(getState().doc).sensors.find((x) => x.id === getState().sensor);
    const link = sensor && getState().doc.scene.find((n) => n.id === sensor.link);
    if (sensor && link) placeSensor(sensor.id, origin, sensorInDesign(sensor, link).matrix, merge);
    return;
  }
  const joint = getState().joint && robotOf(getState().doc).joints.find((j) => j.id === getState().joint);
  const child = joint && getState().doc.scene.find((n) => n.id === joint.child);
  if (joint && child) placeJoint(joint.id, origin, jointInDesignOf(joint, child).axis, merge);
}

/** Moves the picked joint or sensor to `origin` (design mm) as a drag goes on; the steps of one drag undo together, and a drag that goes nowhere records nothing. */
export function dragMarker(origin: Vec3): void {
  const at = markerOriginIn(getState().doc);
  if (at && at.some((v, i) => Math.abs(v - origin[i]) >= 1e-6)) placeMarker(origin, 'marker-drag');
}

/** The drag is over: the next one is an undo step of its own. */
export function endMarkerDrag(): void {
  endMerge();
}

/** Hangs every link no chain of joints reaches from the base by a fixed joint to the base, where the two meet. One undo step. */
export function fixLooseLinks(): void {
  const robot = robotOf(getState().doc);
  const nodes = linkNodes(getState().doc.scene);
  const base = robot.root ? nodes.find((n) => n.id === robot.root) : undefined;
  if (!base) return;
  const { unreached } = spanningTree(robot, nodes.map((n) => n.id));
  const joints: RobotJoint[] = [];
  for (const id of unreached) {
    const child = nodes.find((n) => n.id === id);
    if (!child) continue;
    const meet = meetingPoint(geometry.bounds(base), geometry.bounds(child));
    const name = jointName({ ...robot, joints: [...wholeRobot(getState().doc).joints, ...joints] }, `${child.name} joint`);
    const made = { ...defaultJoint(newId(), name, base.id, id, tidyVec(jointInChild(meet, [0, 0, 1], child).origin)), type: 'fixed' as const };
    joints.push({ ...made, ...jointFit({ ...robot, joints: [...robot.joints, ...joints] }, nodes, made, (n) => weighed(robot, n)) });
  }
  if (joints.length === 0) return;
  editRobot((r) => ({ ...r, joints: [...r.joints, ...joints] }));
}

export const deleteJoint = (id: string): void => deleteJoints([id]);

/** Deletes the joints as one step; what followed one of them follows nothing. */
export function deleteJoints(ids: string[]): void {
  editRobot((r) => ({
    ...r,
    joints: r.joints.filter((j) => !ids.includes(j.id)).map((j) => (j.mimic && ids.includes(j.mimic.joint) ? (({ mimic: _m, ...rest }) => rest)(j) : j)),
  }));
  const { joint, joints } = getState();
  if (joint ? ids.includes(joint) : joints.length) selectJoints(joint ? [] : joints.filter((id) => !ids.includes(id)));
}

/**
 * Writes the robot as a ROS 2 package in a zip: URDF, meshes and launch files.
 * Stopped by any error the checks find; the overview lists them. False if
 * nothing was written.
 */
export async function exportRobot(format: ExportFormat = getState().prefs.robotFormat): Promise<boolean> {
  try {
    return await writeRobot(format);
  } catch (e) {
    fail(e);
    return false;
  }
}

async function writeRobot(format: ExportFormat): Promise<boolean> {
  // A loop whose joints all have a motor would be pulled apart in every simulator: which of them do is asked first.
  if (!(await askLoopMotors())) return false;
  const doc = getState().doc;
  const robot = robotOf(doc);
  const nodes = linkNodes(doc.scene);
  const stop = async (problems: ReturnType<typeof checkRobot>): Promise<boolean> => {
    const errors = problems.filter((p) => p.level === 'error');
    if (errors.length === 0) return false;
    set({ selection: [], joint: null, sensor: null });
    showChecks(true);
    await tell({ title: tr('Robot'), text: `${plural(errors.length, 'One problem stops the export.', '{n} problems stop the export.')} ${errors[0].text}`, actions: [mark('OK')] });
    return true;
  };
  const problems = checkRobot(doc, massProps.known(nodes), robot);
  if (await stop(problems)) return false;
  // What goes out and what the checks warn of, before anything is written. Ignored objects are said in the sentence, not listed.
  const unreached = new Set(spanningTree(robot, nodes.map((n) => n.id)).unreached);
  const lines = gathered(problems.filter((p) => !(p.link && unreached.has(p.link)))).map((p) => inUnit(p.text, getState().prefs.units));
  const label = EXPORT_FORMATS.find((f) => f.id === format)!.label;
  set({ selection: [], joint: null, sensor: null });
  if ((await tell({ title: tr('Export {format}', { format: label }), text: exportSummary(doc, format, robot), lines, actions: [mark('Export'), mark('Cancel')] })) !== 'Export') return false;
  const name = await exportName(packageName(doc.name), 'zip');
  if (!name) return false;
  startWork(tr('Exporting the robot…'));
  try {
    const worker = await geometry.prepare(nodes, doc.assets);
    const collisions = Object.fromEntries(nodes.map((n) => [n.id, linkOf(robot, n.id).collision]));
    const geo = await worker.robotGeometry(nodes, collisions, true, piecesOf(robot));
    // Checked again with every link weighed, in case some had not been when the first check ran.
    if (await stop(checkRobot(doc, new Map(geo.map((g) => [g.id, g.props])), robot))) return false;
    const build = format === 'sdf' ? buildSdfModel : format === 'mjcf' ? buildMjcfModel : format === 'usd' ? buildIsaacStage : buildRobotPackage;
    const pkg = build(doc, new Map(geo.map((g) => [g.id, g])), robot);
    for (const w of pkg.leftOut) notify(w, 'error');
    const bytes = zipSync(Object.fromEntries(pkg.files.map((f) => [`${pkg.name}/${f.name}`, f.bytes])), { level: 6, mtime: zipTime() });
    const where = await platform.saveAs(`${name}.zip`, [{ name: tr('Zip archive'), extensions: ['zip'] }], bytes, 'application/zip');
    if (!where) return false;
    await reportSaved([where.name], where.path ? where.path.slice(0, where.path.length - where.name.length).replace(/[\\/]$/, '') || where.path : tr('your downloads'), where.uri ? [where.uri] : [], 'application/zip');
    return true;
  } catch (e) {
    fail(e);
    return false;
  } finally {
    endWork();
  }
}
