// The commands of Robot mode on the reference robots: what they make is held against what the robots have.
import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel } from '../geometry/kernel';
import type { Doc } from '../model/types';
import { jointInDesign, robotForward, sensorInDesign } from '../robot/model';
import { ROBOTS, mecanumRover, sixWheeledRover, trackedRover } from '../robot/fixtures';
import { emptyRobot } from '../robot/types';
import type { Robot } from '../robot/types';
import { RobotBench } from './robotBench';
import { robotReview } from './robotReview';
import type { Rig } from './types';

const quadruped = () => ROBOTS.find((r) => r.file === 'quadruped')!.make();

beforeAll(async () => void (await initKernel()));

/** A bench with a robot, or with its links alone. */
function benchOf(doc: Doc, robot: Robot = emptyRobot(), only: Rig['only'] = null): RobotBench {
  const b = new RobotBench();
  b.scene = only ? doc.scene.filter((n) => only.links.includes(n.id)) : doc.scene;
  b.around = only ? doc.scene.filter((n) => !only.links.includes(n.id)) : [];
  b.robot = robot;
  b.only = only;
  return b;
}
const idOf = (doc: Doc, name: string): string => doc.scene.find((n) => n.name === name)!.id;
async function does(b: RobotBench, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { ok, result } = await b.run(name, args);
  expect([name, ok, result]).toEqual([name, true, expect.anything()]);
  return result as Record<string, unknown>;
}
const fails = async (b: RobotBench, name: string, args: Record<string, unknown>): Promise<string> => {
  const before = b.robot;
  const { ok, result } = await b.run(name, args);
  expect(ok).toBe(false);
  expect(b.robot).toBe(before);
  return (result as { error: string }).error;
};

describe('a rover from its links alone', () => {
  const doc = sixWheeledRover();
  const wheels = doc.scene.filter((n) => n.name.startsWith('Wheel'));
  const body = idOf(doc, 'Body');

  async function joined(): Promise<RobotBench> {
    const b = benchOf(doc);
    for (const w of wheels) await does(b, 'add_joint', { parent: body, child: w.id, type: 'continuous', axis: [1, 0, 0], at_middle_of: w.id, motor: '37d-70' });
    return b;
  }

  it('joins wheels on their axles, and makes what they hang from the base', async () => {
    const b = await joined();
    expect(b.robot.root).toBe(body);
    expect(b.robot.joints).toHaveLength(6);
    for (const j of b.robot.joints) {
      const wheel = wheels.find((w) => w.id === j.child)!;
      const { origin, axis } = jointInDesign(j, wheel);
      origin.forEach((v, i) => expect(v).toBeCloseTo(wheel.pos[i], 4));
      [1, 0, 0].forEach((v, i) => expect(axis[i]).toBeCloseTo(v, 4));
      expect(j).toMatchObject({ motor: '37d-70', effort: 2.6, velocity: 900 });
    }
  });

  it('sets the drive, and tells which way the robot faces by it', async () => {
    const b = await joined();
    const roles = b.robot.joints.map((j) => ({ joint: j.id, role: wheels.find((w) => w.id === j.child)!.pos[0] < 0 ? 'left' : 'right' }));
    expect(await fails(b, 'set_robot', { roles })).toContain('give its kind');
    await does(b, 'set_robot', { drive: 'differential', roles });
    expect(robotForward(b.robot, new Map(doc.scene.map((n) => [n.id, n])))).toEqual([0, 1, 0]);
    expect((await does(b, 'check_robot', {})).problems).toEqual([]);
    const { facts } = robotReview(b, emptyRobot());
    // About +x the top of a wheel goes to -y: backward, for a robot that faces +y.
    expect(facts.filter((f) => /backward \(the exports turn/.test(f)).length).toBe(6);
    expect(facts.join('\n')).toContain('7 of 7 links are joined to the base');
    expect(facts.join('\n')).not.toContain('away from the axis');
  });

  it('tells of a wheel hung about the wrong axis, or off its axle', async () => {
    const b = benchOf(doc);
    await does(b, 'add_joint', { parent: body, child: wheels[0].id, type: 'continuous', axis: [0, 0, 1], at: [wheels[0].pos[0], wheels[0].pos[1] + 20, 50] });
    const facts = robotReview(b, emptyRobot()).facts.join('\n');
    expect(facts).toContain('90° away from the axis');
    expect(facts).toContain('20 mm off the axis');
    expect(facts).toContain('runs into');
  });

  it('leaves nothing of a command that failed', async () => {
    const b = await joined();
    const [first] = b.robot.joints;
    expect(await fails(b, 'add_joint', { parent: body, child: wheels[0].id, type: 'fixed' })).toContain('joined already');
    expect(await fails(b, 'add_joint', { parent: wheels[0].id, child: body, type: 'fixed' })).toMatch(/joined already|base link/);
    expect(await fails(b, 'change_joints', { ids: [first.id, 'none'], upper: 20 })).toContain('there is no joint');
    expect(await fails(b, 'change_joints', { ids: [first.id], type: 'prismatic' })).toContain('needs lower and upper');
    expect(await fails(b, 'change_joints', { ids: [first.id], motor: 'warp' })).toContain('motor is one of');
    expect(await fails(b, 'change_joints', { ids: [first.id], type: 'fixed', motor: 'sg90' })).toContain('has no motor');
    expect(await fails(b, 'remove', { ids: [body] })).toContain('cannot be removed');
    expect(await fails(b, 'add_shape', { shape: 'box', size: [1, 1, 1] })).toContain('no command "add_shape" in Robot mode');
  });

  it('takes what is said twice: the figures of a motor with its name, the way a drive faces already', async () => {
    const b = await joined();
    const { id } = b.robot.joints[0];
    await does(b, 'change_joints', { ids: [id], motor: 'mg996r', effort: 0.92, velocity: 350 });
    expect(b.robot.joints[0]).toMatchObject({ motor: 'mg996r', effort: 0.92, velocity: 350 });
    await does(b, 'change_joints', { ids: [id], motor: 'mg996r', effort: 1.5 });
    expect(b.robot.joints[0].motor).toBeUndefined();
    expect(b.robot.joints[0]).toMatchObject({ effort: 1.5, velocity: 350 });
    const roles = b.robot.joints.map((j) => ({ joint: j.id, role: wheels.find((w) => w.id === j.child)!.pos[0] < 0 ? 'left' : 'right' }));
    await does(b, 'set_robot', { drive: 'differential', roles, faces: '+y' });
    expect(await fails(b, 'set_robot', { faces: '-y' })).toContain('by their roles that is another');
  });

  it('tells links that meet at their hinge from those that run into others', async () => {
    const { scene } = quadruped();
    const b = benchOf({ ...doc, scene });
    const [upper, lower] = ['Upper leg front left', 'Lower leg front left'].map((name) => scene.find((n) => n.name === name)!);
    const made = (await does(b, 'add_joint', { parent: upper.id, child: lower.id, type: 'revolute', axis: [0, 1, 0], at: [upper.pos[0], upper.pos[1], 100], lower: -60, upper: 60 })).joint as { id: string };
    const tried = await does(b, 'try_joints', { positions: [{ joint: made.id, value: 30 }] });
    const facts = robotReview(b, emptyRobot()).facts.join('\n');
    expect(tried).toMatchObject({ runs_into: 'nothing it was clear of before', meet_at_their_hinge: { links: ['Upper leg front left and Lower leg front left'] } });
    expect(facts).toContain('These meet at their hinge as they turn: "Upper leg front left" and "Lower leg front left"');
    expect(facts).not.toContain('runs into');
  });

  it('says what links weigh and collide as', async () => {
    const b = await joined();
    await does(b, 'set_links', { ids: [body], grams: 900, middle_of_mass: [0, 10, 60], collides_as: 'box' });
    const changed = (await does(b, 'set_links', { ids: wheels.map((w) => w.id), material: 'rubber', collides_as: 'cylinder', friction: 1 })).changed as Record<string, unknown>[];
    expect(changed[0]).toMatchObject({ mass_from: 'rubber', collides_as: 'cylinder', friction: 1 });
    expect(b.describeLink(body)).toMatchObject({ grams: 900, middle_of_mass: [0, 10, 60], collides_as: 'box' });
    expect(b.robot.links.find((l) => l.node === body)!.mass).toMatchObject({ kind: 'measured', center: [0, 10, -20] });
    expect(await fails(b, 'set_links', { ids: [body], grams: 9, material: 'pla' })).toContain('not both');
  });

  it('points a sensor where it is told, and says when it looks into something', async () => {
    const b = await joined();
    const d = Math.SQRT1_2;
    const made = (await does(b, 'add_sensor', { link: body, kind: 'camera', at: [0, 260, 120], looks: [0, d, -d], settings: { hfov: 60 } })).sensor as { id: string };
    const sensor = b.robot.sensors.find((x) => x.id === made.id)!;
    const { origin, matrix } = sensorInDesign(sensor, doc.scene.find((n) => n.id === body)!);
    [0, 260, 120].forEach((v, i) => expect(origin[i]).toBeCloseTo(v, 4));
    [0, d, -d].forEach((v, i) => expect(matrix[i]).toBeCloseTo(v, 4));
    // Its top stays up.
    expect(matrix[8]).toBeGreaterThan(0.7);
    expect(sensor.camera).toMatchObject({ hfov: 60, width: 640 });
    expect(robotReview(b, { ...b.robot, sensors: [] }).facts.join('\n')).toContain('looks forward, 45° down');
    const before = b.robot;
    await does(b, 'change_sensor', { id: made.id, at: [0, 0, 80] });
    expect(robotReview(b, before).facts.join('\n')).toContain('is right in front of "camera"');
  });

  it('tries joints without changing the robot, and shows them', async () => {
    const b = await joined();
    const before = b.robot;
    const { moved } = (await does(b, 'try_joints', { positions: [{ joint: b.robot.joints[0].id, value: 90 }] })) as { moved: unknown[] };
    expect(moved).toHaveLength(1);
    expect(b.robot).toBe(before);
    expect(String.fromCharCode(...b.sight!.slice(1, 4))).toBe('PNG');
  });
});

it('changes nothing but what the user selected, and does not name the rest', async () => {
  const doc = sixWheeledRover();
  const robot = doc.robot!;
  const [one, two] = robot.joints;
  const only = { links: [one.child], joints: [], sensors: [] };
  const b = benchOf(doc, robot, only);
  const words = b.context();
  expect(words).toContain(one.id);
  for (const hidden of ['Body', two.id, two.name, 'lidar']) expect(words).not.toContain(hidden);
  await does(b, 'change_joints', { ids: [one.id], motor: 'sg90' });
  expect(await fails(b, 'change_joints', { ids: [two.id], motor: 'sg90' })).toContain('there is no joint');
  expect(await fails(b, 'set_links', { ids: [two.child], grams: 5 })).toContain('there is no link');
  expect(await fails(b, 'set_robot', { base: 'fixed' })).toContain('did not select');
  expect(await fails(b, 'set_robot', { drive: 'none' })).toContain('did not select');
  expect(b.robot.joints.filter((j, i) => JSON.stringify(j) !== JSON.stringify(robot.joints[i])).map((j) => j.id)).toEqual([one.id]);
  const facts = robotReview(b, robot).facts.join('\n');
  expect(facts).not.toContain('"Body"');
  expect(facts).toContain('a link that is not shown');

  // With the joint itself selected its links are shown, and are not for changing.
  const picked = benchOf(doc, robot, { links: [one.parent, one.child], joints: [one.id], sensors: [] });
  picked.only = { links: [], joints: [one.id], sensors: [] };
  await does(picked, 'change_joints', { ids: [one.id], motor: 'sg90' });
  expect(await fails(picked, 'set_links', { ids: [one.child], grams: 5 })).toContain('did not select that link');
});

it.each([['mecanum wheels', mecanumRover], ['tracks', () => trackedRover()]])('joins %s on their own axles', async (_, make) => {
  const doc = make();
  const b = benchOf(doc);
  const body = doc.robot!.root!;
  for (const was of doc.robot!.joints) {
    const track = doc.scene.find((n) => n.id === was.child)!.name.includes('rack');
    await does(b, 'add_joint', { parent: body, child: was.child, type: 'continuous', ...(track ? {} : { axis: [1, 0, 0], at_middle_of: was.child }) });
    const child = doc.scene.find((n) => n.id === was.child)!;
    const [is, had] = [b.robot.joints.find((j) => j.child === was.child)!, was].map((j) => jointInDesign(j, child));
    is.origin.forEach((v, i) => i && expect(v).toBeCloseTo(had.origin[i], 2));
    expect(Math.abs(is.axis[0])).toBeCloseTo(1, 4);
  }
  await does(b, 'set_robot', { drive: doc.robot!.drive!.kind, roles: b.robot.joints.map((j) => ({ joint: j.id, role: doc.robot!.drive!.roles[doc.robot!.joints.find((w) => w.child === j.child)!.id] })) });
  expect((await does(b, 'check_robot', {})).problems).toEqual([]);
});
