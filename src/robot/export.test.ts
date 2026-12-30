import { beforeAll, describe, expect, it } from 'vitest';
import type { MainModule } from '@mujoco/mujoco';
import { crowned } from '../io/usd';
import { xmlTree } from '../io/xml';
import type { XmlElement } from '../io/xml';
import { emptyDoc } from '../model/file';
import { apply, rotation } from '../model/math';
import type { Doc, SceneNode } from '../model/types';
import { loadMujoco, Simulation } from '../sim/mujoco';
import type { LinkGeometry } from '../worker/protocol';
import { checkRobot, gathered } from './check';
import { buildIsaacStage, buildMjcfModel, buildRobotPackage, buildSdfModel, exportSummary, RIM_SECONDS } from './export';
import type { DriveSpec, RobotPackage } from './export';
import { meshProperties } from './inertia';
import { driveForward, jointInChild, jointInDesign, linkNodes, motorsOnLoopJoints, openLoops, spanningTree, withMotors } from './model';
import { motorFigures, motorOf } from './motors';
import { defaultJoint, defaultLink, defaultSensor, DRIVE_KINDS, SENSOR_KINDS } from './types';
import { palletizer, ROBOTS, sixWheeledRover } from './fixtures';
import type { Robot } from './types';

const text = (b: Uint8Array) => new TextDecoder().decode(b);

const node = (id: string, name: string, pos: [number, number, number], size: [number, number, number]): SceneNode => ({ id, name, type: 'shape', shape: 'box', params: {}, pos, rot: [0, 0, 0], size, hole: false, color: '#ff8800' });

/** A closed box mesh, placed, as the kernel would hand it over. */
function boxGeometry(n: SceneNode): LinkGeometry {
  const [w, d, h] = n.size;
  const [x, y, z] = [n.pos[0] - w / 2, n.pos[1] - d / 2, n.pos[2] - h / 2];
  const positions = new Float32Array([x, y, z, x + w, y, z, x + w, y + d, z, x, y + d, z, x, y, z + h, x + w, y, z + h, x + w, y + d, z + h, x, y + d, z + h]);
  // Turned as the object is, for the robots whose wheels are cylinders laid on their sides.
  if (n.rot.some((r) => r !== 0)) {
    const turn = rotation(n.rot);
    for (let i = 0; i < positions.length; i += 3) positions.set(apply(turn, [positions[i] - n.pos[0], positions[i + 1] - n.pos[1], positions[i + 2] - n.pos[2]]).map((v, k) => v + n.pos[k]), i);
  }
  const triangles = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
  const mesh = { positions, triangles };
  return { id: n.id, visual: [{ color: n.color, mesh }], collision: mesh, bounds: { min: [x, y, z], max: [x + w, y + d, z + h] }, props: { id: n.id, ...meshProperties(mesh), watertight: true, triangles: 12 } };
}

const body = node('body0001', 'Body', [0, 0, 10], [100, 60, 20]);
const wheel = node('whel0001', 'Left wheel', [0, 40, 10], [20, 8, 20]);
const arm = node('arm00001', 'Arm (upper)', [0, 0, 40], [10, 10, 40]);

function robot(): Robot {
  return {
    root: body.id,
    base: 'fixed',
    sensors: [],
    control: true,
    links: [{ ...defaultLink(wheel.id), mass: { kind: 'measured', grams: 50 }, collision: 'hull', friction: 1.2 }, { ...defaultLink(arm.id), collision: 'box' }],
    joints: [
      // In the child's frame: the wheel's axle 4 mm inboard of its center, the shoulder at the arm's lower end.
      { ...defaultJoint('j1', 'left wheel joint', body.id, wheel.id, [0, -4, 0]), type: 'continuous', axis: [0, 1, 0], effort: 2, velocity: 720, damping: 0.001 },
      { ...defaultJoint('j2', 'shoulder', body.id, arm.id, [0, 0, -20]), axis: [0, 1, 0], lower: -90, upper: 90 },
    ],
  };
}

function doc() {
  const d = emptyDoc();
  d.name = 'Test Rover';
  d.scene = [body, wheel, arm];
  d.robot = robot();
  return d;
}

const geometry = () => new Map([body, wheel, arm].map((n) => [n.id, boxGeometry(n)]));

describe('spanningTree', () => {
  it('walks from the base and tells loops and strays apart', () => {
    const r = robot();
    r.joints.push({ ...defaultJoint('j3', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    const tree = spanningTree(r, [body.id, wheel.id, arm.id, 'stray001']);
    expect(tree.order).toEqual([body.id, wheel.id, arm.id]);
    expect(tree.loops.map((j) => j.id)).toEqual(['j3']);
    expect(tree.unreached).toEqual(['stray001']);
  });

  it('lets a hinge close the loop where the joint that comes second is not one', () => {
    // The arm reaches the wheel by a slider after the body's hinge has: the wheel hangs from the slider, and the hinge closes the loop.
    const r = robot();
    r.joints.push({ ...defaultJoint('j3', 'slide', arm.id, wheel.id, [0, 0, 0]), type: 'prismatic' });
    const tree = spanningTree(r, [body.id, wheel.id, arm.id]);
    expect(tree.loops.map((j) => j.id)).toEqual(['j1']);
    expect(tree.parentJoint.get(wheel.id)?.id).toBe('j3');
    // Parents still come before children.
    expect(tree.order).toEqual([body.id, arm.id, wheel.id]);
    // Two joints that are not hinges cannot change places: the second closes the loop, and the checks stop the export.
    const stuck = robot();
    stuck.joints[0] = { ...stuck.joints[0], type: 'fixed' };
    stuck.joints.push({ ...defaultJoint('j3', 'slide', arm.id, wheel.id, [0, 0, 0]), type: 'prismatic' });
    expect(spanningTree(stuck, [body.id, wheel.id, arm.id]).loops.map((j) => j.id)).toEqual(['j3']);
    const d = doc();
    d.robot = stuck;
    const problems = checkRobot(d, new Map([...geometry()].map(([id, g]) => [id, g.props])));
    expect(problems.find((p) => p.joint === 'j3')).toMatchObject({ level: 'error', text: expect.stringMatching(/closes a loop as a prismatic joint/) });
  });
});

describe('exportSummary', () => {
  it('says what goes out and that the rest is ignored', () => {
    const d = doc();
    expect(exportSummary(d, 'urdf')).toBe('Writes "Test Rover" (ROS 2 package): the base Body and everything joined to it.');
    d.scene.push(node('stray001', 'Spare bracket', [50, 50, 5], [10, 10, 10]));
    expect(exportSummary(d, 'mjcf')).toBe('Writes "Test Rover" (MuJoCo model): the base Body and everything joined to it. One object is not joined to the base and will be ignored.');
    d.scene.push(node('stray002', 'Other bracket', [70, 50, 5], [10, 10, 10]));
    expect(exportSummary(d, 'sdf')).toMatch(/2 objects are not joined to the base and will be ignored\.$/);
  });
});

describe('a joint in the child frame', () => {
  it('turns and moves with the child, and comes back', () => {
    const child = node('c', 'Child', [10, 20, 30], [10, 10, 10]);
    child.rot = [0, 0, 90];
    const placed = jointInDesign({ ...defaultJoint('j', 'j', 'p', 'c', [5, 0, 0]), axis: [1, 0, 0] }, child);
    expect(placed.origin.map((v) => +v.toFixed(6))).toEqual([10, 25, 30]);
    expect(placed.axis.map((v) => +v.toFixed(6))).toEqual([0, 1, 0]);
    const back = jointInChild(placed.origin, placed.axis, child);
    expect(back.origin.map((v) => +v.toFixed(6))).toEqual([5, 0, 0]);
    expect(back.axis.map((v) => +v.toFixed(6))).toEqual([1, 0, 0]);
  });
});

describe('checkRobot', () => {
  it('passes a sound robot and faults a broken one', () => {
    const d = doc();
    const props = new Map([...geometry()].map(([id, g]) => [id, g.props]));
    expect(checkRobot(d, props)).toEqual([]);
    // Figures that only look odd are not faulted: an effort and damping far beyond what the shoulder's sides ask for.
    d.robot!.joints[1].effort = 1000;
    d.robot!.joints[1].damping = 100;
    expect(checkRobot(d, props)).toEqual([]);
    d.robot!.root = null;
    d.robot!.joints[1].lower = 100;
    d.robot!.links[0].mass = { kind: 'measured', grams: 0 };
    // Three errors and nothing else: a weightless wheel is a fault, a motor too strong for it is not.
    const problems = checkRobot(d, props);
    expect(problems.map((p) => p.level)).toEqual(['error', 'error', 'error']);
    expect(problems[0].text).toMatch(/base link/);
    expect(problems[1].joint).toBe('j2');
    expect(problems[2].link).toBe(wheel.id);
  });

  it('warns only when the camera near plane clips the floor; a lidar that reads the floor is reading what is there', () => {
    const d = doc();
    const props = new Map([...geometry()].map(([id, g]) => [id, g.props]));
    // The body spans z 0–20, so a lidar at its top is 20 mm up for a 12 m sweep, and tipped 10° it meets the floor 115 mm out: both read the floor, neither is a fault.
    d.robot!.sensors = [{ ...defaultSensor('s1', 'scanner', 'lidar', body.id, [0, 0, 10]) }];
    expect(checkRobot(d, props)).toEqual([]);
    d.robot!.sensors[0].rot = [0, 10, 0];
    expect(checkRobot(d, props)).toEqual([]);
    // A level camera 20 mm up sees the floor 32 mm deep at the bottom of its picture: inside the 50 mm near plane. Looking up, or a 20 mm near plane, clears it.
    d.robot!.sensors = [{ ...defaultSensor('s2', 'cam', 'camera', body.id, [50, 0, 10]) }];
    const told = checkRobot(d, props);
    expect(told.map((p) => [p.level, p.sensor])).toEqual([['warning', 's2']]);
    expect(told[0].text).toMatch(/the floor is 32 mm away at the picture's edge, inside the 50 mm near clip/);
    d.robot!.sensors[0].rot = [0, -40, 0];
    expect(checkRobot(d, props)).toEqual([]);
    d.robot!.sensors[0].rot = [0, 0, 0];
    d.robot!.sensors[0].camera = { ...d.robot!.sensors[0].camera, near: 20 };
    expect(checkRobot(d, props)).toEqual([]);
  });

  it('never throws, whatever becomes of an object the robot names', () => {
    for (const { make } of ROBOTS) {
      const count = make().scene.length;
      for (let i = 0; i < count; i++) {
        for (const fate of ['hidden', 'hole', 'gone'] as const) {
          for (const kind of DRIVE_KINDS) {
            const d = make();
            const r = d.robot!;
            const lost = d.scene[i];
            // Everything that can point at an object points at this one: a sensor of every kind on it, and its joints in the drive, as wheels and as steering.
            r.sensors.push(...SENSOR_KINDS.map((k) => defaultSensor(`on-${k.id}`, `${k.name} on it`, k.id, lost.id, [0, 0, 0])));
            const joined = r.joints.filter((j) => j.child === lost.id || j.parent === lost.id);
            r.drive = { kind: kind.id, roles: { ...r.drive?.roles, ...Object.fromEntries(joined.map((j, n) => [j.id, kind.roles[n % kind.roles.length].id])) } };
            const props = new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n).props]));
            d.scene = fate === 'gone' ? d.scene.filter((n) => n !== lost) : d.scene.map((n) => (n === lost ? { ...n, hidden: fate === 'hidden', hole: fate === 'hole' } : n));
            let problems: ReturnType<typeof checkRobot> = [];
            expect(() => (problems = checkRobot(d, props))).not.toThrow();
            // The loss is told as an error, which is what stops the export and the test drive.
            expect(problems.some((p) => p.level === 'error')).toBe(true);
          }
        }
      }
    }
  });

  it('faults a follower whose leader is fixed, closes a loop, is left out or follows it back, and nothing else', () => {
    const props = new Map([...geometry()].map(([id, g]) => [id, g.props]));
    const errors = (d: Doc) => checkRobot(d, props).filter((p) => p.level === 'error');
    // A follower of a joint that moves, and a follower of that follower, are sound.
    const sound = doc();
    sound.robot!.joints[1].mimic = { joint: 'j1', multiplier: 2, offset: 10 };
    expect(errors(sound)).toEqual([]);
    const fixed = doc();
    fixed.robot!.joints[0].type = 'fixed';
    fixed.robot!.joints[1].mimic = { joint: 'j1', multiplier: 1, offset: 0 };
    const loop = doc();
    loop.robot!.joints.push({ ...defaultJoint('j3', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    loop.robot!.joints[1].mimic = { joint: 'j3', multiplier: 1, offset: 0 };
    const stray = doc();
    stray.scene.push(node('stray001', 'Spare bracket', [50, 50, 5], [10, 10, 10]), node('stray002', 'Other bracket', [70, 50, 5], [10, 10, 10]));
    stray.robot!.joints.push({ ...defaultJoint('j5', 'spare hinge', 'stray001', 'stray002', [0, 0, 0]) });
    stray.robot!.joints[1].mimic = { joint: 'j5', multiplier: 1, offset: 0 };
    const ring = doc();
    ring.robot!.joints[0].mimic = { joint: 'j2', multiplier: 1, offset: 0 };
    ring.robot!.joints[1].mimic = { joint: 'j1', multiplier: 1, offset: 0 };
    for (const [d, followers] of [[fixed, ['j2']], [loop, ['j2']], [stray, ['j2']], [ring, ['j1', 'j2']]] as const) {
      const told = errors(d);
      expect(told.map((p) => p.joint)).toEqual(followers);
      // One line each, naming the follower first and saying what to do.
      for (const p of told) expect(p.text).toMatch(/^(left wheel joint|shoulder): follows [^.]+\. [A-Z][^.]+\.$/);
    }
    // A fixed joint's Follows is never written, so it is not faulted.
    fixed.robot!.joints[1].type = 'fixed';
    expect(errors(fixed)).toEqual([]);
  });

  it('faults a second joint between the same two links, either way round and whatever its type', () => {
    const first = doc().robot!.joints[0];
    for (const type of ['revolute', 'fixed'] as const) {
      for (const [parent, child] of [[first.parent, first.child], [first.child, first.parent]]) {
        const d = doc();
        d.robot!.joints.push({ ...defaultJoint('again', 'again', parent, child, [0, 0, 0]), type });
        const told = checkRobot(d, new Map()).filter((p) => p.level === 'error');
        expect(told).toEqual([{ level: 'error', text: `"again" joins the same two links as "${first.name}". Delete one of them.`, joint: 'again' }]);
      }
    }
  });

  it('lets a hinge close a loop without a word, and warns about an open mesh', () => {
    const d = doc();
    d.robot!.joints.push({ ...defaultJoint('j3', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    const props = new Map([...geometry()].map(([id, g]) => [id, { ...g.props, watertight: id === arm.id ? false : true }]));
    const problems = checkRobot(d, props);
    expect(problems.every((p) => p.level === 'warning')).toBe(true);
    expect(problems.filter((p) => p.joint === 'j3')).toEqual([]);
    expect(problems.find((p) => p.link === arm.id)?.text).toMatch(/not a closed mesh/);
  });
});

describe('a center of mass and an inertia typed for a weighed link', () => {
  // The wheel: 50 g, its center of mass typed 2 mm above the middle of its box, its inertia in g·mm².
  const typed = (inertia: [number, number, number, number, number, number] = [3000, 5000, 3000, 100, -200, 300]) => {
    const d = doc();
    d.robot!.links[0] = { ...d.robot!.links[0], mass: { kind: 'measured', grams: 50, center: [0, 0, 2], inertia } };
    return d;
  };

  it('are what every export writes, in the link\'s frame and SI', () => {
    const urdf = text(buildRobotPackage(typed(), geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    // The wheel's frame is its joint, 4 mm inboard of its center.
    expect(urdf).toMatch(/<origin xyz="0 0.004 0.002" rpy="0 0 0"\/>\s*<mass value="0.05"\/>\s*<inertia ixx="0.000003" ixy="0.0000001" ixz="-0.0000002" iyy="0.000005" iyz="0.0000003" izz="0.000003"\/>/);
    const mjcf = text(buildMjcfModel(typed(), geometry()).files.find((f) => f.name.endsWith('.xml'))!.bytes);
    expect(mjcf).toContain('<inertial pos="0 0.004 0.002" mass="0.05" fullinertia="0.000003 0.000005 0.000003 0.0000001 -0.0000002 0.0000003"/>');
  });

  it('turn with the object', () => {
    const d = typed();
    d.scene = d.scene.map((n) => (n.id === wheel.id ? { ...n, rot: [0, 0, 90] } : n));
    const urdf = text(buildRobotPackage(d, geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(urdf).toMatch(/<inertia ixx="0.000005" ixy="-0.0000001" ixz="-0.0000003" iyy="0.000003" iyz="-0.0000002" izz="0.000003"\/>/);
  });

  it('warn of several open meshes as one, after what stops the export', () => {
    const open = new Map([...geometry()].map(([id, g]) => [id, { ...g.props, watertight: false }]));
    const d = doc();
    d.robot = { ...d.robot!, root: null };
    const found = gathered(checkRobot(d, open));
    expect(found.map((g) => g.problems[0].level)).toEqual([...found.map((g) => g.problems[0].level)].sort());
    const { text: said, problems } = found.find((g) => g.problems[0].alike?.kind === 'open')!;
    // The wheel is weighed: its mass is known, and only what is not is said to be estimated.
    expect(problems).toHaveLength(d.scene.length - 1);
    expect(found.find((g) => g.problems[0].alike?.kind === 'openWeighed')!.problems.map((p) => p.link)).toEqual([wheel.id]);
    expect(said).toBe(`${d.scene.length - 1} links are not closed meshes. Their mass and inertia will be estimated from their convex hulls.`);
    expect(gathered([problems[0]])).toEqual([{ text: problems[0].text, problems: [problems[0]] }]);
  });

  it('leave nothing to estimate on an open mesh, and are refused when no body could have them', () => {
    const open = new Map([...geometry()].map(([id, g]) => [id, { ...g.props, watertight: id !== wheel.id }]));
    expect(checkRobot(doc(), open).map((p) => p.text)).toEqual(['Left wheel: not a closed mesh. Its center of mass and inertia will be estimated from its convex hull.']);
    expect(checkRobot(typed(), open)).toEqual([]);
    // One moment larger than the other two together.
    const wrong = checkRobot(typed([100, 100, 900, 0, 0, 0]), open);
    expect(wrong).toEqual([{ level: 'error', text: '"Left wheel" has a typed inertia no real body could have.', link: wheel.id }]);
  });
});

describe("the base link's frame", () => {
  const files = (d: Doc, geo = new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]))) => {
    const pkg = buildRobotPackage(d, geo);
    const file = (name: string) => text(pkg.files.find((f) => f.name === name)!.bytes);
    return { urdf: file('urdf/test_rover.urdf'), launch: file('launch/gazebo.launch.py'), mjcf: text(buildMjcfModel(d, geo).files.find((f) => f.name === 'test_rover.xml')!.bytes), sdf: text(buildSdfModel(d, geo).files.find((f) => f.name === 'model.sdf')!.bytes) };
  };
  const moved = (d: Doc, by: [number, number, number]): Doc => ({ ...d, scene: d.scene.map((n) => ({ ...n, pos: [n.pos[0] + by[0], n.pos[1] + by[1], n.pos[2] + by[2]] as [number, number, number] })) });
  const free = (): Doc => {
    const d = doc();
    d.robot!.base = 'free';
    return d;
  };

  it('is at the base object, so the robot is the same wherever in the design it was built', () => {
    const here = files(free());
    const there = files(moved(free(), [300, -200, 0]));
    expect(there.urdf).toBe(here.urdf);
    // Its meshes are written from the body's middle: the body is 20 mm tall, so they reach 10 mm either way.
    const obj = text(buildRobotPackage(moved(free(), [300, -200, 0]), new Map(linkNodes(moved(free(), [300, -200, 0]).scene).map((n) => [n.id, boxGeometry(n)]))).files.find((f) => f.name === 'meshes/visual/Body.obj')!.bytes);
    expect(obj).toContain('v -0.05 -0.03 -0.01');
    // In a simulator's world it stands where the design had it.
    expect(there.mjcf).toMatch(/<body name="Body" pos="0.3 -0.2 0.01">\s*<freejoint name="root"\/>/);
    expect(there.mjcf).toMatch(/<key name="home" qpos="0.3 -0.2 0.01 1 0 0 0 0 0"\/>/);
    expect(there.sdf).toMatch(/<link name="Body">\s*<pose>0.3 -0.2 0.01 0 0 0<\/pose>/);
  });

  it('is spawned as high as the design has it, and a fixed base is held there', () => {
    // Free, with no drive and so no footprint: the body's middle is 10 mm up, and it settles from 50 mm more.
    expect(files(free()).launch).toContain("'-z', '0.06'");
    // Bolted down, the world holds the base where it is in the design.
    const fixed = files(moved(doc(), [300, -200, 0]));
    expect(fixed.urdf).toMatch(/<joint name="world_joint" type="fixed">\s*<parent link="world"\/>\s*<child link="Body"\/>\s*<origin xyz="0.3 -0.2 0.01" rpy="0 0 0"\/>/);
    expect(fixed.launch).toContain("'-z', '0.05'");
    expect(fixed.mjcf).toContain('<body name="Body" pos="0.3 -0.2 0.01">');
  });

  it("is at the origin of the base object's file when it keeps one", () => {
    const d = free();
    // The body as an imported mesh whose file measured it from its underside.
    d.scene = d.scene.map((n) => (n.id === body.id ? ({ id: n.id, name: n.name, type: 'import', asset: 'mesh-1', natural: n.size, origin: [0, 0, -10], pos: n.pos, rot: n.rot, size: n.size, hole: false, color: n.color } as SceneNode) : n));
    const geo = new Map(d.scene.map((n) => [n.id, boxGeometry(n)]));
    expect(files(d, geo).urdf).toMatch(/<joint name="left_wheel_joint" type="continuous">\s*<parent link="Body"\/>\s*<child link="Left_wheel"\/>\s*<origin xyz="0 0.036 0.01" rpy="0 0 0"\/>/);
    expect(files(d, geo).launch).toContain("'-z', '0.05'");
  });
});

describe('a robot built above or under the plate', () => {
  it('stands on the floor in every export', () => {
    const rover = ROBOTS.find((r) => r.file === 'rover')!.make();
    const under = { ...rover, scene: rover.scene.map((n) => ({ ...n, pos: [n.pos[0], n.pos[1], n.pos[2] - 67] as Doc['scene'][number]['pos'] })) };
    const written = (d: Doc) => {
      const geo = new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]));
      const one = (pkg: RobotPackage, name: RegExp) => text(pkg.files.find((f) => name.test(f.name))!.bytes);
      return [one(buildRobotPackage(d, geo), /\.urdf$/), one(buildRobotPackage(d, geo), /gazebo\.launch\.py$/), one(buildSdfModel(d, geo), /model\.sdf$/), one(buildMjcfModel(d, geo), /\.xml$/)];
    };
    expect(written(under)).toEqual(written(rover));
  });
});

describe('the pose a simulation begins in', () => {
  // A body 40 mm up on one leg that hangs straight down to the plate from a hinge about Y at its top.
  const trunk = node('trunk001', 'Trunk', [0, 0, 50], [100, 60, 20]);
  const leg = node('leg00001', 'Leg', [0, 0, 20], [10, 10, 40]);
  const walker = (start?: number): Doc => {
    const d = emptyDoc();
    d.name = 'Test Rover';
    d.scene = [trunk, leg];
    d.robot = { root: trunk.id, base: 'free', sensors: [], control: true, links: [], joints: [{ ...defaultJoint('j1', 'hip', trunk.id, leg.id, [0, 0, 20]), axis: [0, 1, 0], lower: -120, upper: 120, ...(start === undefined ? {} : { start }) }] };
    return d;
  };
  const geo = (d: Doc) => new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]));
  const mjcf = (d: Doc, geometry = geo(d)) => text(buildMjcfModel(d, geometry).files.find((f) => f.name === 'test_rover.xml')!.bytes);

  it('is the pose it was designed in when no joint has a start', () => {
    expect(mjcf(walker())).toMatch(/<key name="home" qpos="0 0 0.05 1 0 0 0 0"\/>/);
  });

  it('puts each joint at its start, the servo holding it there, and the base where the robot stands on the floor', () => {
    // A quarter turn lays the leg level with its hinge, 40 mm up: 10 mm thick, its underside is at 35 mm, where the
    // foot was at 0. The base comes down by those 35 mm, from 50 to 15.
    const xml = mjcf(walker(90));
    expect(xml).toMatch(/<key name="home" qpos="0 0 0.015 1 0 0 0 1.570796" ctrl="1.570796"\/>/);
    // The bodies are still written as designed: a joint's zero is where the design has it.
    expect(xml).toMatch(/<body name="Trunk" pos="0 0 0.05">/);
    expect(xml).toMatch(/<body name="Leg" pos="0 0 -0.01">/);
    // Without its looks (the test drive's model), the lowest point is taken from what the link collides as.
    const bare = new Map([...geo(walker(90))].map(([id, g]) => [id, { ...g, visual: [] }]));
    expect(mjcf(walker(90), bare)).toMatch(/<key name="home" qpos="0 0 0.015 1 0 0 0 1.570796" ctrl="1.570796"\/>/);
  });

  it('is where Gazebo puts the joints a controller holds, and how high it spawns the robot', () => {
    const pkg = buildRobotPackage(walker(90), geo(walker(90)));
    const file = (name: string) => text(pkg.files.find((f) => f.name === name)!.bytes);
    expect(pkg.warnings).toEqual([]);
    expect(file('urdf/test_rover.urdf')).toMatch(/<joint name="hip">\s*<command_interface name="position"\/>\s*<state_interface name="position">\s*<param name="initial_value">1.570796<\/param>\s*<\/state_interface>/);
    // The base begins 15 mm up, and settles from 50 mm more.
    expect(file('launch/gazebo.launch.py')).toContain("'-z', '0.065'");
    // A joint that begins as designed says nothing.
    expect(text(buildRobotPackage(walker(), geo(walker())).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes)).not.toContain('initial_value');
    // With the controllers off nothing holds the joint: it begins as designed, the robot at its designed height, and the export says so.
    const loose = walker(90);
    loose.robot!.control = false;
    const bare = buildRobotPackage(loose, geo(loose));
    expect(bare.warnings).toEqual(['No controller holds "hip", so it begins as designed, not at its start.']);
    expect(text(bare.files.find((f) => f.name === 'launch/gazebo.launch.py')!.bytes)).toContain("'-z', '0.1'");
  });

  it('gives a joint commanded by torque a plain motor in MuJoCo and an effort interface in ROS, and a servo in the test drive', () => {
    const d = walker(90);
    d.robot!.joints = d.robot!.joints.map((j) => ({ ...j, command: 'torque' as const }));
    // A motor has no gains and holds nothing: the home pose asks it for no torque.
    const xml = mjcf(d);
    expect(xml).toMatch(/<motor name="hip_torque" joint="hip" ctrlrange="-[0-9.]+ [0-9.]+"\/>/);
    expect(xml).not.toContain('<position ');
    expect(xml).toMatch(/<key name="home" qpos="0 0 0.015 1 0 0 0 1.570796"\/>/);
    // The test drive's model holds every joint by position.
    const driven = text(buildMjcfModel(d, geo(d), d.robot!, true).files.find((f) => f.name.endsWith('.xml') && !f.name.includes('/'))!.bytes);
    expect(driven).toMatch(/<position name="hip_servo" joint="hip"/);
    expect(driven).not.toContain('<motor ');
    // ROS offers the effort beside the position, which the package's own controller still claims: the robot stands until another takes over.
    const pkg = buildRobotPackage(d, geo(d));
    const file = (name: string) => text(pkg.files.find((f) => f.name === name)!.bytes);
    expect(pkg.warnings).toEqual([]);
    expect(file('urdf/test_rover.urdf')).toMatch(/<joint name="hip">\s*<command_interface name="position"\/>\s*<command_interface name="effort"\/>[\s\S]*?<state_interface name="velocity"\/>\s*<state_interface name="effort"\/>\s*<\/joint>/);
    expect(file('config/controllers.yaml')).toMatch(/command_interfaces:\s*- position\n/);
    // A torque loop is run at every step of the simulation; a robot held by positions alone keeps the slower rate.
    expect(file('config/controllers.yaml')).toContain('update_rate: 1000\n');
    expect(text(buildRobotPackage(walker(90), geo(walker(90))).files.find((f) => f.name === 'config/controllers.yaml')!.bytes)).toContain('update_rate: 100\n');
    // The Isaac stage's drive holds nothing and says why; a joint commanded by position keeps its stiffness.
    const stage = (doc: Doc) => text(buildIsaacStage(doc, geo(doc)).files.find((f) => f.name.endsWith('.usda'))!.bytes);
    expect(stage(d)).toMatch(/float drive:angular:physics:stiffness = 0\n[\s\S]*?custom token robot:command = "effort"/);
    expect(stage(walker(90))).not.toContain('robot:command');
    expect(stage(walker(90))).not.toMatch(/float drive:angular:physics:stiffness = 0\n/);
    // A joint commanded by position says nothing of effort.
    expect(text(buildRobotPackage(walker(90), geo(walker(90))).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes)).not.toContain('"effort"');
  });

  it('lists the actuators in the order of the joints, so control i drives joint i', () => {
    // The quadruped's joints run hip, knee, hip, knee down each leg in turn; its actuators must run the same way.
    const d = ROBOTS.find((r) => r.file === 'quadruped')!.make();
    d.robot!.joints = d.robot!.joints.map((j) => (j.name.startsWith('Hip') ? { ...j, start: 30 } : j.name.startsWith('Knee') ? { ...j, start: -60 } : j));
    const xml = text(buildMjcfModel(d, geo(d)).files.find((f) => f.name.endsWith('.xml') && !f.name.includes('/'))!.bytes);
    const joints = [...xml.matchAll(/<joint name="([^"]+)" type="hinge"/g)].map((m) => m[1]);
    const actuators = [...xml.matchAll(/<position name="[^"]+" joint="([^"]+)"/g)].map((m) => m[1]);
    expect(joints).toHaveLength(8);
    expect(joints[0]).toMatch(/^Hip/);
    expect(joints[1]).toMatch(/^Knee/);
    expect(actuators).toEqual(joints);
    // And the home pose asks each servo for its own joint's start, in that order.
    expect(xml).toMatch(/<key name="home" qpos="[-0-9. ]+ 1 0 0 0( 0.523599 -1.047198){4}" ctrl="0.523599 -1.047198( 0.523599 -1.047198){3}"\/>/);
  });

  it('is the pose the Isaac stage has the links in, each servo holding its joint there', () => {
    const stage = buildIsaacStage(walker(90), geo(walker(90)));
    expect(stage.warnings).toEqual([]);
    const usda = text(stage.files.find((f) => f.name.endsWith('.usda'))!.bytes);
    const prim = (name: string) => usda.slice(usda.indexOf(`def Xform "${name}" (`)).split('def Mesh')[0];
    // The trunk comes down the 35 mm the level leg leaves under it; it is not turned.
    expect(prim('Trunk')).toContain('double3 xformOp:translate = (0, 0, 0.015)');
    expect(prim('Trunk')).not.toContain('xformOp:orient');
    // The leg's frame is its hinge, 10 mm under the trunk's middle, and the leg is turned a quarter about Y there.
    expect(prim('Leg')).toContain('double3 xformOp:translate = (0, 0, 0.005)');
    expect(prim('Leg')).toContain('quatf xformOp:orient = (0.707107, 0, 0.707107, 0)');
    // The joint is still where the design has it in the trunk: its zero has not moved. It is at 90°, and held there.
    const hip = usda.slice(usda.indexOf('def PhysicsRevoluteJoint "hip"'));
    expect(hip).toMatch(/point3f physics:localPos0 = \(0, 0, -0.01\)/);
    expect(hip).toMatch(/float drive:angular:physics:targetPosition = 90\b/);
    expect(hip).toMatch(/float state:angular:physics:position = 90\b/);
    // A robot that starts as designed is written as it was.
    const plain = text(buildIsaacStage(walker(), geo(walker())).files.find((f) => f.name.endsWith('.usda'))!.bytes);
    expect(plain).not.toContain('state:angular:physics:position');
    expect(plain).toContain('float drive:angular:physics:targetPosition = 0');
  });

  it('is where Gazebo\'s own controller sends each joint of the Gazebo model that it holds', () => {
    const sdf = (d: Doc) => {
      const built = buildSdfModel(d, geo(d));
      return { warnings: built.warnings, xml: text(built.files.find((f) => f.name === 'model.sdf')!.bytes), readme: text(built.files.find((f) => f.name === 'README.md')!.bytes) };
    };
    const started = sdf(walker(90));
    expect(started.warnings).toEqual([]);
    expect(started.xml).toMatch(/<plugin filename="gz-sim-joint-position-controller-system" name="gz::sim::systems::JointPositionController">\s*<joint_name>hip<\/joint_name>\s*<use_velocity_commands>true<\/use_velocity_commands>\s*<cmd_max>[0-9.]+<\/cmd_max>\s*<initial_position>1\.570796<\/initial_position>/);
    expect(started.readme).toMatch(/gz topic -t \/model\/\w+\/joint\/hip\/0\/cmd_pos -m gz\.msgs\.Double/);
    // A robot that starts as designed is held where it is.
    expect(sdf(walker()).xml).toContain('<initial_position>0</initial_position>');
    // A joint commanded by torque is held by nothing here, and so begins as designed: the export says so.
    const torque = walker(90);
    torque.robot!.joints[0].command = 'torque';
    expect(sdf(torque).xml).not.toContain('JointPositionController');
    expect(sdf(torque).warnings).toEqual(['No controller holds "hip", so it begins as designed, not at its start.']);
    // Nor is anything held when the robot's controllers are turned off.
    const bare = walker(90);
    bare.robot!.control = false;
    expect(sdf(bare).xml).not.toContain('JointPositionController');
  });

  it('must be inside every joint\'s limits', () => {
    const problems = (d: Doc) => checkRobot(d, new Map([...geo(d)].map(([id, g]) => [id, g.props]))).filter((p) => p.level === 'error').map((p) => p.text);
    expect(problems(walker(90))).toEqual([]);
    expect(problems(walker(150))).toEqual(['"hip" starts outside its limits.']);
    // Designed outside its range, as a leg built straight whose knee cannot straighten: it needs a start.
    const straight = walker();
    straight.robot!.joints[0] = { ...straight.robot!.joints[0], lower: 20, upper: 120 };
    expect(problems(straight)).toEqual(['"hip" is outside its limits as designed. Give it a start inside them.']);
    straight.robot!.joints[0] = { ...straight.robot!.joints[0], start: 45 };
    expect(problems(straight)).toEqual([]);
  });
});

describe('buildRobotPackage', () => {
  it('writes a package with the URDF, meshes and launch files, in meters and SI', () => {
    const pkg = buildRobotPackage(doc(), geometry());
    expect(pkg.name).toBe('test_rover');
    expect(pkg.warnings).toEqual([]);
    const names = pkg.files.map((f) => f.name);
    expect(names).toEqual(
      expect.arrayContaining(['package.xml', 'CMakeLists.txt', 'README.md', 'urdf/test_rover.urdf', 'launch/display.launch.py', 'launch/gazebo.launch.py', 'rviz/display.rviz', 'meshes/visual/Body.obj', 'meshes/visual/Body.mtl', 'meshes/collision/Body.stl', 'meshes/visual/Left_wheel.obj', 'meshes/collision/Left_wheel.stl', 'meshes/visual/Arm_upper.obj']),
    );
    // The arm's collision is a box, so it has no collision mesh.
    expect(names).not.toContain('meshes/collision/Arm_upper.stl');
    const urdf = text(pkg.files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(urdf).toContain('<robot name="Test_Rover">');
    expect(urdf).toContain('<link name="Body">');
    // The body (100 × 60 × 20 mm of PLA at 20% infill with a 1.2 mm shell) weighs what the estimate says, in kg.
    const bodyMass = 0.00124 * (2 * (6000 + 2000 + 1200) * 1.2 + 0.2 * (120000 - 2 * (6000 + 2000 + 1200) * 1.2)) / 1000;
    expect(urdf).toContain(`<mass value="${Number(bodyMass.toFixed(9))}"/>`);
    // The wheel weighs 50 g, hangs 36 mm out along Y level with the body's middle, where the base frame is, and its mesh is written in its own frame: its center is 4 mm further out.
    expect(urdf).toContain('<mass value="0.05"/>');
    expect(urdf).toMatch(/<joint name="left_wheel_joint" type="continuous">\s*<parent link="Body"\/>\s*<child link="Left_wheel"\/>\s*<origin xyz="0 0.036 0" rpy="0 0 0"\/>\s*<axis xyz="0 1 0"\/>\s*<limit effort="2" velocity="12.566371"\/>/);
    expect(urdf).toContain('<origin xyz="0 0.004 0" rpy="0 0 0"/>');
    // Revolute limits in radians.
    expect(urdf).toMatch(/<limit lower="-1.570796" upper="1.570796" effort="10" velocity="1.570796"\/>/);
    // The arm's box collision: 10 × 10 × 40 mm, centered 20 mm above its joint.
    expect(urdf).toContain('<box size="0.01 0.01 0.04"/>');
    expect(urdf).toMatch(/<collision>\s*<origin xyz="0 0 0.02" rpy="0 0 0"\/>\s*<geometry><box/);
    // Friction goes to Gazebo.
    expect(urdf).toMatch(/<gazebo reference="Left_wheel">\s*<mu1>1.2<\/mu1>/);
    // Meshes refer to the package, and are in meters.
    expect(urdf).toContain('<mesh filename="package://test_rover/meshes/visual/Body.obj"/>');
    const obj = text(pkg.files.find((f) => f.name === 'meshes/visual/Body.obj')!.bytes);
    expect(obj).toContain('units: meters');
    expect(obj).toContain('v -0.05 -0.03 0');
    expect(obj).toContain('mtllib Body.mtl');
    const launch = text(pkg.files.find((f) => f.name === 'launch/display.launch.py')!.bytes);
    expect(launch).toContain("get_package_share_directory('test_rover')");
    expect(text(pkg.files.find((f) => f.name === 'rviz/display.rviz')!.bytes)).toContain('Fixed Frame: Body');
  });

  it('writes a cylinder collision turned as the object is', () => {
    const d = doc();
    const tilted = { ...wheel, rot: [90, 0, 0] as [number, number, number] };
    d.scene = [body, tilted, arm];
    d.robot!.links[0].collision = 'cylinder';
    const geo = geometry();
    geo.set(wheel.id, boxGeometry(tilted));
    const urdf = text(buildRobotPackage(d, geo).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    // The wheel joint (4 mm inboard, in the wheel's frame) turned with the wheel, so the box center is 4 mm above it.
    // The wheel is round about its own Y, 8 mm long: the cylinder lies along that, a quarter turn on from the wheel's own.
    // It is a wheel (it turns without end), so it stands on a ridge round its middle, a fortieth of its width; the rest
    // of the wheel is 4 mm lower, small as it is (10 mm in radius), as a larger one's is.
    const at = '<origin xyz="0 0 0.004" rpy="3.141593 0 0"\\/>';
    expect(urdf).toMatch(new RegExp(`<collision>\\s*${at}\\s*<geometry><cylinder radius="0.006" length="0.008"\\/><\\/geometry>\\s*<\\/collision>\\s*<collision>\\s*${at}\\s*<geometry><cylinder radius="0.01" length="0.0002"\\/>`));
  });

  it('keeps the rest of a wheel 4 mm off the floor whatever the wheel\'s size, in every export that crowns it', () => {
    // What a wheel's low cylinder has to clear is a length, what a body falls in a step, so it is the same length
    // on a wheel of any size: as a share of the radius it left a small wheel more grip than a large one in Isaac Sim.
    for (const mm of [5, 8, 10, 12.5, 20, 32.5, 50, 100, 250]) {
      const [low, ridge] = crowned(mm / 1000, (0.8 * mm) / 1000);
      expect(ridge.radius).toBe(mm / 1000);
      expect(ridge.radius - low.radius).toBeCloseTo(0.004, 9);
      expect(low.length).toBeCloseTo((0.8 * mm) / 1000, 9);
      expect(ridge.length).toBeCloseTo(low.length / 40, 9);
    }
    // A wheel under 5 mm in radius has no room for that: a fifth of its radius is left it.
    for (const mm of [1, 2.5, 4]) expect(crowned(mm / 1000, 0.001)[0].radius).toBeCloseTo((0.2 * mm) / 1000, 9);
    // The small rover's wheel, 10 mm in radius, in the stage and the SDF model as in the URDF: 6 mm and the ridge.
    const d = doc();
    d.robot!.links[0].collision = 'cylinder';
    const pair = [...file(buildIsaacStage(d, geometry()), /\.usda$/).matchAll(/def Cylinder "collision_0(_tread)?" \([\s\S]*?double radius = (\S+)/g)].map((m) => [m[1] ?? '', Number(m[2])]);
    expect(pair).toEqual([
      ['', 0.006],
      ['_tread', 0.01],
    ]);
    const sdf = file(buildSdfModel(d, geometry()), /^model\.sdf$/);
    expect([...sdf.matchAll(/<collision name="Left_wheel_collision(?:_1)?">[\s\S]*?<radius>([^<]+)<\/radius>/g)].map((m) => Number(m[1]))).toEqual([0.006, 0.01]);
  });

  it('hangs a pin from a loop-closing joint, which Gazebo welds to the link the joint closes on', () => {
    const d = doc();
    d.robot!.joints.push({ ...defaultJoint('j3', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    // The wheel is already named as the pin would be: the pin takes another name.
    d.scene = d.scene.map((n) => (n.id === wheel.id ? { ...n, name: 'closing pin' } : n));
    const pkg = buildRobotPackage(d, geometry());
    expect(pkg.warnings).toEqual([]);
    const urdf = text(pkg.files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    // The URDF stays a tree: the pin is a leaf with a little mass, since Gazebo drops a link without any.
    expect(urdf).toMatch(/<link name="closing_pin_2">\s*<inertial>\s*<origin xyz="0 0 0" rpy="0 0 0"\/>\s*<mass value="0.001"\/>/);
    // The joint is where it was, in its parent's frame: the wheel's center, 40 mm out and 10 down from the shoulder.
    expect(urdf).toMatch(/<joint name="closing" type="revolute">\s*<parent link="Arm_upper"\/>\s*<child link="closing_pin_2"\/>\s*<origin xyz="0 0.04 -0.01" rpy="0 0 0"\/>/);
    expect(urdf).toMatch(/<gazebo>\s*<plugin filename="gz-sim-detachable-joint-system" name="gz::sim::systems::DetachableJoint">\s*<parent_link>closing_pin<\/parent_link>\s*<child_model>test_rover<\/child_model>\s*<child_link>closing_pin_2<\/child_link>/);
    // No controller is given the joint: the loop moves it.
    expect(text(pkg.files.find((f) => f.name === 'config/controllers.yaml')!.bytes)).not.toContain('closing');
  });

  it('spawns a robot in Gazebo without what the joints on a loop follow, and keeps it in the URDF', () => {
    const d = doc();
    const launchOf = () => text(buildRobotPackage(d, geometry()).files.find((f) => f.name === 'launch/gazebo.launch.py')!.bytes);
    // Without a loop the follower is Gazebo's to hear of, and the robot comes off the topic as it is.
    d.robot!.joints[1].mimic = { joint: 'j1', multiplier: 1, offset: 0 };
    expect(launchOf()).toContain("'-topic', 'robot_description'");
    expect(launchOf()).not.toContain('import re');
    // With the loop closed the shoulder is on it: the loop moves it, and Gazebo's physics refuses a follower.
    d.robot!.joints.push({ ...defaultJoint('j3', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    const pkg = buildRobotPackage(d, geometry());
    expect(text(pkg.files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes)).toMatch(/<joint name="shoulder"[\s\S]*?<mimic joint="left_wheel_joint" multiplier="1" offset="0"\/>/);
    const launch = launchOf();
    expect(launch).toContain('import os\nimport re\n');
    expect(launch).toContain("    for joint in ['shoulder']:\n        gazebo_description = re.sub(r'(<joint name=\"' + re.escape(joint) + r'\".*?)\\s*<mimic [^>]*/>', r'\\1', gazebo_description, count=1, flags=re.S)");
    expect(launch).toMatch(/arguments=\['-name', 'test_rover', '-param', 'robot_description', '-z', '[\d.]+'\],\s*parameters=\[\{'robot_description': gazebo_description\}\],/);
    // A loop none of whose joints follows leaves the launch as it was.
    d.robot!.joints[1].mimic = undefined;
    expect(launchOf()).toContain("'-topic', 'robot_description'");
  });

  it('begins the joints on a loop as designed in Gazebo through ROS, where a start would be welded out of shape', () => {
    const d = doc();
    d.robot!.joints[1] = { ...d.robot!.joints[1], start: 20 };
    const urdfOf = (pkg: RobotPackage) => text(pkg.files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    // Off a loop the shoulder is put at its start as the robot loads.
    const open = buildRobotPackage(d, geometry());
    expect(urdfOf(open)).toContain('<param name="initial_value">0.349066</param>');
    expect(open.warnings).toEqual([]);
    d.robot!.joints.push({ ...defaultJoint('j3', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    const closed = buildRobotPackage(d, geometry());
    expect(urdfOf(closed)).not.toContain('initial_value');
    expect(closed.warnings).toEqual([]);
    // Once the controller runs, the launch sends it to the starts: the wheel's joint is on the loop too, and its place
    // in the starting pose is the one the loop gives it.
    const launchOf = (pkg: RobotPackage) => text(pkg.files.find((f) => f.name === 'launch/gazebo.launch.py')!.bytes);
    expect(launchOf(open)).not.toContain('to_starts');
    const launch = launchOf(closed);
    expect(launch).toContain('to_starts = RegisterEventHandler(OnProcessExit(target_action=arm_spawner');
    expect(launch).toMatch(/\n {8}arm_spawner,\n {8}to_starts,\n/);
    expect(launch).toContain('from launch.event_handlers import OnProcessExit');
    const sent = /\{joint_names: \[([^\]]+)\], points: \[\{positions: \[([^\]]+)\], time_from_start: \{sec: (\d+), nanosec: \d+\}\}\]\}/.exec(launch)!;
    const names = sent[1].split(', ');
    expect(names.sort()).toEqual(['left_wheel_joint', 'shoulder']);
    expect(sent[2].split(', ').map(Number)[sent[1].split(', ').indexOf('shoulder')]).toBeCloseTo(0.349066, 5);
    expect(Number(sent[3])).toBeGreaterThanOrEqual(1);
  });

  it('writes mimic against the followed joint', () => {
    const d = doc();
    d.robot!.joints[1].mimic = { joint: 'j1', multiplier: 2, offset: 10 };
    const urdf = text(buildRobotPackage(d, geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(urdf).toContain('<mimic joint="left_wheel_joint" multiplier="2" offset="0.174533"/>');
  });

  it('turns a follower\'s multiplier into the units of both joints: a rack 0.5 mm a degree is 28.6 mm a radian', () => {
    const d = doc();
    d.robot!.joints[1] = { ...d.robot!.joints[1], type: 'prismatic', lower: -20, upper: 20, mimic: { joint: 'j1', multiplier: 0.5, offset: 2 } };
    const expected = 0.5e-3 / (Math.PI / 180);
    const urdf = text(buildRobotPackage(d, geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    const sdf = text(buildSdfModel(d, geometry()).files.find((f) => f.name === 'model.sdf')!.bytes);
    const mjcf = text(buildMjcfModel(d, geometry()).files.find((f) => f.name === 'test_rover.xml')!.bytes);
    expect(Number(/<mimic joint="left_wheel_joint" multiplier="([^"]+)" offset="0.002"\/>/.exec(urdf)?.[1])).toBeCloseTo(expected, 5);
    expect(Number(/<mimic joint="left_wheel_joint"><multiplier>([^<]+)<\/multiplier><offset>0.002<\/offset>/.exec(sdf)?.[1])).toBeCloseTo(expected, 5);
    expect(Number(/<joint joint1="shoulder" joint2="left_wheel_joint" polycoef="0.002 (\S+) 0 0 0"\/>/.exec(mjcf)?.[1])).toBeCloseTo(expected, 5);
    // The other way round, a pinion following its rack: degrees a millimeter become radians a meter.
    d.robot!.joints[0].mimic = { joint: 'j2', multiplier: 2, offset: 0 };
    d.robot!.joints[1].mimic = undefined;
    const back = text(buildRobotPackage(d, geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(Number(/<mimic joint="shoulder" multiplier="([^"]+)"/.exec(back)?.[1])).toBeCloseTo((2 * Math.PI) / 180 / 1e-3, 3);
  });
});

/** The test robot as a rover: sensors of every kind, one wheel joint each side, the base free. */
const rover = () => {
  const d = doc();
  const r = d.robot!;
  r.sensors = [
    { ...defaultSensor('s1', 'front cam', 'camera', body.id, [50, 0, 10]) },
    { ...defaultSensor('s2', 'top lidar', 'lidar', body.id, [0, 0, 10]), rot: [0, 0, 90] },
    { ...defaultSensor('s3', 'imu', 'imu', body.id, [0, 0, 0]) },
    { ...defaultSensor('s4', 'tread', 'touch', wheel.id, [0, 0, -10]) },
  ];
  // The wheel joint drives the left side; a mirrored one would drive the right. Here one joint each side, the arm's shoulder stays under ros2_control.
  r.joints.push({ ...defaultJoint('j3', 'right wheel joint', body.id, arm.id, [0, 0, -20]), type: 'continuous', axis: [0, 1, 0] });
  r.drive = { kind: 'differential', roles: { j1: 'left', j3: 'right' } };
  r.base = 'free';
  return d;
};

describe('sensors, drive and control', () => {

  it('puts a touch sensor on its link as a contact sensor over the link\'s collision', () => {
    const urdf = text(buildRobotPackage(rover(), geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    // Gazebo's Contact system reads the topic from inside <contact>; the sensor's own <topic> is ignored.
    expect(urdf).toMatch(/<gazebo reference="Left_wheel">[\s\S]*?<sensor name="tread" type="contact">[\s\S]*?<contact>\s*<collision>Left_wheel_collision<\/collision>\s*<topic>tread\/contacts<\/topic>\s*<\/contact>/);
    expect(urdf).not.toContain('tread_link');
    expect(urdf).not.toContain('preserveFixedJoint');
    expect(text(buildRobotPackage(rover(), geometry()).files.find((f) => f.name === 'config/bridge.yaml')!.bytes)).toContain('ros_gz_interfaces/msg/Contacts');
  });

  it('writes a link of several convex pieces as a collision each, all of them felt by its touch sensor', () => {
    const d = rover();
    d.robot!.links = d.robot!.links.map((l) => (l.node === wheel.id ? { ...l, collision: 'hull' as const } : l));
    const geo = geometry();
    const whole = geo.get(wheel.id)!;
    geo.set(wheel.id, { ...whole, hulls: [whole.collision!, whole.collision!] });
    const ros = buildRobotPackage(d, geo);
    const urdf = text(ros.files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(ros.files.filter((f) => f.name.startsWith('meshes/collision/Left_wheel')).map((f) => f.name)).toEqual(['meshes/collision/Left_wheel.stl', 'meshes/collision/Left_wheel_2.stl']);
    expect(/<link name="Left_wheel">[\s\S]*?<\/link>/.exec(urdf)![0].match(/<collision>/g)).toHaveLength(2);
    // Gazebo names a link's collisions after the first with a number behind.
    expect(urdf).toMatch(/<sensor name="tread" type="contact">[\s\S]*?<contact>\s*<collision>Left_wheel_collision<\/collision>\s*<collision>Left_wheel_collision_1<\/collision>\s*<topic>/);
    const sdf = text(buildSdfModel(d, geo).files.find((f) => f.name.endsWith('model.sdf'))!.bytes);
    expect(sdf).toContain('<collision name="Left_wheel_collision_1">');
    expect(sdf).toMatch(/<contact>\s*<collision>Left_wheel_collision<\/collision>\s*<collision>Left_wheel_collision_1<\/collision>/);
    const mjcf = text(buildMjcfModel(d, geo).files.find((f) => f.name.endsWith('.xml'))!.bytes);
    expect(mjcf.match(/<geom type="mesh" mesh="[^"]*"[^>]*class="collision"/g)!.filter((g) => /Left_wheel/.test(g))).toHaveLength(2);
    expect(new Set(mjcf.match(/<mesh name="[^"]*"/g)).size).toBe(mjcf.match(/<mesh name="[^"]*"/g)!.length);
    const usd = text(buildIsaacStage(d, geo).files.find((f) => f.name.endsWith('.usda'))!.bytes);
    expect(/def Xform "Left_wheel"[\s\S]*?def Xform "/.exec(usd)![0].match(/def Mesh "collision_\d+"/g)).toHaveLength(2);
  });

  it('names the base\'s collision as Gazebo renames it when a touch sensor sits on the base under a footprint', () => {
    const d = rover();
    d.robot!.sensors.push({ ...defaultSensor('s5', 'belly', 'touch', body.id, [0, 0, -10]) });
    const urdf = text(buildRobotPackage(d, geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    // The base is folded into the massless footprint, where its collision gets the footprint's name in front; keeping
    // the joint instead would leave the footprint without mass, and Gazebo drops such a link with all below it.
    expect(/<sensor name="belly" type="contact">[\s\S]*?<collision>([^<]+)<\/collision>/.exec(urdf)?.[1]).toBe('base_footprint_fixed_joint_lump__Body_collision');
    expect(urdf).not.toMatch(/<gazebo reference="base_footprint_joint">/);
    // Bolted down there is no footprint, and the collision keeps its name.
    d.robot!.base = 'fixed';
    const bolted = text(buildRobotPackage(d, geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(/<sensor name="belly" type="contact">[\s\S]*?<collision>([^<]+)<\/collision>/.exec(bolted)?.[1]).toBe('Body_collision');
  });

  it('says so when the drive is left out because a wheel is not joined to the base', () => {
    const d = rover();
    // The right wheel's joint hangs from a bracket nothing joins to the base.
    d.scene.push(node('stray001', 'Spare bracket', [50, 50, 5], [10, 10, 10]), node('stray002', 'Loose wheel', [70, 50, 5], [10, 10, 10]));
    d.robot!.joints[2] = { ...d.robot!.joints[2], parent: 'stray001', child: 'stray002' };
    const geo = new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]));
    for (const build of [buildRobotPackage, buildSdfModel, buildMjcfModel, buildIsaacStage]) {
      const pkg = build(d, geo);
      expect(pkg.warnings.filter((w) => w.startsWith('Drive: '))).toEqual([expect.stringMatching(/^Drive: right wheel joint is not joined to the base, so the drive is left out\. [A-Z][^.]+\.$/)]);
      expect(pkg.files.some((f) => /drive\.json$/.test(f.name))).toBe(false);
    }
    // A whole drive says nothing.
    expect(buildRobotPackage(rover(), geometry()).warnings.filter((w) => w.startsWith('Drive: '))).toEqual([]);
  });

  it('keeps the fixed joint under a touch sensor, or Gazebo folds the link away and renames its collision', () => {
    const d = rover();
    d.robot!.joints[1].type = 'fixed';
    d.robot!.sensors.push({ ...defaultSensor('s5', 'palm', 'touch', arm.id, [0, 0, 0]) });
    const urdf = text(buildRobotPackage(d, geometry()).files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(urdf).toMatch(/<gazebo reference="Arm_upper">[\s\S]*?<sensor name="palm" type="contact">[\s\S]*?<collision>Arm_upper_collision<\/collision>/);
    expect(urdf).toMatch(/<gazebo reference="shoulder">\s*<preserveFixedJoint>true<\/preserveFixedJoint>\s*<\/gazebo>/);
  });

  it('writes sensor frames, Gazebo blocks, the drive and ros2_control into the package', () => {
    const d = rover();
    // The arm is both the right wheel (j3) and on the shoulder (j2): the shoulder is a loop joint then, so only the wheels remain in the tree.
    d.robot!.joints.splice(1, 1);
    const pkg = buildRobotPackage(d, geometry());
    const names = pkg.files.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(['worlds/test_rover.sdf', 'config/bridge.yaml']));
    expect(names).not.toContain('config/controllers.yaml');
    const urdf = text(pkg.files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    // The camera's frame hangs from the body by a fixed joint, 50 mm forward of the body's center and 10 mm above it, with an optical frame under it.
    expect(urdf).toMatch(/<joint name="front_cam_joint" type="fixed">\s*<parent link="Body"\/>\s*<child link="front_cam_link"\/>\s*<origin xyz="0.05 0 0.01" rpy="0 0 0"\/>/);
    expect(urdf).toMatch(/<joint name="front_cam_optical_joint" type="fixed">[\s\S]*?rpy="-1.570796 0 -1.570796"/);
    // The lidar's frame is turned a quarter about Z.
    expect(urdf).toMatch(/<child link="top_lidar_link"\/>\s*<origin xyz="0 0 0.01" rpy="0 0 1.570796"\/>/);
    // Each sensor's Gazebo block sits in its own frame.
    expect(urdf).toMatch(/<gazebo reference="front_cam_link">\s*<sensor name="front_cam" type="camera">[\s\S]*?<topic>front_cam\/image<\/topic>[\s\S]*?<horizontal_fov>1.396263<\/horizontal_fov>/);
    expect(urdf).toMatch(/<sensor name="top_lidar" type="gpu_lidar">[\s\S]*?<samples>360<\/samples>[\s\S]*?<min>0.1<\/min><max>12<\/max>/);
    expect(urdf).toMatch(/<sensor name="imu" type="imu">/);
    // The drive: both wheel joints, the track between them (72 mm: 36 out each way), the wheel radius (10 mm).
    // The track is the distance between the two wheel joints (the "right wheel" here is the arm, 36 mm in and 10 mm up from the left: 37.4 mm);
    // the radius the mean of the wheels' half-extents across their axles (10 and 20 mm).
    expect(urdf).toMatch(/<plugin filename="gz-sim-diff-drive-system"[\s\S]*?<left_joint>left_wheel_joint<\/left_joint>\s*<right_joint>right_wheel_joint<\/right_joint>\s*<wheel_separation>0.03736<\/wheel_separation>\s*<wheel_radius>0.015<\/wheel_radius>/);
    expect(urdf).toContain('<plugin filename="gz-sim-joint-state-publisher-system"');
    expect(urdf).not.toContain('<ros2_control');
    const bridge = text(pkg.files.find((f) => f.name === 'config/bridge.yaml')!.bytes);
    expect(bridge).toContain('ros_topic_name: /cmd_vel');
    expect(bridge).toContain('ros_topic_name: /front_cam/image');
    // The pictures and the calibration are stamped with the optical frame; nothing else is restamped.
    expect(bridge).toMatch(/ros_topic_name: \/front_cam\/image\n(  .*\n)*?  frame_id: front_cam_optical_frame\n/);
    expect(bridge).toMatch(/ros_topic_name: \/front_cam\/camera_info\n(  .*\n)*?  frame_id: front_cam_optical_frame\n/);
    expect(bridge.match(/frame_id:/g)).toHaveLength(2);
    expect(bridge).toContain('ros_topic_name: /top_lidar/scan');
    expect(bridge).toContain('ros_topic_name: /imu/imu');
    const world = text(pkg.files.find((f) => f.name === 'worlds/test_rover.sdf')!.bytes);
    expect(world).toContain('gz-sim-sensors-system');
    expect(world).not.toContain('<include>');
  });

  it('puts the joints that are not wheels under ros2_control', () => {
    const d = rover();
    d.robot!.drive = { kind: 'differential', roles: { j1: 'left' } };
    d.robot!.joints.pop();
    // Left only: the check would stop this, but the writer still writes what it can: no drive, the shoulder controlled.
    const pkg = buildRobotPackage(d, geometry());
    const urdf = text(pkg.files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(urdf).not.toContain('gz-sim-diff-drive-system');
    expect(urdf).toMatch(/<ros2_control name="GazeboSimSystem" type="system">[\s\S]*?<joint name="shoulder">\s*<command_interface name="position"\/>/);
    expect(urdf).toContain('<parameters>__PACKAGE_SHARE__/config/controllers.yaml</parameters>');
    const controllers = text(pkg.files.find((f) => f.name === 'config/controllers.yaml')!.bytes);
    expect(controllers).toContain('      - shoulder');
    const launch = text(pkg.files.find((f) => f.name === 'launch/gazebo.launch.py')!.bytes);
    expect(launch).toContain("arguments=['arm_controller'");
    expect(launch).toContain("replace('__PACKAGE_SHARE__', share)");
  });

  it('writes an SDF model with every joint, loops included, and the sensors in their links', () => {
    const d = rover();
    d.robot!.joints.push({ ...defaultJoint('j4', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    d.robot!.joints[1].mimic = { joint: 'j1', multiplier: 1, offset: 0 };
    const model = buildSdfModel(d, geometry());
    expect(model.name).toBe('test_rover');
    const names = model.files.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(['model.config', 'model.sdf', 'worlds/test_rover.sdf', 'README.md', 'meshes/visual/Body.obj']));
    const sdf = text(model.files.find((f) => f.name === 'model.sdf')!.bytes);
    expect(sdf).toContain('<model name="Test_Rover">');
    expect(sdf).toMatch(/<link name="Left_wheel">\s*<pose>0 0.036 0.01 0 0 0<\/pose>/);
    expect(sdf).toContain('<uri>model://test_rover/meshes/visual/Body.obj</uri>');
    // Gazebo's physics refuses a joint to a link that already hangs from one, so the loop joint carries a pin instead of
    // the wheel: a light link at the joint's place, the wheel's center (0, 40, 10), which a weld then holds to the wheel.
    expect(sdf).toMatch(/<link name="closing_pin">\s*<pose>0 0.04 0.01 0 0 0<\/pose>\s*<inertial>\s*<pose>0 0 0 0 0 0<\/pose>\s*<mass>0.001<\/mass>/);
    expect(sdf).toMatch(/<joint name="closing" type="revolute">\s*<pose relative_to="closing_pin">0 0 0 0 0 0<\/pose>\s*<parent>Arm_upper<\/parent>\s*<child>closing_pin<\/child>\s*<axis>\s*<xyz expressed_in="__model__">0 0 1<\/xyz>\s*<limit><lower>/);
    expect(sdf).toMatch(/<plugin filename="gz-sim-detachable-joint-system" name="gz::sim::systems::DetachableJoint">\s*<parent_link>Left_wheel<\/parent_link>\s*<child_model>Test_Rover<\/child_model>\s*<child_link>closing_pin<\/child_link>/);
    expect(sdf).not.toMatch(/<child>Left_wheel<\/child>[\s\S]*<child>Left_wheel<\/child>/);
    // A continuous joint is a revolute one without limits; friction goes on the surface.
    expect(sdf).toMatch(/<joint name="left_wheel_joint" type="revolute">[\s\S]*?<limit><effort>2<\/effort><velocity>12.566371<\/velocity><\/limit>/);
    expect(sdf).toContain('<surface><friction><ode><mu>1.2</mu><mu2>1.2</mu2></ode></friction></surface>');
    // The shoulder lies on the loop, so its mimic is dropped: the loop closes for real.
    expect(sdf).not.toContain('<mimic');
    // Sensors sit in the body at their own pose.
    expect(sdf).toMatch(/<sensor name="front_cam" type="camera">\s*<pose>0.05 0 0.01 0 0 0<\/pose>/);
    expect(sdf).toContain('<gz_frame_id>Body</gz_frame_id>');
    expect(sdf).toContain('gz-sim-diff-drive-system');
    const world = text(model.files.find((f) => f.name === 'worlds/test_rover.sdf')!.bytes);
    expect(world).toContain('<uri>model://test_rover</uri>');
  });
});

describe('Isaac Sim stage', () => {
  it('keeps the joint that closes a loop out of the articulation, by the name USD Physics gives that', () => {
    const d = doc();
    d.robot!.joints.push({ ...defaultJoint('j3', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    const usda = text(buildIsaacStage(d, geometry()).files[0].bytes);
    expect(usda).toMatch(/def PhysicsRevoluteJoint "closing"[\s\S]*?bool physics:excludeFromArticulation = 1/);
    expect(usda.match(/excludeFromArticulation/g)).toHaveLength(1);
  });

  it('writes one stage with the articulation, every sensor, the drive graph and a readme', () => {
    const pkg = buildIsaacStage(rover(), geometry());
    expect(pkg.name).toBe('test_rover');
    expect(pkg.warnings).toEqual([]);
    expect(pkg.files.map((f) => f.name)).toEqual(['test_rover.usda', 'README.md']);
    const usda = text(pkg.files[0].bytes);
    // A driven robot's articulation begins at its footprint, a body on the floor under the base that a fixed joint
    // holds to it: the transform tree hangs from it and the odometry is measured at it, as in the ROS package.
    expect(usda).toContain('def Xform "base_footprint" (\n            prepend apiSchemas = ["PhysicsRigidBodyAPI", "PhysicsMassAPI", "PhysicsArticulationRootAPI", "PhysxArticulationAPI"]');
    expect(usda.match(/PhysicsArticulationRootAPI/g)).toHaveLength(1);
    expect(usda).toMatch(/def PhysicsFixedJoint "base_footprint_joint"\s*\{\s*rel physics:body0 = <\/World\/Test_Rover\/base_footprint>\s*rel physics:body1 = <\/World\/Test_Rover\/Body>/);
    expect(usda).toContain('custom string inputs:chassisFrameId = "base_footprint"');
    expect(usda).toContain('custom rel inputs:chassisPrim = </World/Test_Rover/base_footprint>');
    // Every reading is stamped with a frame the transform tree has: the sensor's own, and a camera's optical one for its pictures.
    expect(usda).toMatch(/def Xform "front_cam_link"\s*\{[\s\S]*?def Xform "front_cam_optical_frame"/);
    expect(usda).toMatch(/def OmniGraphNode "front_cam_image"[\s\S]*?inputs:frameId = "front_cam_optical_frame"/);
    expect(usda).toMatch(/def OmniGraphNode "top_lidar_scan"[\s\S]*?inputs:frameId = "top_lidar_link"/);
    expect(usda).toMatch(/def OmniGraphNode "tf"[\s\S]*?inputs:targetPrims = \[<\/World\/Test_Rover\/base_footprint>, [^\]]*front_cam_link>, [^\]]*front_cam_link\/front_cam_optical_frame>/);
    expect(usda).not.toContain('root_joint');
    for (const link of ['Body', 'Left_wheel', 'Arm_upper']) expect(usda).toContain(`def Xform "${link}" (`);
    // The wheel joint sits where the design has it, in meters; the shoulder holds a position, the wheels run at a speed.
    expect(usda).toContain('def PhysicsRevoluteJoint "left_wheel_joint"');
    // The wheel joint sits 4 mm inboard of the wheel's center (y 40, z 10), in the body's frame at its middle (z 10).
    expect(usda).toMatch(/def PhysicsRevoluteJoint "left_wheel_joint"[\s\S]*?point3f physics:localPos0 = \(0, 0.036, 0\)/);
    // The shoulder's servo: 10 N·m a tenth of a radian off is 100 N·m/rad, 1.745 N·m a degree as USD Physics counts it.
    expect(usda).toMatch(/def PhysicsRevoluteJoint "shoulder"[\s\S]*?float physics:lowerLimit = -90[\s\S]*?float physics:upperLimit = 90[\s\S]*?float drive:angular:physics:stiffness = 1\.7453/);
    expect(usda).toContain('def Camera "front_cam"');
    expect(usda).toContain('def OmniLidar "top_lidar"');
    expect(usda).toContain('def IsaacImuSensor "imu"');
    expect(usda).toContain('def IsaacContactSensor "tread"');
    expect(usda).toContain('"PhysxContactReportAPI"');
    expect(usda).toContain('custom token[] inputs:jointNames = ["left_wheel_joint", "right_wheel_joint"]');
    expect(usda).toContain('custom string inputs:topicName = "joint_command"');
    const readme = text(pkg.files[1].bytes);
    expect(readme).toContain('`/cmd_vel` (geometry_msgs/Twist) drives it');
    expect(readme).toContain('`/top_lidar/scan` from the top_lidar sensor');
    expect(readme).toContain('Touch sensors are Isaac contact sensors');
  });

  it('bolts a fixed base down and leaves the drive graph out without a drive', () => {
    const d = rover();
    d.robot!.base = 'fixed';
    d.robot!.drive = undefined;
    const usda = text(buildIsaacStage(d, geometry()).files[0].bytes);
    expect(usda).toContain('def PhysicsFixedJoint "root_joint"');
    expect(usda).not.toContain('ROS2SubscribeTwist');
    expect(usda).not.toContain('IsaacComputeOdometry');
  });
});

describe('xacro and MuJoCo', () => {
  it('writes a xacro beside the URDF with the Gazebo and control blocks behind arguments', () => {
    const d = doc();
    d.robot!.sensors = [defaultSensor('s3', 'imu', 'imu', body.id, [0, 0, 0])];
    const pkg = buildRobotPackage(d, geometry());
    const xacro = text(pkg.files.find((f) => f.name === 'urdf/test_rover.urdf.xacro')!.bytes);
    expect(xacro).toContain('xmlns:xacro="http://www.ros.org/wiki/xacro"');
    expect(xacro).toContain('<xacro:property name="package" value="test_rover"/>');
    expect(xacro).toContain('<mesh filename="package://${package}/meshes/visual/Body.obj"/>');
    expect(xacro).toMatch(/<xacro:if value="\$\(arg use_gazebo\)">\s*<gazebo reference="Body">/);
    expect(xacro).toMatch(/<xacro:if value="\$\(arg use_ros2_control\)">\s*<ros2_control/);
    expect(xacro).toContain('<parameters>$(find ${package})/config/controllers.yaml</parameters>');
    // The plain URDF has no xacro in it.
    const urdf = text(pkg.files.find((f) => f.name === 'urdf/test_rover.urdf')!.bytes);
    expect(urdf).not.toContain('xacro');
  });

  it('writes a MuJoCo model: nested bodies, joints, actuators, a loop as a connect, a camera and an IMU', () => {
    const d = doc();
    // Both joints drive (the shoulder standing in for a right wheel), and the base stands free, so it floats.
    d.robot!.drive = { kind: 'differential', roles: { j1: 'left', j2: 'right' } };
    d.robot!.base = 'free';
    d.robot!.joints.push({ ...defaultJoint('j4', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    d.robot!.sensors = [defaultSensor('s1', 'cam', 'camera', body.id, [50, 0, 10]), defaultSensor('s2', 'scan', 'lidar', body.id, [0, 0, 10]), defaultSensor('s3', 'imu', 'imu', body.id, [0, 0, 0])];
    const model = buildMjcfModel(d, geometry());
    expect(model.name).toBe('test_rover');
    // The default lidar sweeps 360 rays; MuJoCo gets 90 of them as rangefinders, the first looking back along -X, each reaching the lidar's 12 m.
    expect(model.warnings).toContainEqual(expect.stringContaining('"scan" sweeps 360 rays; MuJoCo gets 90 of them'));
    const names = model.files.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(['test_rover.xml', 'README.md', 'meshes/visual/Body.obj', 'meshes/collision/Body.stl']));
    const xml = text(model.files.find((f) => f.name === 'test_rover.xml')!.bytes);
    expect(xml).toMatch(/<site name="scan_ray0" pos="0 0 0.01" zaxis="-1 0 0" size="0.002"/);
    expect(xml.match(/<rangefinder /g)).toHaveLength(90);
    expect(xml).toContain('<rangefinder name="scan_89" site="scan_ray89" cutoff="12"/>');
    expect(xml).toContain('<mujoco model="Test_Rover">');
    expect(xml).toContain('<compiler angle="radian" meshdir="meshes" autolimits="true"/>');
    expect(xml).toContain('<mesh name="visual_Body_obj" file="visual/Body.obj"/>');
    // The base floats (there is a drive), its frame at the body's middle, 10 mm up; the wheel hangs from it 36 mm out with a hinge about Y, no range, and the rim a driven wheel has where its motor names no rotor; the arm's shoulder has a range in radians.
    expect(xml).toMatch(/<body name="Body" pos="0 0 0.01">\s*<freejoint name="root"\/>/);
    expect(xml).toMatch(/<body name="Left_wheel" pos="0 0.036 0">\s*<joint name="left_wheel_joint" type="hinge" axis="0 1 0" damping="0.001" frictionloss="0" armature="[0-9.e-]+"\/>/);
    expect(xml).toMatch(/<joint name="shoulder" type="hinge" axis="0 1 0" range="-1.570796 1.570796" limited="true"/);
    expect(xml).toMatch(/<inertial pos="0 0.004 0" mass="0.05" fullinertia="/);
    expect(xml).toContain('<geom type="mesh" mesh="visual_Body_obj" class="visual" material="color_ff8800"/>');
    expect(xml).toContain('<geom type="box" size="0.005 0.005 0.02" pos="0 0 0.02" class="collision" friction="0.8 0.005 0.0001"/>');
    // Actuators: the wheels velocity motors, which hold the speed they are told (mjcf.test.ts has the gain), with the effort and the speed as limits. The implicit integrator takes the gain and the damping at any size.
    expect(xml).toContain('integrator="implicitfast"');
    // The torque is held to what takes the heavier side to full speed in one step (I·v/dt), and the gain follows.
    expect(xml).toMatch(/<velocity name="left_wheel_joint_motor" joint="left_wheel_joint" kv="[0-9.e-]+" ctrlrange="-12.57 12.57" forcerange="-([0-9.e-]+) \1"\/>/);
    expect(xml).toMatch(/<velocity name="shoulder_motor" joint="shoulder" kv="[0-9.e-]+" ctrlrange="-1.571 1.571" forcerange="-([0-9.e-]+) \1"\/>/);
    expect(xml).not.toContain('<position');
    // The loop: arm and wheel pinned at the closing joint, given in the arm's frame (the wheel's center, 40 mm out and 10 down from the shoulder).
    expect(xml).toContain('<connect solref="0.004 1" body1="Arm_upper" body2="Left_wheel" anchor="0 0.04 -0.01"/>');
    // The camera 50 mm forward of the body's center, the IMU a site with a gyro and an accelerometer.
    expect(xml).toMatch(/<camera name="cam" pos="0.05 0 0.01" quat="0.5 0.5 -0.5 -0.5" fovy="/);
    expect(xml).toContain('<site name="imu" pos="0 0 0"');
    expect(xml).toContain('<gyro name="imu_gyro" site="imu"/>');
    // For a controller: every joint's position and velocity, the free base's orientation, turn rate and velocity, the home pose, and what a foot feels.
    expect(xml).toContain('<jointpos name="left_wheel_joint_pos" joint="left_wheel_joint"/>');
    expect(xml).toContain('<jointvel name="shoulder_vel" joint="shoulder"/>');
    expect(xml).toMatch(/<framequat name="base_quat" objtype="site" objname="base_site"\/>\s*<gyro name="base_gyro" site="base_site"\/>\s*<velocimeter name="base_vel" site="base_site"\/>/);
    expect(xml).toMatch(/<key name="home" qpos="0 0 0.01 1 0 0 0 0 0"\/>/);
    const touchy = buildMjcfModel(rover(), geometry());
    const txml = text(touchy.files.find((f) => f.name === 'test_rover.xml')!.bytes);
    // The touch sphere reaches half the wheel's diagonal: the whole tread face it sits on.
    expect(txml).toMatch(/<site name="tread_site" type="sphere" pos="[-0-9. ]+" size="0.0147"/);
    expect(txml).toContain('<touch name="tread" site="tread_site"/>');
    expect(touchy.touches).toEqual([{ name: 'tread', id: 's4' }]);
    // The scripts ride along, and a rover's drive.py reads drive.json.
    expect(touchy.files.map((f) => f.name)).toEqual(expect.arrayContaining(['drive.py', 'env.py', 'train.py', 'drive.json']));
    expect(text(touchy.files.find((f) => f.name === 'drive.py')!.bytes)).toContain('KIND = "rover"');
  });

  it('stands on a flat floor and leaves the scripts out when asked', () => {
    const d = rover();
    d.robot!.scripts = false;
    const pkg = buildMjcfModel(d, geometry());
    const xml = text(pkg.files.find((f) => f.name === 'test_rover.xml')!.bytes);
    expect(xml).toContain('<geom name="floor" type="plane" size="5 5 0.1" material="floor"');
    expect(pkg.files.some((f) => f.name.endsWith('.py'))).toBe(false);
  });

  it('welds an arm to the world and gives its joints position servos', () => {
    const xml = text(buildMjcfModel(doc(), geometry()).files.find((f) => f.name === 'test_rover.xml')!.bytes);
    expect(xml).not.toContain('<freejoint');
    // Damped so as not to overshoot, no more torque than the limit.
    expect(xml).toMatch(/<position name="shoulder_servo" joint="shoulder" kp="[0-9.e-]+" kv="[0-9.e-]+" forcerange="-([0-9.e-]+) \1"\/>/);
    // Full effort a tenth of a radian off target, as the Isaac Sim stage's drives have it, or as much as so light a part can take in a step.
    const [, kp, force] = xml.match(/<position name="shoulder_servo" joint="shoulder" kp="([0-9.e-]+)" kv="[0-9.e-]+" forcerange="-([0-9.e-]+) /)!.map(Number);
    expect(kp).toBeLessThanOrEqual(force / 0.1 + 1e-9);
    const q = ROBOTS.find((r) => r.file === 'quadruped')!.make();
    const walker = text(buildMjcfModel(q, new Map(linkNodes(q.scene).map((n) => [n.id, boxGeometry(n)]))).files.find((f) => f.name.endsWith('.xml') && !f.name.includes('/'))!.bytes);
    const [, hip, top] = walker.match(/<position name="Hip_rear_left_servo" joint="Hip_rear_left" kp="([0-9.e-]+)" kv="[0-9.e-]+" forcerange="-([0-9.e-]+) /)!.map(Number);
    expect(hip).toBeCloseTo(top / 0.1, 6);
    expect(xml).toMatch(/<position name="left_wheel_joint_servo" joint="left_wheel_joint" kp="[0-9.e-]+" kv="[0-9.e-]+" forcerange="-([0-9.e-]+) \1"\/>/);
  });
});

describe('driveForward', () => {
  it('reads the front off the wheel labels, +Y when they do not say', () => {
    expect(driveForward('differential', { left: [[-40, 0, 0]], right: [[40, 0, 0]] })).toEqual([0, 1, 0]);
    // Left wheels at +X: the robot faces -Y.
    expect(driveForward('differential', { left: [[8, 15, 0], [8, -22, 0]], right: [[-20, -22, 0], [-25, 15, 0]] })).toEqual([0, -1, 0]);
    expect(driveForward('ackermann', { left: [[0, 40, 0]], right: [[0, -40, 0]], 'steer-left': [[60, 40, 0]], 'steer-right': [[60, -40, 0]] })).toEqual([1, 0, 0]);
    expect(driveForward('mecanum', { 'front-left': [[-40, -50, 0]], 'front-right': [[40, -50, 0]], 'rear-left': [[-40, 50, 0]], 'rear-right': [[40, 50, 0]] })).toEqual([0, -1, 0]);
    expect(driveForward('differential', { left: [[0, 0, 0]], right: [[0, 0, 0]] })).toEqual([0, 1, 0]);
    expect(driveForward('differential', { left: [[-40, 0, 0]] })).toEqual([0, 1, 0]);
  });
});

describe('the footprint ROS expects', () => {
  const build = (file: string) => {
    const d = ROBOTS.find((r) => r.file === file)!.make();
    const geo = new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]));
    return { urdf: text(buildRobotPackage(d, geo).files.find((f) => f.name.endsWith('.urdf'))!.bytes), sdf: text(buildSdfModel(d, geo).files.find((f) => f.name === 'model.sdf')!.bytes) };
  };
  it('puts a base_footprint facing +X on the floor under a rover built facing +Y', () => {
    // The rover's body, and so its base frame, is 80 mm up.
    const { urdf, sdf } = build('rover');
    expect(urdf).toContain('<link name="base_footprint"/>');
    expect(urdf).toMatch(/<joint name="base_footprint_joint" type="fixed">\s*<parent link="base_footprint"\/>\s*<child link="Body"\/>\s*<origin xyz="0 0 0.08" rpy="0 0 -1.570796"\/>/);
    expect(urdf).toContain('<child_frame_id>base_footprint</child_frame_id>');
    expect(sdf).toContain('<frame name="base_footprint" attached_to="Body"><pose>0 0 -0.08 0 0 1.570796</pose></frame>');
    expect(sdf).toContain('<child_frame_id>base_footprint</child_frame_id>');
  });
  it('leaves an arm bolted down alone', () => {
    const { urdf, sdf } = build('arm');
    expect(urdf).not.toContain('base_footprint');
    expect(sdf).not.toContain('base_footprint');
  });
});

/** Every element whose children share a name with a sibling, as "parent > name": what SDF forbids, and so Gazebo in a URDF. (ros2_control lists a joint's interfaces by kind, not by name.) */
function siblingClashes(xml: string): string[] {
  const out: string[] = [];
  const walk = (e: XmlElement) => {
    const seen = new Set<string>();
    for (const c of e.children) {
      const name = c.attrs.name;
      // A plugin's name is the class it loads, which one model may load once per joint.
      if (name === undefined || c.name === 'plugin') continue;
      if (seen.has(name)) out.push(`${e.name} > ${name}`);
      seen.add(name);
    }
    e.children.filter((c) => c.name !== 'ros2_control').forEach(walk);
  };
  walk(xmlTree(new TextEncoder().encode(xml))!);
  return out;
}

/** Every name a MuJoCo model gives twice to one kind of thing: bodies, joints, sites, cameras, sensors, actuators. */
function mjcfClashes(xml: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (e: XmlElement, section: string) => {
    for (const c of e.children) {
      const kind = section || (c.name === 'freejoint' ? 'joint' : c.name);
      const key = `${kind}/${c.attrs.name}`;
      if (c.attrs.name !== undefined) {
        if (seen.has(key)) out.push(key);
        seen.add(key);
      }
      walk(c, section || (c.name === 'sensor' || c.name === 'actuator' ? c.name : ''));
    }
  };
  walk(xmlTree(new TextEncoder().encode(xml))!, '');
  return out;
}

/** Every prim of a USD stage that shares its name with a sibling, as its path. */
function usdClashes(usda: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const path: string[] = [];
  for (const line of usda.split('\n')) {
    const m = /^( *)def \w+ "([^"]+)"/.exec(line);
    if (!m) continue;
    path.length = m[1].length / 4;
    path.push(m[2]);
    const key = path.join('/');
    if (seen.has(key)) out.push(key);
    seen.add(key);
  }
  return out;
}

const file = (pkg: RobotPackage, name: RegExp): string => text(pkg.files.find((f) => name.test(f.name))!.bytes);

describe('names', () => {
  let mj: MainModule;
  beforeAll(async () => {
    mj = await loadMujoco();
  });
  const loads = (pkg: ReturnType<typeof buildMjcfModel>) => Simulation.load(mj, file(pkg, /\.xml$/), pkg.files.filter((f) => f.name.startsWith('meshes/')), pkg.drive).dispose();

  /**
   * Names the writers use themselves, and names they make from a link's, a joint's or a sensor's: the world and its
   * joint, the footprint, MuJoCo's free joint and base readings, the stage's scopes and a link's meshes, and what
   * comes of a sensor or a joint called "camera" (its frame, its optical frame, its readings, its rays).
   */
  const TAKEN = ['world', 'world joint', 'base_footprint', 'base_footprint joint', 'root', 'root joint', 'base', 'base site', 'base quat', 'base gyro', 'base vel', 'base acc', 'Joints', 'visual 0', 'collision 0', 'camera', 'camera joint', 'camera link', 'camera optical frame', 'camera optical joint', 'camera pos', 'camera vel', 'camera gyro', 'camera accel', 'camera site', 'camera 0', 'camera ray0', 'camera servo', 'floor', '__model__'];

  /** A robot that takes every one of those names three times over: for a link, for a joint, and for a sensor of every kind. */
  const hostile = (base: Robot['base']): { d: Doc; geo: Map<string, LinkGeometry> } => {
    const d = emptyDoc();
    d.name = 'Sun';
    const hub = node('hub00000', 'hub', [0, 0, 10], [40, 40, 20]);
    const parts = TAKEN.map((name, i) => node(`part${i}`, name, [60 + 30 * i, 0, 10], [20, 20, 20]));
    d.scene = [hub, ...parts];
    const joints = parts.map((part, i) => ({ ...defaultJoint(`j${i}`, TAKEN[(i + 1) % TAKEN.length], hub.id, part.id, [0, 0, 0]), axis: [0, 1, 0] as [number, number, number], ...(i < 2 ? { type: 'continuous' as const } : {}) }));
    const sensors = parts.flatMap((part, i) => SENSOR_KINDS.map((k) => ({ ...defaultSensor(`s${i}${k.id}`, TAKEN[(i + 2) % TAKEN.length], k.id, part.id, [0, 0, 0]), lidar: { samples: 4, hfov: 360, min: 100, max: 4000 } })));
    d.robot = { root: hub.id, base, links: [], joints, sensors, control: true, ...(base === 'free' ? { drive: { kind: 'differential', roles: { j0: 'left', j1: 'right' } } } : {}) };
    return { d, geo: new Map(d.scene.map((n) => [n.id, boxGeometry(n)])) };
  };

  it.each(['free', 'fixed'] as const)('are all different in every export of a %s robot named after the writers\' own names', (base) => {
    const { d, geo } = hostile(base);
    const ros = buildRobotPackage(d, geo);
    expect(siblingClashes(file(ros, /\.urdf$/))).toEqual([]);
    expect(siblingClashes(file(ros, /\.urdf\.xacro$/))).toEqual([]);
    // The robot is spawned into the world by its package's name.
    expect(siblingClashes(file(ros, /^worlds\//))).toEqual([]);
    expect([...file(ros, /^worlds\//).matchAll(/<(?:light|model)[^>]* name="([^"]+)"/g)].map((m) => m[1])).not.toContain(ros.name);
    const sdf = buildSdfModel(d, geo);
    expect(siblingClashes(file(sdf, /^model\.sdf$/))).toEqual([]);
    expect(siblingClashes(file(sdf, /^worlds\//))).toEqual([]);
    const usd = buildIsaacStage(d, geo);
    expect(usdClashes(file(usd, /\.usda$/))).toEqual([]);
    const mjcf = buildMjcfModel(d, geo);
    expect(mjcfClashes(file(mjcf, /\.xml$/))).toEqual([]);
    expect(() => loads(mjcf)).not.toThrow();
    // Each sensor keeps one name of its own in every format, which its topics and readings go by.
    for (const pkg of [ros, sdf]) {
      const topics = [...file(pkg, /\.urdf$|^model\.sdf$/).matchAll(/<sensor name="([^"]+)"/g)].map((m) => m[1]);
      expect(new Set(topics).size).toBe(d.robot!.sensors.length);
    }
  });

  it('keep the stage\'s and the world\'s own clear of a robot named after them', () => {
    for (const name of ['Sun', 'Dome', 'Ground', 'Looks', 'PhysicsMaterials', 'ROS2', 'physicsScene', 'sun', 'ground_plane']) {
      const d = rover();
      d.name = name;
      expect(usdClashes(file(buildIsaacStage(d, geometry()), /\.usda$/))).toEqual([]);
      const sdf = buildSdfModel(d, geometry());
      const world = file(sdf, /^worlds\//);
      // The model is included under its own name, beside the world's light and floor.
      const model = /<model name="([^"]+)"/.exec(file(sdf, /^model\.sdf$/))![1];
      expect([...world.matchAll(/<(?:light|model)[^>]* name="([^"]+)"/g)].map((m) => m[1])).not.toContain(model);
    }
  });

  it('leave a robot with nothing to clash as it was named', () => {
    const d = rover();
    const urdf = file(buildRobotPackage(d, geometry()), /\.urdf$/);
    for (const name of ['Body', 'Left_wheel', 'Arm_upper', 'front_cam_link', 'front_cam_optical_frame', 'top_lidar_link', 'imu_link', 'base_footprint']) expect(urdf).toContain(`<link name="${name}"`);
    // A sensor may share its link's name: they are different things in every format.
    d.robot!.sensors[2] = { ...d.robot!.sensors[2], name: 'Body' };
    for (const build of [buildRobotPackage, buildSdfModel, buildMjcfModel, buildIsaacStage]) {
      const out = file(build(d, geometry()), /\.urdf$|^model\.sdf$|^test_rover\.xml$|\.usda$/);
      expect(out).toMatch(/(<sensor name="Body" type="imu"|<site name="Body" |def IsaacImuSensor "Body")/);
    }
  });

  it('never has a follower name a joint the file does not hold', () => {
    const cases: Doc[] = [];
    // The leader fixed, closing a loop, left out, and following back: the checks stop these, the writers still write what loads.
    const fixed = doc();
    fixed.robot!.joints[0].type = 'fixed';
    fixed.robot!.joints[1].mimic = { joint: 'j1', multiplier: 1, offset: 0 };
    const loop = doc();
    loop.robot!.joints.push({ ...defaultJoint('j3', 'closing', arm.id, wheel.id, [0, 0, 0]) });
    loop.robot!.joints[1].mimic = { joint: 'j3', multiplier: 1, offset: 0 };
    const follower = doc();
    follower.robot!.joints[1] = { ...follower.robot!.joints[1], type: 'fixed', mimic: { joint: 'j1', multiplier: 1, offset: 0 } };
    const ring = doc();
    ring.robot!.joints[0].mimic = { joint: 'j2', multiplier: 1, offset: 0 };
    ring.robot!.joints[1].mimic = { joint: 'j1', multiplier: 1, offset: 0 };
    cases.push(fixed, loop, follower, ring);
    for (const d of cases) {
      const urdf = file(buildRobotPackage(d, geometry()), /\.urdf$/);
      const moving = new Set([...urdf.matchAll(/<joint name="([^"]+)" type="(?!fixed)/g)].map((m) => m[1]));
      for (const m of urdf.matchAll(/<mimic joint="([^"]+)"/g)) expect(moving).toContain(m[1]);
      const usda = file(buildIsaacStage(d, geometry()), /\.usda$/);
      for (const m of usda.matchAll(/referenceJoint = <[^>]*\/([^/>]+)>/g)) expect(usda).toMatch(new RegExp(`def Physics(Revolute|Prismatic)Joint "${m[1]}"`));
      expect(() => loads(buildMjcfModel(d, geometry()))).not.toThrow();
    }
  });
});

describe('odd numbers', () => {
  let mj: MainModule;
  beforeAll(async () => {
    mj = await loadMujoco();
  });

  /** Ways a robot's numbers can be left: each takes a robot and zeroes or upsets one kind of figure in it. */
  const UPSETS: Record<string, (r: Robot) => void> = {
    'no effort': (r) => r.joints.forEach((j) => (j.effort = 0)),
    'no velocity': (r) => r.joints.forEach((j) => (j.velocity = 0)),
    'no damping or friction': (r) => r.joints.forEach((j) => Object.assign(j, { damping: 0, friction: 0 })),
    'limits at zero': (r) => r.joints.forEach((j) => Object.assign(j, { lower: 0, upper: 0 })),
    'limits the wrong way round': (r) => r.joints.forEach((j) => Object.assign(j, { lower: 30, upper: -30 })),
    'negative figures': (r) => r.joints.forEach((j) => Object.assign(j, { effort: -1, velocity: -1, damping: -1, friction: -1 })),
    'no friction on any link': (r) => r.links.forEach((l) => (l.friction = 0)),
    'weightless links': (r) => r.links.forEach((l) => (l.mass = { kind: 'measured', grams: 0 })),
    'empty sensors': (r) => r.sensors.forEach((x) => Object.assign(x, { rate: 0, camera: { hfov: 0, width: 0, height: 0, near: 0, far: 0 }, lidar: { samples: 0, hfov: 0, min: 0, max: 0 } })),
    'one-ray lidars and one-pixel cameras': (r) => r.sensors.forEach((x) => Object.assign(x, { camera: { ...x.camera, width: 1, height: 1, hfov: 180 }, lidar: { ...x.lidar, samples: 1 } })),
    'followers by nothing': (r) => r.joints.slice(1).forEach((j) => (r.drive?.roles[j.id] ? null : (j.mimic = { joint: r.joints[0].id, multiplier: 0, offset: 0 }))),
  };

  it.each(Object.keys(UPSETS))('write no NaN or Infinity into any export: %s', (upset) => {
    for (const { make } of ROBOTS) {
      const d = make();
      UPSETS[upset](d.robot!);
      const geo = new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]));
      const mjcf = buildMjcfModel(d, geo);
      for (const pkg of [buildRobotPackage(d, geo), buildSdfModel(d, geo), mjcf, buildIsaacStage(d, geo)]) {
        for (const f of pkg.files.filter((f) => /\.(urdf|xacro|sdf|xml|usda|json|yaml)$/.test(f.name))) {
          const bad = text(f.bytes).split('\n').filter((l) => /NaN|Infinity/.test(l));
          expect(bad, `${d.name}, ${f.name}`).toEqual([]);
        }
      }
      // What the checks let through, MuJoCo takes, and still has numbers after a moment of it.
      const props = new Map([...geo].map(([id, g]) => [id, g.props]));
      if (checkRobot(d, props).some((p) => p.level === 'error')) continue;
      const sim = Simulation.load(mj, file(mjcf, /\.xml$/), mjcf.files.filter((f) => f.name.startsWith('meshes/')), mjcf.drive);
      sim.drive(1, 1);
      sim.step(0.1);
      expect([...sim.poses()].every(Number.isFinite), d.name).toBe(true);
      sim.dispose();
    }
  });
});

describe('what goes beside the robot', () => {
  it('adds the package to Gazebo\'s resource path without dropping what was on it', () => {
    const launch = file(buildRobotPackage(rover(), geometry()), /gazebo\.launch\.py$/);
    expect(launch).not.toMatch(/SetEnvironmentVariable\(\s*'GZ_SIM_RESOURCE_PATH'/);
    expect(launch).toMatch(/AppendEnvironmentVariable\(\s*'GZ_SIM_RESOURCE_PATH'/);
    expect(launch).toMatch(/from launch\.actions import [^\n]*AppendEnvironmentVariable/);
  });

  it('points Isaac Sim users at the stage export, which needs no setting up', () => {
    const readme = file(buildRobotPackage(rover(), geometry()), /README\.md$/);
    expect(readme).toContain('Isaac Sim stage');
    expect(readme).not.toMatch(/drive\s+gains/);
  });

  it('reads where the robot starts only after MuJoCo has worked it out', () => {
    const drive = file(buildMjcfModel(rover(), geometry()), /drive\.py$/);
    expect(drive.indexOf('mj_forward(')).toBeGreaterThan(-1);
    expect(drive.indexOf('mj_forward(')).toBeLessThan(drive.indexOf('subtree_com['));
  });
});

describe('the motors of a loop', () => {
  const linkage = () => ROBOTS.find((r) => r.file === 'linkage')!.make();
  /** The linkage as it is first built: every joint with a motor. */
  const built = () => {
    const d = linkage();
    d.robot = { ...d.robot!, joints: d.robot!.joints.map(({ passive: _passive, ...j }) => j) };
    return d;
  };
  const ids = (d: Doc) => linkNodes(d.scene).map((n) => n.id);
  const named = (d: Doc, name: string) => d.robot!.joints.find((j) => j.name === name)!;
  const geo = (d: Doc) => new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]));

  it('finds the loop whose joints all still have a motor, and none once one is passive or follows', () => {
    const d = built();
    expect(openLoops(d.robot!, ids(d)).map((loop) => loop.map((j) => j.name).sort())).toEqual([['Closing joint', 'Coupler joint', 'Crank joint', 'Rocker joint']]);
    expect(openLoops(linkage().robot!, ids(d))).toEqual([]);
    // A robot whose joints get no controllers has no motors to pull the loop apart.
    expect(openLoops({ ...d.robot!, control: false }, ids(d))).toEqual([]);
    // A design from before, with its followers set, is not asked again.
    const followed = { ...d.robot!, joints: d.robot!.joints.map((j) => (j.name === 'Rocker joint' ? { ...j, mimic: { joint: named(d, 'Crank joint').id, multiplier: 1, offset: 0 } } : j)) };
    expect(openLoops(followed, ids(d))).toEqual([]);
  });

  it('finds a loop added to a linkage whose motors were already picked, whatever joint the two share', () => {
    const d = palletizer();
    expect(openLoops(d.robot!, ids(d))).toEqual([]);
    const added = ['Elbow', 'Upper rod joint', 'Wrist joint', 'Upper rod end'];
    d.robot = { ...d.robot!, joints: d.robot!.joints.map(({ passive, ...j }) => (passive && !added.includes(j.name) ? { ...j, passive } : j)) };
    expect(openLoops(d.robot, ids(d)).map((loop) => loop.map((j) => j.name).sort())).toEqual([['Elbow', 'Elbow plate joint', 'Upper rod end', 'Upper rod joint', 'Wrist joint']]);
  });

  it('makes every joint round the loop passive but the motors picked, and a passive joint starts where the loop puts it', () => {
    const d = built();
    d.robot!.joints = d.robot!.joints.map((j) => (j.name === 'Rocker joint' ? { ...j, start: 10 } : j));
    const all = d.robot!.joints.map((j) => j.id);
    const answered = withMotors(d.robot!, all, [named(d, 'Crank joint').id]);
    expect(answered.joints.map((j) => [j.name, j.passive ?? false, j.start])).toEqual([
      ['Crank joint', false, undefined],
      ['Rocker joint', true, undefined],
      ['Coupler joint', true, undefined],
      ['Closing joint', true, undefined],
    ]);
    expect(openLoops(answered, ids(d))).toEqual([]);
    // Picked again as a motor, a joint is one.
    expect(withMotors(answered, all, all).joints.every((j) => !j.passive)).toBe(true);
  });

  it('takes a loop no motor moves as answered, and exports it with no controller at all', () => {
    const d = built();
    const all = d.robot!.joints.map((j) => j.id);
    d.robot = withMotors(d.robot!, all, []);
    expect(d.robot.joints.every((j) => j.passive)).toBe(true);
    expect(openLoops(d.robot, ids(d))).toEqual([]);
    const ros = buildRobotPackage(d, geo(d));
    const urdf = text(ros.files.find((f) => f.name.endsWith('.urdf'))!.bytes);
    expect(urdf).not.toMatch(/<ros2_control/);
    expect(ros.files.some((f) => f.name === 'config/controllers.yaml')).toBe(false);
    expect(text(buildSdfModel(d, geo(d)).files.find((f) => f.name === 'model.sdf')!.bytes)).not.toMatch(/JointPositionController/);
    expect(text(buildMjcfModel(d, geo(d)).files.find((f) => f.name.endsWith('.xml'))!.bytes)).not.toMatch(/<position /);
    expect(() => buildIsaacStage(d, geo(d))).not.toThrow();
  });

  it('closes the loop on a passive hinge, so that a joint with a motor stays in the tree', () => {
    const d = built();
    const all = d.robot!.joints.map((j) => j.id);
    // The motor on the joint that would have closed the loop: the passive hinge into the same link closes it instead.
    const moved = withMotors(d.robot!, all, [named(d, 'Closing joint').id]);
    const tree = spanningTree(moved, ids(d));
    expect(tree.loops.map((j) => j.name)).toEqual(['Coupler joint']);
    expect(tree.parentJoint.get(named(d, 'Closing joint').child)?.name).toBe('Closing joint');
    expect(motorsOnLoopJoints(moved, ids(d), all)).toEqual([]);
    // Both joints into the coupler with a motor: one of them has to close the loop, and cannot carry its motor.
    const both = withMotors(d.robot!, all, [named(d, 'Closing joint').id, named(d, 'Coupler joint').id]);
    expect(motorsOnLoopJoints(both, ids(d), all).map((j) => j.name)).toEqual(['Closing joint']);
  });

  it("asks Gazebo for its iterative solver in the worlds of a robot with a loop, and leaves the others' worlds alone", () => {
    const d = linkage();
    const world = (pkg: RobotPackage) => text(pkg.files.find((f) => f.name.startsWith('worlds/'))!.bytes);
    for (const pkg of [buildRobotPackage(d, geo(d)), buildSdfModel(d, geo(d))]) expect(world(pkg)).toContain('<dart><solver><solver_type>pgs</solver_type></solver></dart></physics>');
    const rover = ROBOTS.find((r) => r.file === 'rover')!.make();
    for (const pkg of [buildRobotPackage(rover, geo(rover)), buildSdfModel(rover, geo(rover))]) expect(world(pkg)).not.toContain('<dart>');
  });

  it('gives a passive joint no actuator and no controller in any export', () => {
    const d = linkage();
    const ros = buildRobotPackage(d, geo(d));
    const urdf = text(ros.files.find((f) => f.name.endsWith('.urdf'))!.bytes);
    const control = urdf.slice(urdf.indexOf('<ros2_control'), urdf.indexOf('</ros2_control>'));
    expect([...control.matchAll(/<joint name="([^"]+)"/g)].map((m) => m[1])).toEqual(['Crank_joint']);
    // Every joint is still in the URDF, for its state to be published.
    expect([...urdf.matchAll(/<joint name="([^"]+)" type="revolute"/g)].map((m) => m[1]).sort()).toEqual(['Closing_joint', 'Coupler_joint', 'Crank_joint', 'Rocker_joint']);
    expect(text(ros.files.find((f) => f.name === 'config/controllers.yaml')!.bytes)).toMatch(/joints:\n\s+- Crank_joint\n\s+command_interfaces/);
    const sdf = text(buildSdfModel(d, geo(d)).files.find((f) => f.name === 'model.sdf')!.bytes);
    expect([...sdf.matchAll(/JointPositionController">\s*<joint_name>([^<]+)/g)].map((m) => m[1])).toEqual(['Crank_joint']);
    const mjcf = text(buildMjcfModel(d, geo(d)).files.find((f) => f.name.endsWith('.xml'))!.bytes);
    const actuators = mjcf.slice(mjcf.indexOf('<actuator>'), mjcf.indexOf('</actuator>'));
    expect([...actuators.matchAll(/joint="([^"]+)"/g)].map((m) => m[1])).toEqual(['Crank_joint']);
    // No follower either: the loop itself moves them.
    const equality = mjcf.slice(mjcf.indexOf('<equality>'), mjcf.indexOf('</equality>'));
    expect([...equality.matchAll(/<(connect|joint) /g)].map((m) => m[1])).toEqual(['connect']);
    const usd = text(buildIsaacStage(d, geo(d)).files.find((f) => f.name.endsWith('.usda'))!.bytes);
    const stiffness = Object.fromEntries([...usd.matchAll(/def PhysicsRevoluteJoint "([^"]+)"[\s\S]*?physics:stiffness = ([-0-9.e]+)/g)].map((m) => [m[1], Number(m[2])]));
    expect(stiffness.Crank_joint).toBeGreaterThan(0);
    expect([stiffness.Rocker_joint, stiffness.Coupler_joint, stiffness.Closing_joint]).toEqual([0, 0, 0]);
  });

  it("pins the joint that closes a loop where it is on its child in the Isaac stage, not at the child's own joint", () => {
    const d = linkage();
    const usd = text(buildIsaacStage(d, geo(d)).files.find((f) => f.name.endsWith('.usda'))!.bytes);
    const closing = usd.slice(usd.indexOf('def PhysicsRevoluteJoint "Closing_joint"'));
    // On the rocker 100 mm up from its hinge; on the coupler 100 mm along from the crank's pin, where its frame is.
    expect(closing).toMatch(/point3f physics:localPos0 = \(0, 0, 0\.1\)/);
    expect(closing).toMatch(/point3f physics:localPos1 = \(0, 0\.1, 0\)/);
  });

  it("writes a parallelogram's passive joints following its motor in the URDF, and leaves Gazebo and the simulators to close the loop", () => {
    const d = linkage();
    const ros = buildRobotPackage(d, geo(d));
    const mimics = (name: string) =>
      Object.fromEntries([...text(ros.files.find((f) => f.name === name)!.bytes).matchAll(/<joint name="([^"]+)"[^>]*>(?:(?!<\/joint>)[\s\S])*?<mimic joint="([^"]+)" multiplier="([^"]+)" offset="([^"]+)"/g)].map((m) => [m[1], { leader: m[2], multiplier: Number(m[3]), offset: Number(m[4]) }]));
    for (const file of ['urdf/reference_linkage.urdf', 'urdf/reference_linkage.urdf.xacro']) {
      const found = mimics(file);
      expect(Object.keys(found).sort(), file).toEqual(['Coupler_joint', 'Rocker_joint']);
      expect(found.Rocker_joint.leader).toBe('Crank_joint');
      expect(found.Rocker_joint.multiplier).toBeCloseTo(1, 4);
      expect(found.Coupler_joint.multiplier).toBeCloseTo(-1, 4);
      expect(Math.abs(found.Coupler_joint.offset)).toBeLessThan(1e-3);
    }
    // Read as RViz reads it, with the crank turned and the others following: the loop stays closed, the pin the
    // rocker carries staying on the coupler where it was. Every frame is parallel to the design's, so each
    // joint is a shift and a turn about its axis.
    const urdf = xmlTree(ros.files.find((f) => f.name === 'urdf/reference_linkage.urdf')!.bytes)!;
    const vec = (t?: string) => (t ?? '0 0 0').split(/\s+/).map(Number) as [number, number, number];
    const joints = new Map(
      urdf.children
        .filter((c) => c.name === 'joint')
        .map((j) => {
          const child = (tag: string) => j.children.find((c) => c.name === tag);
          return [child('child')!.attrs.link, { name: j.attrs.name, parent: child('parent')!.attrs.link, origin: vec(child('origin')?.attrs.xyz), axis: vec(child('axis')?.attrs.xyz), mimic: child('mimic')?.attrs }] as const;
        }),
    );
    type Pose = { r: number[][]; t: number[] };
    const turn = (axis: number[], a: number): number[][] => {
      const [x, y, z] = axis;
      const [c, s, k] = [Math.cos(a), Math.sin(a), 1 - Math.cos(a)];
      return [
        [c + x * x * k, x * y * k - z * s, x * z * k + y * s],
        [y * x * k + z * s, c + y * y * k, y * z * k - x * s],
        [z * x * k - y * s, z * y * k + x * s, c + z * z * k],
      ];
    };
    const mul = (m: number[][], v: number[]) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
    const mm = (a: number[][], b: number[][]) => a.map((row) => [0, 1, 2].map((k) => row[0] * b[0][k] + row[1] * b[1][k] + row[2] * b[2][k]));
    const at = (link: string, crank: number): Pose => {
      const j = joints.get(link);
      if (!j) return { r: turn([0, 0, 1], 0), t: [0, 0, 0] };
      const up = at(j.parent, crank);
      const angle = j.name === 'Crank_joint' ? crank : j.mimic ? Number(j.mimic.multiplier) * crank + Number(j.mimic.offset) : 0;
      const t = mul(up.r, j.origin).map((v, i) => v + up.t[i]);
      return { r: mm(up.r, turn(j.axis, angle)), t };
    };
    const pinLink = joints.get('Closing_joint_pin') ? 'Closing_joint_pin' : [...joints.entries()].find(([, j]) => j.name === 'Closing_joint')![0];
    const coupler = [...joints.entries()].find(([, j]) => j.name === 'Coupler_joint')![0];
    const pinAt = (crank: number) => at(pinLink, crank).t;
    const zero = at(coupler, 0);
    // The pin in the coupler's frame, as it stands at the start.
    const onCoupler = [0, 1, 2].map((k) => [0, 1, 2].reduce((sum, i) => sum + zero.r[i][k] * (pinAt(0)[i] - zero.t[i]), 0));
    for (const crank of [-0.6, -0.3, 0.3, 0.6]) {
      const c = at(coupler, crank);
      const there = mul(c.r, onCoupler).map((v, i) => v + c.t[i]);
      expect(Math.hypot(...there.map((v, i) => v - pinAt(crank)[i])), `crank at ${crank} rad`).toBeLessThan(1e-5);
    }
    // Gazebo is handed the description without them, and the joint that closes the loop follows nothing.
    const launch = text(ros.files.find((f) => f.name === 'launch/gazebo.launch.py')!.bytes);
    expect(launch).toMatch(/for joint in \['Rocker_joint', 'Coupler_joint'\]|for joint in \['Coupler_joint', 'Rocker_joint'\]/);
    // The design is not touched, and the other exports are as before: their simulators close the loop.
    expect(d.robot!.joints.filter((j) => j.mimic)).toEqual([]);
    expect(text(buildSdfModel(d, geo(d)).files.find((f) => f.name === 'model.sdf')!.bytes)).not.toContain('<mimic');
    const mjcf = text(buildMjcfModel(d, geo(d)).files.find((f) => f.name.endsWith('.xml'))!.bytes);
    expect(mjcf.slice(mjcf.indexOf('<equality>'), mjcf.indexOf('</equality>'))).not.toContain('<joint ');
  });

  it('does not warn that nothing can move a passive joint with no effort', () => {
    const d = linkage();
    d.robot!.joints = d.robot!.joints.map((j) => (j.passive ? { ...j, effort: 0 } : j));
    const props = new Map([...geo(d)].map(([id, g]) => [id, g.props]));
    expect(checkRobot(d, props).filter((p) => /nothing can move it/.test(p.text))).toEqual([]);
  });
});

describe("a link's friction against the floor", () => {
  // Each simulator joins two surfaces' figures its own way (MuJoCo the larger, Gazebo the smaller, PhysX their
  // average): every export is written so that the link's figure is what holds on the floor it comes with.
  const geo = (d: Doc) => new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]));

  it("gives MuJoCo's collision shapes the priority over the floor, for every robot", () => {
    for (const { make } of ROBOTS) {
      const d = make();
      const xml = file(buildMjcfModel(d, geo(d)), /\.xml$/);
      expect(xml).toContain('<default class="collision"><geom group="3" conaffinity="0" priority="1" ');
      expect(xml.match(/<geom name="floor"[^>]*>/)![0]).not.toContain('priority');
    }
  });

  it("has Isaac Sim multiply two surfaces' figures, the floor's being 1, for every robot", () => {
    for (const { make } of ROBOTS) {
      const d = make();
      const usd = file(buildIsaacStage(d, geo(d)), /\.usda$/);
      const materials = [...usd.matchAll(/def Material "(friction_[0-9_]+(?:_firm)?)" \(\s*prepend apiSchemas = \["PhysicsMaterialAPI", "PhysxMaterialAPI"\]\s*\)\s*\{([^}]*)\}/g)];
      expect(materials.length).toBeGreaterThan(0);
      expect(materials.length).toBe(usd.match(/def Material "friction_/g)!.length);
      for (const [, , body] of materials) expect(body).toContain('uniform token physxMaterial:frictionCombineMode = "multiply"');
      // The floor has a material of its own, of friction 1, that a world of the user's own replaces.
      const floor = /def Material "floor" \(\s*prepend apiSchemas = \["PhysicsMaterialAPI", "PhysxMaterialAPI"\]\s*\)\s*\{([^}]*)\}/.exec(usd)![1];
      expect(floor).toContain('float physics:staticFriction = 1\n');
      expect(floor).toContain('uniform token physxMaterial:frictionCombineMode = "multiply"');
      expect(usd).toMatch(/def Plane "collision" \([^)]*\)\s*\{\s*uniform token axis = "Z"\s*rel material:binding:physics = <\/World\/PhysicsMaterials\/floor>/);
    }
  });

  it("has Isaac Sim's contacts give under the robot as MuJoCo's do, and not the floor's", () => {
    for (const { file: name, make } of ROBOTS) {
      const d = make();
      const usd = file(buildIsaacStage(d, geo(d)), /\.usda$/);
      const weight = [...usd.matchAll(/float physics:mass = (\S+)/g)].reduce((sum, m) => sum + Number(m[1]), 0) - 0.0001 * (usd.includes('def Xform "base_footprint"') ? 1 : 0);
      const materials = [...usd.matchAll(/def Material "(friction_[0-9_]+(?:_firm)?|floor)" \(\s*prepend apiSchemas = \["PhysicsMaterialAPI", "PhysxMaterialAPI"\]\s*\)\s*\{([^}]*)\}/g)];
      for (const [, which, body] of materials) {
        const stiffness = /compliantContactStiffness = (\S+)/.exec(body);
        const damping = /compliantContactDamping = (\S+)/.exec(body);
        // The floor does not give, nor a track's wheels (see the next test).
        if (which === 'floor' || which.endsWith('_firm')) {
          expect(stiffness, name).toBeNull();
          expect(damping, name).toBeNull();
          continue;
        }
        // The robot's whole weight would sink a point of it 1 mm, damped critically.
        expect(Number(stiffness![1]) / ((weight * 9.81) / 0.001), name).toBeCloseTo(1, 3);
        expect(Number(damping![1]) / Math.sqrt(Number(stiffness![1]) * weight), name).toBeCloseTo(1, 3);
        expect(body).not.toContain('AccelerationSpring');
      }
    }
  });

  it("holds a track's wheels firm in Isaac Sim, and only them", () => {
    for (const { file: name, make } of ROBOTS) {
      const d = make();
      const usd = file(buildIsaacStage(d, geo(d)), /\.usda$/);
      // Each body and the physics material its collisions are bound to.
      const bound = usd.split(/(?=def Xform ")/).flatMap((part) => {
        const body = /^def Xform "([^"]+)"/.exec(part)?.[1];
        const material = /rel material:binding:physics = <\/World\/PhysicsMaterials\/([^>]+)>/.exec(part)?.[1];
        return body && material && material !== 'floor' ? [[body, material]] : [];
      });
      expect(bound.length, name).toBeGreaterThan(0);
      for (const [body, material] of bound) expect(material.endsWith('_firm'), `${name} ${body}`).toBe(/^Track_.+_wheel_\d+$/.test(body));
      expect(bound.some(([, material]) => material.endsWith('_firm')), name).toBe(name === 'tracked');
    }
  });

  it("stands a track's wheels, and those of a skid-steer side of three or more, on springs in MuJoCo that share the robot's weight alike, and only them", () => {
    // A six-wheeled rover, and the same with its right middle wheel out of the drive: a side of two keeps its wheels as they were.
    const six = sixWheeledRover();
    const five = sixWheeledRover();
    const middle = five.robot!.joints.find((j) => j.name === 'Wheel right middle joint')!;
    five.robot = { ...five.robot!, drive: { ...five.robot!.drive!, roles: Object.fromEntries(Object.entries(five.robot!.drive!.roles).filter(([j]) => j !== middle.id)) } };
    const cases = [...ROBOTS.map(({ file: name, make }) => ({ name, d: make() })), { name: 'six', d: six }, { name: 'five', d: five }];
    const expected: Record<string, RegExp | null> = { tracked: /^Track_.+_wheel_\d+$/, six: /^Wheel_(left|right)_(back|middle|front)$/, five: /^Wheel_left_(back|middle|front)$/ };
    for (const { name, d } of cases) {
      const xml = file(buildMjcfModel(d, geo(d)), /\.xml$/);
      const weight = [...xml.matchAll(/<inertial [^>]*mass="([^"]+)"/g)].reduce((sum, m) => sum + Number(m[1]), 0) * 9.81;
      // Each body and the spring it rides, if any: the first joint written in it.
      const sprung = [...xml.matchAll(/<body name="([^"]+)"[^>]*>\s*<joint name="([^"]+)_spring" type="slide" axis="0 0 1" stiffness="([^"]+)" springref="([^"]+)" damping="([^"]+)" armature="([^"]+)"\/>\s*<joint name="([^"]+)"[^>]*\/>\s*<inertial [^>]*mass="([^"]+)"/g)];
      expect(sprung.length, name).toBe({ tracked: 16, six: 6, five: 3 }[name] ?? 0);
      expect(xml.match(/_spring"/g)?.length ?? 0, name).toBe(sprung.length);
      // A wheel's own joint keeps its name, its motor and its readings; its spring has none of either.
      for (const [, , spring] of sprung) {
        expect(xml, name).not.toMatch(new RegExp(`(joint|name)="${spring}_spring_`));
        if (name !== 'tracked') expect(xml, name).toContain(`<velocity name="${spring}_motor" joint="${spring}"`);
        if (name !== 'tracked') expect(xml, name).toContain(`<jointpos name="${spring}_pos" joint="${spring}"/>`);
      }
      expect(xml, name).not.toMatch(/joint="[^"]+_spring"/);
      for (const [, body, spring, k, ref, c, armature, hinge, mass] of sprung) {
        expect(body, name).toMatch(expected[name]!);
        expect(spring, name).toBe(hinge);
        // Pressed by an even share of the weight (among all the drive's wheels: five for the five), less the wheel's
        // own, the spring stands the wheel where it was designed.
        const share = weight / (name === 'five' ? 5 : sprung.length);
        expect((-Number(ref) * Number(k) + Number(mass) * 9.81) / share, body).toBeCloseTo(1, 2);
        expect(Number(k) * 0.001, body).toBeLessThanOrEqual(share * 1.001);
        expect(Number(armature) / (share / 9.81), body).toBeCloseTo(0.5, 2);
        expect(Number(c) / (2 * Math.sqrt(Number(k) * (Number(mass) + Number(armature)))), body).toBeCloseTo(1, 2);
      }
      // The home pose names every joint, the springs' too.
      const key = xml.match(/<key name="home" qpos="([^"]+)"/)![1].split(' ').length;
      const joints = (xml.match(/<joint name=/g)?.length ?? 0) + (xml.includes('<freejoint') ? 6 : 0);
      expect(key, name).toBe(joints + (xml.includes('<freejoint') ? 1 : 0));
    }
  });

  it("gives Gazebo's floor a friction no link's reaches, in the SDF model's world and the ROS package's", () => {
    const d = ROBOTS.find((r) => r.file === 'rover')!.make();
    for (const pkg of [buildSdfModel(d, geo(d)), buildRobotPackage(d, geo(d))]) {
      expect(file(pkg, /^worlds\/.*\.sdf$/)).toContain('<plane><normal>0 0 1</normal><size>100 100</size></plane></geometry><surface><friction><ode><mu>100</mu><mu2>100</mu2></ode></friction></surface>');
    }
  });
});

describe('the friction of a wheel that skids', () => {
  const geo = (d: Doc) => new Map(linkNodes(d.scene).map((n) => [n.id, boxGeometry(n)]));
  const made = (which: string) => {
    const d = ROBOTS.find((r) => r.file === which)!.make();
    return { urdf: file(buildRobotPackage(d, geo(d)), /\.urdf$/), sdf: file(buildSdfModel(d, geo(d)), /^model\.sdf$/) };
  };

  it("lays a differential drive's wheels' friction along their diagonals for Gazebo, in a frame that does not turn with the wheel", () => {
    const { urdf, sdf } = made('rover');
    // The rover's axles lie along X and it rolls along Y: the diagonal between them, in the body's frame, at 1/√2 of the wheel's friction of 1.
    const surfaces = [...sdf.matchAll(/<link name="(Wheel_[a-z_]+)">[\s\S]*?<surface><friction><ode><mu>([^<]+)<\/mu><mu2>([^<]+)<\/mu2><fdir1 gz:expressed_in="([^"]+)">([^<]+)<\/fdir1>/g)].map((m) => m.slice(1));
    expect(surfaces).toHaveLength(4);
    for (const [, mu, mu2, frame, along] of surfaces) {
      expect([mu, mu2, frame]).toEqual(['0.707107', '0.707107', 'Body']);
      const [x, y, z] = along.split(' ').map(Number);
      expect([Math.abs(x), Math.abs(y), z]).toEqual([1, 1, 0]);
    }
    expect(sdf).toContain('<sdf version="1.11" xmlns:gz="http://gazebosim.org/schema">');
    // The body keeps its friction as it was.
    expect(sdf).toMatch(/<collision name="Body_collision">[\s\S]*?<surface><friction><ode><mu>[^<]+<\/mu><mu2>[^<]+<\/mu2><\/ode>/);
    // In the ROS package Gazebo folds the body into its footprint, so the direction is told in the footprint's frame, as Gazebo's own element.
    const blocks = [...urdf.matchAll(/<gazebo reference="(Wheel_[a-z_]+)">\s*<collision><surface><friction><ode><mu>0.707107<\/mu><mu2>0.707107<\/mu2><fdir1 gz:expressed_in="base_footprint">([^<]+)<\/fdir1>/g)];
    expect(blocks).toHaveLength(4);
    for (const [, , along] of blocks) expect(along.split(' ').map((v) => Math.abs(Number(v)))).toEqual([1, 1, 0]);
    expect(urdf).toContain('<robot name="Reference_rover" xmlns:gz="http://gazebosim.org/schema">');
    expect(urdf).not.toMatch(/<gazebo reference="Wheel_[a-z_]+">\s*<mu1>/);
  });

  it('stands every wheel on a ridge round its middle for Gazebo, the same in the SDF model and the ROS package', () => {
    for (const which of ['rover', 'long']) {
      const { urdf, sdf } = made(which);
      // The wheel's own cylinder 4 mm low, clear of the floor, and a ridge of the full radius a fortieth of its width: both with the wheel's friction.
      const wheels = [...sdf.matchAll(/<link name="(Wheel_[a-z_]+)">([\s\S]*?)<\/link>/g)];
      expect(wheels).toHaveLength(4);
      for (const [, name, link] of wheels) {
        const shapes = [...link.matchAll(/<collision name="([^"]+)">\s*<pose>([^<]+)<\/pose>\s*<geometry><cylinder><radius>([^<]+)<\/radius><length>([^<]+)<\/length><\/cylinder><\/geometry>\s*(<surface>.*<\/surface>)/g)].map((m) => m.slice(1));
        // Named as Gazebo names the collisions of a link it reads from a URDF: the first, then numbered.
        expect(shapes.map(([collision, , radius, length]) => [collision, Number(radius), Number(length)])).toEqual([
          [`${name}_collision`, 0.046, 0.04],
          [`${name}_collision_1`, 0.05, 0.001],
        ]);
        expect(shapes[0][1]).toBe(shapes[1][1]);
        expect(shapes[0][4]).toBe(shapes[1][4]);
        expect(shapes[0][4]).toContain('fdir1');
      }
      const inUrdf = [...urdf.matchAll(/<link name="Wheel_[a-z_]+">([\s\S]*?)<\/link>/g)].map(([, link]) => [...link.matchAll(/<collision>\s*<origin xyz="0 0 0" rpy="0 1.570796 0"\/>\s*<geometry><cylinder radius="([^"]+)" length="([^"]+)"\/>/g)].map((m) => [Number(m[1]), Number(m[2])]));
      expect(inUrdf).toEqual(Array(4).fill([[0.046, 0.04], [0.05, 0.001]]));
    }
    // A wheel that does not slide stands on the ridge too: a rover's two, and a car's four, the ones that roll free with the driven ones.
    const cylinders = (xml: string) => [...xml.matchAll(/<cylinder(?:><radius>| radius=")([0-9.]+)/g)].map((m) => Number(m[1]));
    for (const which of ['two', 'car']) {
      const { urdf, sdf } = made(which);
      const pairs = which === 'car' ? 4 : 2;
      const [low, whole] = which === 'car' ? [0.041, 0.045] : [0.046, 0.05];
      for (const xml of [sdf, urdf]) expect(cylinders(xml)).toEqual(Array(pairs).fill([low, whole]).flat());
      // Its friction is the wheel's own, the same every way: no direction is laid for a wheel that only rolls.
      expect(sdf).not.toContain('fdir1');
    }
    // Nothing that is not a wheel on a cylinder does: a mecanum wheel's rollers are written as they were (a track's wheels: below).
    for (const which of ['mecanum', 'arm', 'quadruped', 'linkage']) expect(made(which).sdf).not.toMatch(/<collision name="[^"]+_collision_1">\s*(<pose>[^<]*<\/pose>\s*)?<geometry><cylinder><radius>[^<]+<\/radius><length>0\.00/);
  });

  it('has a touch sensor on a wheel feel the ridge it stands on as well as the rest of it', () => {
    const d = ROBOTS.find((r) => r.file === 'two')!.make();
    const wheelId = d.scene.find((n) => n.name === 'Wheel left')!.id;
    d.robot!.sensors = [...d.robot!.sensors, defaultSensor('touch001', 'tread', 'touch', wheelId, [0, 0, 0])];
    const contact = /<sensor name="tread" type="contact">[\s\S]*?<contact>\s*<collision>Wheel_left_collision<\/collision>\s*<collision>Wheel_left_collision_1<\/collision>\s*<topic>/;
    expect(file(buildRobotPackage(d, geo(d)), /\.urdf$/)).toMatch(contact);
    expect(file(buildSdfModel(d, geo(d)), /^model\.sdf$/)).toMatch(contact);
  });

  it('asks MuJoCo for the friction cone that grips alike at every heading, for every robot', () => {
    for (const { make } of ROBOTS) {
      const d = make();
      expect(file(buildMjcfModel(d, geo(d)), /\.xml$/)).toContain('integrator="implicitfast" cone="elliptic" impratio="10"/>');
    }
  });

  it("gives every driven wheel the one rim in MuJoCo and in Isaac Sim, and leaves every other joint its motor's rotor", () => {
    const rotors = (which: string) => {
      const d = ROBOTS.find((r) => r.file === which)!.make();
      const mjcf = [...file(buildMjcfModel(d, geo(d)), /\.xml$/).matchAll(/<joint name="([A-Za-z_]+)" type="hinge"[^>]*armature="([^"]+)"/g)].map(([, name, v]) => [name, Number(v)] as const);
      const usd = [...file(buildIsaacStage(d, geo(d)), /\.usda$/).matchAll(/def PhysicsRevoluteJoint "([A-Za-z_]+)"[\s\S]*?float physxJoint:armature = (\S+)/g)].map(([, name, v]) => [name, Number(v)] as const);
      return { mjcf, usd: new Map(usd) };
    };
    // Driven wheels a robot: a rover on two wheels a side, one on one wheel a side, a car's rear pair, four mecanum wheels.
    for (const [name, wheels] of [['rover', 4], ['long', 4], ['two', 2], ['car', 2], ['mecanum', 4]] as const) {
      const { mjcf, usd } = rotors(name);
      const driven = mjcf.filter(([joint]) => /wheel/i.test(joint) && !/Front_wheel/.test(joint));
      expect(driven).toHaveLength(wheels);
      // The 37 mm gearmotor's own rotor is 0.0005 kg·m²: the rim is some ten times that, and one figure for both simulators.
      for (const [joint, rotor] of driven) {
        expect(rotor).toBeGreaterThan(0.003);
        expect(rotor).toBeCloseTo(usd.get(joint)!, 5);
      }
    }
    // A car's steering servos keep their own rotor, as an arm's joints and a walker's do: the rim is a wheel's.
    expect(rotors('car').mjcf.filter(([joint]) => !/wheel/i.test(joint)).map(([, rotor]) => rotor)).toEqual([0.002, 0.002]);
    for (const name of ['arm', 'quadruped']) for (const [, rotor] of rotors(name).mjcf) expect(rotor).toBeLessThan(0.003);
  });

  it("leaves a car's wheels as they were", () => {
    const { urdf, sdf } = made('car');
    for (const xml of [urdf, sdf]) {
      expect(xml).not.toContain('fdir1');
      expect(xml).not.toContain('xmlns:gz');
    }
  });

  it("stands a track's wheels on a ridge, their friction on their diagonals in the track's frame, the same in the SDF model and the ROS package", () => {
    const { urdf, sdf } = made('tracked');
    for (const xml of [sdf, urdf]) {
      expect(xml).toContain('xmlns:gz="http://gazebosim.org/schema"');
      const wheels = [...xml.matchAll(/<link name="(Track_(left|right)_wheel_\d+)">([\s\S]*?)<\/link>/g)];
      expect(wheels).toHaveLength(16);
      for (const [, name, side, link] of wheels) {
        const shapes = [...link.matchAll(/<collision name="([^"]+)"><pose>([^<]+)<\/pose><geometry><cylinder><radius>([^<]+)<\/radius><length>([^<]+)<\/length><\/cylinder><\/geometry>(<surface>.*?<\/surface>)<\/collision>/g)].map((m) => m.slice(1));
        // The wheel's own cylinder 4 mm low, and a ridge of the full radius a fortieth of its width.
        expect(shapes.map(([collision, , radius, length]) => [collision, Number(radius), Number(length)])).toEqual([
          [`${name}_collision`, 0.0314, 0.04],
          [`${name}_collision_1`, 0.0354, 0.001],
        ]);
        expect(shapes[0][1]).toBe(shapes[1][1]);
        for (const [, , , , surface] of shapes) {
          const m = surface.match(/<mu>([^<]+)<\/mu><mu2>([^<]+)<\/mu2><fdir1 gz:expressed_in="([^"]+)">([^<]+)<\/fdir1>/)!;
          // Halfway between the axle (across the track) and the way the wheel rolls, level, in the frame of the track, which does not turn with it.
          expect([m[1], m[2], m[3]]).toEqual(['0.707107', '0.707107', `Track_${side}`]);
          expect(m[4].split(' ').map((v) => Math.abs(Number(v)))).toEqual([1, 1, 0]);
        }
      }
    }
  });

  it('gives a driven wheel that names no rotor the rim, in MuJoCo and in Isaac Sim alike', () => {
    // The car with its motors' figures as typed by hand, as a robot brought in from a URDF has them: no motor is named, so no rotor.
    const d = ROBOTS.find((r) => r.file === 'car')!.make();
    for (const j of d.robot!.joints) if (j.name.startsWith('Rear wheel')) delete j.motor;
    const stage = file(buildIsaacStage(d, geo(d)), /\.usda$/);
    const mass = [...stage.matchAll(/float physics:mass = (\S+)/g)].reduce((m, [, v]) => m + Number(v), 0);
    // The car's wheels are 90 mm across.
    const radius = 0.045;
    const usd = [...stage.matchAll(/def PhysicsRevoluteJoint "(Rear_wheel_[a-z]+_joint)"[\s\S]*?float physxJoint:armature = (\S+)/g)].map(([, , v]) => Number(v));
    const mjcf = [...file(buildMjcfModel(d, geo(d)), /\.xml$/).matchAll(/<joint name="Rear_wheel_[a-z]+_joint" type="hinge"[^>]*armature="([^"]+)"/g)].map(([, v]) => Number(v));
    expect(usd).toHaveLength(2);
    expect(mjcf).toHaveLength(2);
    // Four times what each of the two driven wheels carries of the car, at the wheel's rim.
    for (const rotor of [...usd, ...mjcf]) expect(rotor).toBeCloseTo(4 * (mass / 2) * radius ** 2, 5);
  });

  it('gives a wheel no more rim than its motor brings to its top speed in a fifth of a second', () => {
    // The rover on four small gearmotors (0.08 N·m, 1200 °/s): the rim its load asks for is some 0.0056 kg·m², which they would take over a second to spin up.
    const tt = motorOf('tt-48')!;
    const d = ROBOTS.find((r) => r.file === 'rover')!.make();
    for (const j of d.robot!.joints) Object.assign(j, motorFigures(tt));
    const usd = [...file(buildIsaacStage(d, geo(d)), /\.usda$/).matchAll(/float physxJoint:armature = (\S+)/g)].map(([, v]) => Number(v));
    const mjcf = [...file(buildMjcfModel(d, geo(d)), /\.xml$/).matchAll(/<joint name="Wheel_[a-z_]+" type="hinge"[^>]*armature="([^"]+)"/g)].map(([, v]) => Number(v));
    expect(usd).toHaveLength(4);
    expect(mjcf).toHaveLength(4);
    const most = (RIM_SECONDS * tt.torque) / ((tt.speed * Math.PI) / 180);
    expect(most).toBeLessThan(0.001);
    for (const rotor of [...usd, ...mjcf]) expect(rotor).toBeCloseTo(most, 6);
    // And never less than the motor's own rotor: a motor too small to turn anything keeps what the table gives it.
    for (const j of d.robot!.joints) j.effort = 0.001;
    for (const [, v] of file(buildMjcfModel(d, geo(d)), /\.xml$/).matchAll(/<joint name="Wheel_[a-z_]+" type="hinge"[^>]*armature="([^"]+)"/g)) expect(Number(v)).toBe(tt.armature);
  });

  it('gives Isaac Sim a skidding wheel a rim as heavy as its load, and every wheel a crowned tread', () => {
    const stage = (which: string) => {
      const d = ROBOTS.find((r) => r.file === which)!.make();
      return file(buildIsaacStage(d, geo(d)), /\.usda$/);
    };
    const rover = stage('rover');
    // Four times the mass a wheel carries, at the wheel's rim: the masses and the radius are the stage's own.
    const mass = [...rover.matchAll(/float physics:mass = (\S+)/g)].reduce((m, [, v]) => m + Number(v), 0);
    const radius = Number(/custom double inputs:wheelRadius = (\S+)/.exec(rover)![1]);
    const rotors = [...rover.matchAll(/def PhysicsRevoluteJoint "Wheel_[a-z_]+_joint"[\s\S]*?float physxJoint:armature = (\S+)/g)].map(([, v]) => Number(v));
    expect(rotors).toHaveLength(4);
    for (const rotor of rotors) expect(rotor).toBeCloseTo(4 * (mass / 4) * radius ** 2, 5);
    // The wheel's cylinder 4 mm lower, farther from the floor than anything falls in a step, and a ridge of its whole radius round its middle, a fortieth of its width.
    const treads = [...rover.matchAll(/def Cylinder "collision_0" \([\s\S]*?double height = (\S+)\s+double radius = (\S+)[\s\S]*?def Cylinder "collision_0_tread" \([\s\S]*?double height = (\S+)\s+double radius = (\S+)/g)];
    expect(treads).toHaveLength(4);
    for (const [, width, low, ridge, whole] of treads.map((t) => t.map(Number))) {
      expect(whole - low).toBeCloseTo(0.004, 6);
      expect(ridge / width).toBeCloseTo(1 / 40, 3);
      expect(whole).toBeCloseTo(radius, 6);
    }
    // PhysX's usual solver, whose friction is the same every way along the floor, is left to it.
    for (const name of ['rover', 'tracked', 'mecanum', 'car', 'arm']) expect(stage(name)).not.toContain('solverType');
    // A car's wheels stand on the ridge too, the ones that roll free with the driven ones; nothing that is not a wheel on a cylinder does.
    expect(stage('car').match(/def Cylinder "collision_0_tread"/g)).toHaveLength(4);
    for (const name of ['tracked', 'mecanum', 'arm', 'quadruped', 'linkage']) expect(stage(name)).not.toContain('_tread"');
  });

  it('has Isaac Sim turn only the wheels of a car that have a motor, each by its own of the four speeds for its own axle, steers by the width between the knuckles, and measures the wheelbase to the wheels that do not steer; the MuJoCo drive.json has each driven wheel where it stands', () => {
    // The reference car driven by its rear wheels as it comes, by its front wheels alone, or by all four.
    const car = (driven: 'rear' | 'front' | 'all') => {
      const d = ROBOTS.find((r) => r.file === 'car')!.make();
      const robot = d.robot!;
      const [rl, rr, fl, fr] = ['Rear wheel left joint', 'Rear wheel right joint', 'Front wheel left joint', 'Front wheel right joint'].map((n) => robot.joints.find((j) => j.name === n)!);
      const motorOnto = (from: Robot['joints'][number], to: Robot['joints'][number]) => ({ ...from, id: to.id, name: to.name, parent: to.parent, child: to.child, origin: to.origin, axis: to.axis, type: to.type });
      const swap = new Map(driven === 'rear' ? [] : [[fl, motorOnto(rl, fl)], [fr, motorOnto(rr, fr)], ...(driven === 'front' ? ([[rl, motorOnto(fl, rl)], [rr, motorOnto(fr, rr)]] as const) : [])]);
      const steer = Object.fromEntries(Object.entries(robot.drive!.roles).filter(([, role]) => role.startsWith('steer')));
      const sides: Record<string, 'left' | 'right'> = { ...(driven === 'front' ? {} : { [rl.id]: 'left', [rr.id]: 'right' }), ...(driven === 'rear' ? {} : { [fl.id]: 'left', [fr.id]: 'right' }) };
      d.robot = { ...robot, joints: robot.joints.map((j) => swap.get(j) ?? j), drive: { ...robot.drive!, roles: { ...steer, ...sides } } };
      return d;
    };
    const read = (driven: 'rear' | 'front' | 'all') => {
      const d = car(driven);
      const usd = file(buildIsaacStage(d, geo(d)), /\.usda$/);
      const wheels = /def OmniGraphNode "wheels"[\s\S]*?inputs:jointNames = \[([^\]]*)\]/.exec(usd)![1].replace(/"/g, '').split(', ');
      const places = [...usd.matchAll(/def OmniGraphNode "wheel\d_speed"[\s\S]*?custom int inputs:index = (\d)/g)].map((m) => Number(m[1]));
      const damping = Object.fromEntries([...usd.matchAll(/def PhysicsRevoluteJoint "((?:Front|Rear)_wheel_[a-z]+)_joint"[\s\S]*?physics:damping = (\S+)/g)].map((m) => [m[1], Number(m[2])]));
      // Each controller with the width it is given, and the controller each driven wheel's speed is taken from.
      const widths = Object.fromEntries([...usd.matchAll(/def OmniGraphNode "(ackermann(?:_front|_rear)?)"[\s\S]*?custom double inputs:trackWidth = (\S+)/g)].map((m) => [m[1], Number(m[2])]));
      const from = [...usd.matchAll(/def OmniGraphNode "wheel\d_speed"[\s\S]*?inputs:array\.connect = <\/World\/ROS2\/(\w+)\.outputs:wheelRotationVelocity>/g)].map((m) => m[1]);
      const told = /def OmniGraphNode "wheels"[\s\S]*?inputs:execIn\.connect = <\/World\/ROS2\/(\w+)\.outputs:execOut>/.exec(usd)![1];
      const spec = JSON.parse(file(buildMjcfModel(d, geo(d)), /^drive\.json$/)) as DriveSpec;
      return { usd, wheels, places, damping, widths, from, told, spec, wheelBase: Number(/custom double inputs:wheelBase = (\S+)/.exec(usd)![1]), sdfBase: Number(/<wheel_base>([^<]+)</.exec(file(buildSdfModel(d, geo(d)), /model\.sdf$/))![1]) };
    };
    // Isaac's controller gives front left, front right, rear left, rear right: the rear wheels take the third and fourth.
    const rear = read('rear');
    expect([rear.wheels, rear.places]).toEqual([['Rear_wheel_left_joint', 'Rear_wheel_right_joint'], [2, 3]]);
    expect(rear.usd).toContain('prepend double[] inputs:velocityCommand.connect = </World/ROS2/speeds.outputs:array>');
    // A front wheel with no motor has no drive to push it: what is left is its own bearing's drag, far below a motor's hold.
    expect(rear.damping.Front_wheel_left).toBeLessThan(rear.damping.Rear_wheel_left / 1000);
    expect(rear.damping.Front_wheel_right).toBe(rear.damping.Front_wheel_left);
    const front = read('front');
    expect([front.wheels, front.places]).toEqual([['Front_wheel_left_joint', 'Front_wheel_right_joint'], [0, 1]]);
    expect(front.damping.Rear_wheel_left).toBeLessThan(front.damping.Front_wheel_left / 1000);
    const all = read('all');
    expect([all.wheels, all.places]).toEqual([['Rear_wheel_left_joint', 'Front_wheel_left_joint', 'Rear_wheel_right_joint', 'Front_wheel_right_joint'], [2, 0, 3, 1]]);
    // From the knuckles to the rear axle, 320 mm, whichever wheels drive: not to the middle of the driven ones.
    for (const made of [rear, front, all]) expect([made.wheelBase, made.sdfBase]).toEqual([0.32, 0.32]);
    // The knuckles stand 244 mm apart, the rear wheels 240 and the front wheels 324. Isaac's controller takes one
    // width for the steering angles and the wheel speeds alike, so the angles come from one of the knuckles' width and
    // each driven axle's speeds from one of its own; the wheels are told once the last of them has run.
    expect([rear.widths, rear.from, rear.told]).toEqual([{ ackermann: 0.244, ackermann_rear: 0.24 }, ['ackermann_rear', 'ackermann_rear'], 'ackermann_rear']);
    expect([front.widths, front.from, front.told]).toEqual([{ ackermann: 0.244, ackermann_front: 0.324 }, ['ackermann_front', 'ackermann_front'], 'ackermann_front']);
    expect([all.widths, all.from, all.told]).toEqual([{ ackermann: 0.244, ackermann_front: 0.324, ackermann_rear: 0.24 }, ['ackermann_rear', 'ackermann_front', 'ackermann_rear', 'ackermann_front'], 'ackermann_rear']);
    for (const made of [rear, front, all]) expect(made.usd).toContain('prepend double[] inputs:positionCommand.connect = </World/ROS2/ackermann.outputs:wheelAngles>');
    // MuJoCo's drive.json carries the same geometry for drive.py and the test drive: each driven wheel's motor where it
    // stands, along the car's forward and to its left from the middle of the rear axle, whichever wheels drive.
    for (const made of [rear, front, all]) expect([made.spec.wheelBase, made.spec.kingpinWidth]).toEqual([0.32, 0.244]);
    const at = { Rear_wheel_left_joint_motor: [0, 0.12], Rear_wheel_right_joint_motor: [0, -0.12], Front_wheel_left_joint_motor: [0.32, 0.162], Front_wheel_right_joint_motor: [0.32, -0.162] };
    const near = (places: Record<string, [number, number]> | undefined) => Object.fromEntries(Object.entries(places ?? {}).map(([n, p]) => [n, p.map((v) => Math.round(v * 1e6) / 1e6)]));
    expect(near(rear.spec.places)).toEqual({ Rear_wheel_left_joint_motor: at.Rear_wheel_left_joint_motor, Rear_wheel_right_joint_motor: at.Rear_wheel_right_joint_motor });
    expect(near(front.spec.places)).toEqual({ Front_wheel_left_joint_motor: at.Front_wheel_left_joint_motor, Front_wheel_right_joint_motor: at.Front_wheel_right_joint_motor });
    expect(near(all.spec.places)).toEqual(at);
  });

  it("lets a wheel that nothing drives roll free in Gazebo, and turns a car's knuckles at their servo's speed", () => {
    const d = ROBOTS.find((r) => r.file === 'car')!.make();
    const made = (doc: Doc) => [file(buildSdfModel(doc, geo(doc)), /model\.sdf$/), file(buildRobotPackage(doc, geo(doc)), /\.urdf$/)];
    const joint = (xml: string, name: string) => new RegExp(`<joint name="${name}"[\\s\\S]*?</joint>`).exec(xml)![0];
    for (const xml of made(d)) {
      // Gazebo holds a joint to the top speed in its file. The front wheels have no part in the drive and no controller:
      // with their limit left in they were braked at 6.28 rad/s, 0.28 m/s of a car that is told 0.3 and more.
      for (const side of ['left', 'right']) expect(joint(xml, `Front_wheel_${side}_joint`)).not.toContain('<limit');
      // The driven wheels and the knuckles keep their motors' limits.
      expect(joint(xml, 'Rear_wheel_left_joint')).toMatch(/effort.*2\.6.*velocity.*15\.707963/);
      expect(joint(xml, 'Knuckle_left_steering')).toMatch(/effort.*0\.92.*velocity.*6\.108652/);
      // The servo's 350°/s, reached a tenth of a radian from where the knuckle is told: the plugin's own gain of 1
      // takes a second to go two thirds of the way.
      expect(Number(/<steer_p_gain>([^<]+)</.exec(xml)![1])).toBeCloseTo(((350 * Math.PI) / 180) / 0.1, 4);
    }
    // Under a controller the same wheels are held by it, and keep the limit it works within.
    const held = { ...d, robot: { ...d.robot!, control: true } };
    for (const xml of made(held)) expect(joint(xml, 'Front_wheel_left_joint')).toContain('<limit');
    // A rover's caster or any other wheel left to roll is the same case; a joint with a range is not touched.
    const rover = ROBOTS.find((r) => r.file === 'rover')!.make();
    for (const xml of made(rover)) expect(xml).not.toContain('steer_p_gain');
  });
});
