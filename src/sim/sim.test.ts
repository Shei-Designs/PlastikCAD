// The reference robots driven in the WebAssembly build of MuJoCo, as the test
// drive in the app does it: the rover rolls and turns, the car steers, the
// arm holds a target, the quadruped stands.
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MainModule } from '@mujoco/mujoco';
import { initKernel, measure, robotGeometry, setAssets } from '../geometry/kernel';
import { encodeFloat32, encodeUint32 } from '../io/base64';
import { makeGroup } from '../model/ops';
import type { Doc, SceneNode } from '../model/types';
import { defaultLink } from '../robot/types';
import { buildMjcfModel, buildRobotPackage } from '../robot/export';
import type { DriveSpec } from '../robot/export';
import { checkRobot } from '../robot/check';
import { withMecanumWheel } from '../robot/replaceWheel';
import { parseUrdf } from '../io/importUrdf';
import { emptyDoc } from '../model/file';
import { ROBOTS, sixWheeledRover, trackedRover } from '../robot/fixtures';
import { forward } from '../robot/kinematics';
import { linkNodes, linkOf, piecesOf } from '../robot/model';
import { FaultWatch, floorLinks, linkLooks } from '../robot/collisionCheck';
import { collisionMeshes } from '../geometry/kernel';
import { frameOf } from '../state/sim';
import type { Mat } from '../model/math';
import { apply } from '../model/math';
import { trackInPart } from '../parts/generators/track';
import { standIns, standInsOnFloor, trackOf } from '../robot/tracks';
import type { Track } from '../robot/tracks';
import { BeltWatch, beltAxis, beltWheels } from './belts';
import { loadMujoco, Simulation } from './mujoco';

let mj: MainModule;

beforeAll(async () => {
  [mj] = await Promise.all([loadMujoco(), initKernel()]);
});

const make = (file: string): Doc => ROBOTS.find((r) => r.file === file)!.make();

/** The robot's MuJoCo package loaded, as the app loads it: without visual meshes, which the plate draws itself. */
function simulate(doc: Doc, patch: (xml: string) => string = (xml) => xml): { sim: Simulation; base: string; drive: DriveSpec | null } {
  const robot = doc.robot!;
  const nodes = linkNodes(doc.scene);
  const geo = robotGeometry(nodes, Object.fromEntries(nodes.map((n) => [n.id, linkOf(robot, n.id).collision])), false);
  const pkg = buildMjcfModel(doc, new Map(geo.map((g) => [g.id, { ...g, visual: [] }])), robot, robot.world ?? 'flat');
  const xml = patch(new TextDecoder().decode(pkg.files.find((f) => f.name.endsWith('.xml'))!.bytes));
  const files = pkg.files.filter((f) => f.name.startsWith('meshes/'));
  const sim = Simulation.load(mj, xml, files, pkg.drive);
  return { sim, base: pkg.bodies[0].body, drive: pkg.drive };
}

const position = (sim: Simulation, body: string): [number, number, number] => {
  const i = sim.bodies.indexOf(body);
  const p = sim.poses();
  return [p[7 * i], p[7 * i + 1], p[7 * i + 2]];
};

/** The turn about Z of a body, degrees. */
const yaw = (sim: Simulation, body: string): number => {
  const i = sim.bodies.indexOf(body);
  const p = sim.poses();
  const [w, x, y, z] = [p[7 * i + 3], p[7 * i + 4], p[7 * i + 5], p[7 * i + 6]];
  return (Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) * 180) / Math.PI;
};

/** How far a body turns about Z while the simulation runs on `seconds`, degrees, past half a turn and more. */
const turnOver = (sim: Simulation, body: string, seconds: number): number => {
  let total = 0;
  let last = yaw(sim, body);
  for (let t = 0; t < seconds - 1e-9; t += 0.05) {
    sim.step(Math.min(0.05, seconds - t));
    const now = yaw(sim, body);
    total += ((now - last + 540) % 360) - 180;
    last = now;
  }
  return total;
};

/** What the test drive's watch says of the robot's collision shapes after `seconds` on the floor, as the app works it out. */
function faultsAfter(doc: Doc, seconds: number): { name: string; kind: string; by: number; bare: boolean }[] {
  const robot = doc.robot!;
  const nodes = linkNodes(doc.scene);
  const kinds = Object.fromEntries(nodes.map((n) => [n.id, linkOf(robot, n.id).collision]));
  const geo = robotGeometry(nodes, kinds, false);
  const pkg = buildMjcfModel(doc, new Map(geo.map((g) => [g.id, { ...g, visual: [] }])), robot, 'flat', true);
  const xml = new TextDecoder().decode(pkg.files.find((f) => f.name.endsWith('.xml'))!.bytes);
  const sim = Simulation.load(mj, xml, pkg.files.filter((f) => f.name.startsWith('meshes/')), pkg.drive);
  const all = collisionMeshes(nodes, {});
  const watch = new FaultWatch(floorLinks(nodes, Object.fromEntries(nodes.map((n) => [n.id, linkOf(robot, n.id)])), all), linkLooks(nodes, all));
  const bodies = new Map(pkg.bodies.map((b) => [b.body, b]));
  let faults = watch.clear();
  for (let t = 0; t < seconds; t += 1 / 60) {
    sim.step(1 / 60);
    const poses = sim.poses();
    const frames = new Map<string, Mat>();
    sim.bodies.forEach((name, i) => {
      const body = bodies.get(name);
      if (body) frames.set(body.node, frameOf(poses, 7 * i, body.frame));
    });
    faults = watch.see(frames, sim.time);
  }
  sim.dispose();
  return faults.map((f) => ({ name: nodes.find((n) => n.id === f.id)!.name, kind: f.kind, by: f.by, bare: f.bare }));
}

describe('a link grouped from several parts', () => {
  it('collides as each part, so that what stands between its legs does not lift it', () => {
    // An arch: two legs 40 mm tall under a bar, 50 mm apart, standing over a post 24 mm tall.
    const leg = (x: number): SceneNode => ({ id: `leg${x}`, name: 'Leg', type: 'shape', shape: 'box', params: {}, pos: [x, 0, 20], rot: [0, 0, 0], size: [10, 30, 40], hole: false, color: '#8fa3bf' });
    const bar: SceneNode = { ...leg(0), id: 'bar', name: 'Bar', pos: [0, 0, 45], size: [70, 30, 10] };
    const parts = [leg(-30), leg(30), bar];
    const arch = makeGroup(parts, measure(parts)!, 'Arch');
    const doc = make('rover');
    doc.scene = [arch];
    doc.robot = { root: arch.id, base: 'free', links: [defaultLink(arch.id)], joints: [], sensors: [], control: false };
    const post = (xml: string) => xml.replace('<worldbody>', '<worldbody>\n    <geom type="box" size="0.008 0.03 0.012" pos="0 0 0.012" conaffinity="1"/>');
    const rise = (oneHull: boolean): number => {
      const geo = robotGeometry([arch], {}, false).map((g) => (oneHull ? { ...g, hulls: undefined } : g));
      const pkg = buildMjcfModel(doc, new Map(geo.map((g) => [g.id, { ...g, visual: [] }])), doc.robot!, 'flat');
      const sim = Simulation.load(mj, post(new TextDecoder().decode(pkg.files.find((f) => f.name.endsWith('.xml'))!.bytes)), pkg.files.filter((f) => f.name.startsWith('meshes/')), pkg.drive);
      const before = position(sim, pkg.bodies[0].body)[2];
      for (let t = 0; t < 1; t += 1 / 60) sim.step(1 / 60);
      const after = position(sim, pkg.bodies[0].body)[2];
      sim.dispose();
      return (after - before) * 1000;
    };
    expect(Math.abs(rise(false))).toBeLessThan(1);
    // As one hull round the whole arch, which is what it used to collide as, it rides up on the post.
    expect(rise(true)).toBeGreaterThan(15);
  });
});

describe('a link that is one bent mesh', () => {
  it('split into convex pieces, stands over what is between its legs', () => {
    // The same arch as one mesh: three boxes' triangles, legs 60 mm apart under a bar, over a post 24 mm tall.
    // The mesh keeps its file's origin, at the feet, so it begins on the floor.
    const box = (x: number, z: number, w: number, h: number): { positions: number[]; triangles: number[] } => {
      const positions: number[] = [];
      for (const dz of [-h / 2, h / 2]) for (const dy of [-15, 15]) for (const dx of [-w / 2, w / 2]) positions.push(x + dx, dy, z + dz);
      return { positions, triangles: [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 5, 0, 5, 4, 1, 3, 7, 1, 7, 5, 3, 2, 6, 3, 6, 7, 2, 0, 4, 2, 4, 6] };
    };
    const boxes = [box(-35, 20, 10, 40), box(35, 20, 10, 40), box(0, 45, 80, 10)];
    const positions = boxes.flatMap((b) => b.positions);
    const triangles = boxes.flatMap((b, i) => b.triangles.map((t) => t + 8 * i));
    setAssets({ arch: { kind: 'mesh', positions: encodeFloat32(Float32Array.from(positions)), triangles: encodeUint32(Uint32Array.from(triangles)) } });
    const arch: SceneNode = { id: 'arch', name: 'Arch', type: 'import', asset: 'arch', natural: [80, 30, 50], size: [80, 30, 50], pos: [0, 0, 0], rot: [0, 0, 0], hole: false, color: '#8fa3bf' };
    const doc = make('rover');
    doc.scene = [arch];
    const post = (xml: string) => xml.replace('<worldbody>', '<worldbody>\n    <geom type="box" size="0.008 0.03 0.012" pos="0 0 0.012" conaffinity="1"/>');
    const rise = (pieces: number): number => {
      doc.robot = { root: arch.id, base: 'free', links: [{ ...defaultLink(arch.id), ...(pieces > 1 ? { pieces } : {}) }], joints: [], sensors: [], control: false };
      const geo = robotGeometry([arch], {}, false, piecesOf(doc.robot));
      const pkg = buildMjcfModel(doc, new Map(geo.map((g) => [g.id, { ...g, visual: [] }])), doc.robot, 'flat');
      const sim = Simulation.load(mj, post(new TextDecoder().decode(pkg.files.find((f) => f.name.endsWith('.xml'))!.bytes)), pkg.files.filter((f) => f.name.startsWith('meshes/')), pkg.drive);
      const before = position(sim, pkg.bodies[0].body)[2];
      for (let t = 0; t < 1; t += 1 / 60) sim.step(1 / 60);
      const after = position(sim, pkg.bodies[0].body)[2];
      sim.dispose();
      return (after - before) * 1000;
    };
    expect(rise(1)).toBeGreaterThan(15);
    expect(Math.abs(rise(4))).toBeLessThan(1);
  });
});

describe('the collision shapes against the floor', () => {
  it('finds nothing wrong with the reference robots', () => {
    for (const file of ['rover', 'mecanum', 'car', 'quadruped']) expect(faultsAfter(make(file), 1.5), file).toEqual([]);
  });

  it('finds the rover held off its wheels by a ball around its body', () => {
    const doc = make('rover');
    const body = doc.scene.find((n) => n.id === doc.robot!.root)!;
    doc.robot!.links = doc.robot!.links.map((l) => (l.node === body.id ? { ...l, collision: 'sphere' as const } : l));
    const faults = faultsAfter(doc, 1.5);
    // The ball around the body reaches under the wheels: the body rides on it, and so the wheels hang in the air.
    expect(faults.map((f) => [f.name, f.kind])).toEqual([[body.name, 'rides']]);
    expect(faults[0].by).toBeGreaterThan(10);
  });

  it('finds the lower legs of a walker that collide with nothing, sunk into the floor', () => {
    const doc = make('quadruped');
    const lower = new Set(doc.scene.filter((n) => n.name.startsWith('Lower leg')).map((n) => n.id));
    expect(lower.size).toBe(4);
    doc.robot!.links = [...doc.robot!.links.filter((l) => !lower.has(l.node)), ...[...lower].map((node) => ({ ...linkOf(doc.robot!, node), collision: 'none' as const }))];
    const faults = faultsAfter(doc, 1.5);
    expect(faults.map((f) => f.name).sort()).toEqual([...lower].map((id) => doc.scene.find((n) => n.id === id)!.name).sort());
    for (const f of faults) expect([f.kind, f.bare]).toEqual(['sinks', true]);
  });
});

describe('the rover', () => {
  it('names its wheel motors and drives forward along +Y', () => {
    const { sim, base } = simulate(make('rover'));
    expect(sim.bodies[0]).toBe('world');
    expect(sim.actuators.map((a) => a.kind)).toEqual(['motor', 'motor', 'motor', 'motor']);
    expect(sim.actuators[0].max).toBeGreaterThan(1);
    sim.step(0.5);
    const start = position(sim, base);
    sim.drive(1, 0);
    sim.step(2);
    const end = position(sim, base);
    // A TT motor turns a 40 mm wheel at about 0.4 m/s; slip and the motor's torque limit take some.
    expect(end[1] - start[1]).toBeGreaterThan(0.3);
    expect(Math.abs(end[0] - start[0])).toBeLessThan(0.05);
    expect(Math.abs(yaw(sim, base))).toBeLessThan(10);
    sim.dispose();
  });

  it('turns on the spot to the left', () => {
    const { sim, base } = simulate(make('rover'));
    sim.step(0.5);
    const start = position(sim, base);
    sim.drive(0, 1);
    // Half a second: at full turn the rover spins at about 100° a second.
    sim.step(0.5);
    expect(yaw(sim, base)).toBeGreaterThan(30);
    expect(yaw(sim, base)).toBeLessThan(170);
    const end = position(sim, base);
    expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBeLessThan(0.05);
    sim.dispose();
  });

  it('faces the way its wheels are labelled: left and right swapped, it drives -Y and still turns left', () => {
    const doc = make('rover');
    const drive = doc.robot!.drive!;
    drive.roles = Object.fromEntries(Object.entries(drive.roles).map(([id, r]) => [id, r === 'left' ? 'right' : 'left'])) as typeof drive.roles;
    const { sim, base } = simulate(doc);
    sim.step(0.5);
    const start = position(sim, base);
    sim.drive(1, 0);
    sim.step(2);
    expect(position(sim, base)[1] - start[1]).toBeLessThan(-0.3);
    expect(Math.abs(yaw(sim, base))).toBeLessThan(10);
    // Left is still a turn to the robot's own left: counter-clockwise seen from above.
    sim.drive(0, 1);
    sim.step(0.5);
    expect(yaw(sim, base)).toBeGreaterThan(30);
    sim.dispose();
  });

  it('sees a wall with its lidar, ray by ray', () => {
    // A wall across the rover's path, a meter ahead along +Y, and nothing behind.
    const wall = (xml: string) => xml.replace(/(<geom name="floor"[^>]*\/>)/, '$1\n    <geom name="wall" type="box" pos="0 1 0.25" size="0.5 0.05 0.25"/>');
    const { sim } = simulate(make('rover'), wall);
    // 36 rays over the full circle from -180°, 10° apart: ray 27 looks along +Y, ray 9 along -Y.
    expect(sim.sensorValue('Lidar_27')[0]).toBeCloseTo(0.95, 2);
    expect(sim.sensorValue('Lidar_9')[0]).toBe(-1);
    expect(sim.sensorValue('Lidar_36')).toEqual([]);
    sim.dispose();
  });

  it('climbs the ramp onto its top, and takes the three steps', () => {
    const ramp = make('rover');
    ramp.robot!.world = 'ramp';
    let { sim, base } = simulate(ramp);
    sim.step(0.5);
    sim.drive(1, 0);
    sim.step(1.5);
    // The slab starts 0.3 m ahead and climbs 104 mm over 0.6 m; by now the rover has rolled over a meter, onto the 0.6 m top and not yet off its end.
    expect(position(sim, base)[1]).toBeGreaterThan(0.9);
    expect(position(sim, base)[2]).toBeGreaterThan(0.08);
    sim.dispose();
    const steps = make('rover');
    steps.robot!.world = 'steps';
    ({ sim, base } = simulate(steps));
    sim.step(0.5);
    sim.drive(1, 0);
    sim.step(1.5);
    // Three 10 mm steps: 100 mm wheels take them, and the rover stands 30 mm up on the landing.
    expect(position(sim, base)[2]).toBeGreaterThan(0.025);
    sim.dispose();
  });

  it('goes back to the start on reset', () => {
    const { sim, base } = simulate(make('rover'));
    sim.drive(1, 0);
    sim.step(1);
    expect(position(sim, base)[1]).toBeGreaterThan(0.1);
    sim.reset();
    expect(sim.time).toBe(0);
    expect(Math.abs(position(sim, base)[1])).toBeLessThan(1e-6);
    sim.step(0.5);
    // The controls were let go of too.
    expect(Math.abs(position(sim, base)[1])).toBeLessThan(0.01);
    sim.dispose();
  });
});

describe('a rover on three wheels a side', () => {
  /** The share of the turn its wheels ask that it turns, at 0.15 m/s a wheel, over a second once under way. */
  const share = (doc: Doc, patch?: (xml: string) => string): number => {
    const { sim, base, drive } = simulate(doc, patch);
    const { roles, wheelRadius: r, wheelSeparation: b } = drive!;
    for (const [side, way] of [['left', -1], ['right', 1]] as const) for (const a of roles[side]!) sim.setTarget(a, (way * 0.15) / r);
    sim.step(0.5);
    const turned = turnOver(sim, base, 1) * (Math.PI / 180);
    sim.dispose();
    return turned / ((2 * 0.15) / b);
  };

  it("turns on the spot as plain friction says, its wheels' springs sharing its weight", () => {
    // Plain friction, the weight shared alike by its six wheels, turns it 46.9 %.
    const sprung = share(sixWheeledRover());
    expect(sprung).toBeGreaterThan(0.42);
    expect(sprung).toBeLessThan(0.52);
    // Without the springs MuJoCo stands it on its end wheels (7.1 N each, the middle ones 2.9) and it turns about 31 %.
    const rigid = (xml: string) => xml.replace(/\s*<joint name="[^"]+_spring"[^>]*\/>/g, '').replace(/\s*<keyframe>[\s\S]*<\/keyframe>/, '');
    expect(share(sixWheeledRover(), rigid)).toBeLessThan(0.38);
  });

  it('stands level with a side of three on springs and a side of two without', () => {
    const doc = sixWheeledRover();
    const middle = doc.robot!.joints.find((j) => j.name === 'Wheel right middle joint')!;
    doc.robot = { ...doc.robot!, drive: { ...doc.robot!.drive!, roles: Object.fromEntries(Object.entries(doc.robot!.drive!.roles).filter(([j]) => j !== middle.id)) } };
    const { sim, base } = simulate(doc);
    const start = position(sim, base);
    sim.step(1);
    const i = sim.bodies.indexOf(base);
    const [w, x, y] = [...sim.poses().subarray(7 * i + 3, 7 * i + 6)];
    // Tipped by no more than a tenth of a degree, and as high as designed within a millimeter.
    expect((Math.abs(2 * Math.asin(Math.hypot(x, y))) * 180) / Math.PI).toBeLessThan(0.1);
    expect(Math.abs(position(sim, base)[2] - start[2])).toBeLessThan(0.001);
    expect(w).toBeGreaterThan(0);
    sim.dispose();
  });
});

describe('the rover on tracks', () => {
  it('drives forward on the wheels that stand in for its belts, and turns on the spot', () => {
    const { sim, base } = simulate(make('tracked'));
    // The wheels are bodies of the model, each with a motor: eight a track.
    expect(sim.bodies.filter((b) => b.includes('_wheel_')).length).toBe(16);
    expect(sim.actuators.map((a) => a.kind)).toEqual(Array.from({ length: 16 }, () => 'motor'));
    sim.step(0.5);
    const start = position(sim, base);
    sim.drive(1, 0);
    sim.step(2);
    const end = position(sim, base);
    // A 37D motor turns a 71 mm wheel at about 0.55 m/s.
    expect(end[1] - start[1]).toBeGreaterThan(0.8);
    expect(Math.abs(end[0] - start[0])).toBeLessThan(0.05);
    expect(Math.abs(yaw(sim, base))).toBeLessThan(5);
    // It stands on its tracks as designed: the body's middle 55 mm up.
    expect(end[2]).toBeCloseTo(0.055, 2);
    sim.drive(0, 0);
    sim.step(0.5);
    const stopped = position(sim, base);
    sim.drive(0, 1);
    // Its long tracks skid as they turn it: well short of the 300° a second its wheels would give without.
    const turned1 = turnOver(sim, base, 1);
    expect(turned1).toBeGreaterThan(40);
    expect(turned1).toBeLessThan(300);
    const turned = position(sim, base);
    expect(Math.hypot(turned[0] - stopped[0], turned[1] - stopped[1])).toBeLessThan(0.05);
    sim.dispose();
  });

  it('turns as well on motors whose figures were typed by hand: its wheels are never too light at the rim to skid steadily', () => {
    const turn = (doc: Doc): number => {
      const { sim, base } = simulate(doc);
      sim.step(0.5);
      sim.drive(0, 1);
      const turned = turnOver(sim, base, 1);
      sim.dispose();
      return turned;
    };
    const listed = make('tracked');
    // The same effort and speed, but no motor from the list, and so no rotor inertia named.
    const typed: Doc = { ...listed, robot: { ...listed.robot!, joints: listed.robot!.joints.map(({ motor: _motor, ...j }) => j) } };
    const [a, b] = [turn(listed), turn(typed)];
    expect(a).toBeGreaterThan(60);
    // With wheels as light as their own bodies it turned a quarter as far.
    expect(b / a).toBeGreaterThan(0.85);
    expect(b / a).toBeLessThan(1.1);
  });

  it('shows no fault of its collision shapes on a flat floor', () => {
    expect(faultsAfter(make('tracked'), 1.5)).toEqual([]);
  });

  it("turns on the spot as plain friction says, its wheels' springs sharing its weight along its tracks", () => {
    /** The share of the turn its tracks ask that it turns, at 0.15 m/s a track, over a second once under way. */
    const share = (patch?: (xml: string) => string): number => {
      const { sim, base, drive } = simulate(make('tracked'), patch);
      const { roles, wheelRadius: r, wheelSeparation: b } = drive!;
      for (const [side, way] of [['left', -1], ['right', 1]] as const) for (const a of roles[side]!) sim.setTarget(a, (way * 0.15) / r);
      sim.step(0.5);
      const turned = turnOver(sim, base, 1) * (Math.PI / 180);
      sim.dispose();
      return turned / ((2 * 0.15) / b);
    };
    // Plain friction, the weight shared alike by its sixteen wheels' two rims each, turns it 64.8 %.
    const sprung = share();
    expect(sprung).toBeGreaterThan(0.58);
    expect(sprung).toBeLessThan(0.7);
    // Without the springs MuJoCo stands it on its tracks' ends, and it turns about 41 %.
    const rigid = (xml: string) => xml.replace(/\s*<joint name="[^"]+_spring"[^>]*\/>/g, '').replace(/\s*<keyframe>[\s\S]*<\/keyframe>/, '');
    expect(share(rigid)).toBeLessThan(0.5);
  });

  it('tells how far each belt has run: as far as the rover went, the floor run going backward, and opposite ways in a turn', () => {
    const doc = make('tracked');
    const { sim, base } = simulate(doc);
    const robot = doc.robot!;
    const nodes = linkNodes(doc.scene);
    const geo = robotGeometry(nodes, Object.fromEntries(nodes.map((n) => [n.id, linkOf(robot, n.id).collision])), false);
    const pkg = buildMjcfModel(doc, new Map(geo.map((g) => [g.id, { ...g, visual: [] }])), robot, 'flat');
    const tracks = nodes.flatMap((node) => {
      const track = trackOf(node);
      return typeof track === 'string' ? [] : [{ node, track, name: pkg.bodies.find((b) => b.node === node.id)!.body }];
    });
    expect(tracks.map((t) => t.node.name)).toEqual(['Track left', 'Track right']);
    const links = new Set(pkg.bodies.map((b) => b.body));
    const watch = new BeltWatch(
      tracks.map(({ node, track, name }) => ({ node: node.id, body: sim.bodies.indexOf(name), wheels: beltWheels(sim.bodies, name, (b) => links.has(b)), axis: beltAxis(track.toDesign).axis, radius: standIns(track.figures).radius })),
    );
    expect(tracks.map((t) => beltWheels(sim.bodies, t.name, (b) => links.has(b)).length)).toEqual([8, 8]);
    // The way the belt's floor run goes when the belt runs forward along its path, in the design: the left track is mirrored, the path is told alike for both.
    const floorWay = (track: Track): number => {
      const run = track.figures.path.find((r) => r.kind === 'line' && Math.abs(r.normal + Math.PI / 2 - (r.normal > Math.PI ? 2 * Math.PI : 0)) < 1e-6);
      if (!run || run.kind !== 'line') throw new Error('no floor run');
      const [a, b] = [apply(track.toDesign, trackInPart(run.from, 0)), apply(track.toDesign, trackInPart(run.to, 0))];
      return Math.sign(b[1] - a[1]);
    };
    const run = (seconds: number): number[] => {
      let belts = new Map<string, number>();
      for (let t = 0; t < seconds; t += 1 / 60) {
        sim.step(1 / 60);
        belts = watch.see(sim.poses());
      }
      return tracks.map((t) => belts.get(t.node.id)!);
    };
    watch.clear();
    const settled = run(0.5);
    // Standing still, the belts hold still.
    for (const s of settled) expect(Math.abs(s)).toBeLessThan(2);
    const start = position(sim, base);
    sim.drive(1, 0);
    const ahead = run(2);
    const went = (position(sim, base)[1] - start[1]) * 1000;
    expect(went).toBeGreaterThan(800);
    tracks.forEach(({ track }, i) => {
      const ran = ahead[i] - settled[i];
      // The rover drives toward +Y, so the belt on the floor goes toward -Y; and it has run as far as the rover went, but for what it slipped.
      expect(Math.sign(ran) * floorWay(track)).toBe(-1);
      expect(Math.abs(ran)).toBeGreaterThan(went);
      expect(Math.abs(ran)).toBeLessThan(1.15 * went);
    });
    // Backward, the belts run back.
    sim.drive(-1, 0);
    const back = run(2);
    tracks.forEach(({ track }, i) => expect(Math.sign(back[i] - ahead[i]) * floorWay(track)).toBe(1));
    sim.drive(0, 0);
    const stopped = run(0.5);
    // Turning on the spot to the left, the right belt drives ahead and the left one back.
    sim.drive(0, 1);
    const turned = run(1);
    const [left, right] = tracks.map(({ track }, i) => (turned[i] - stopped[i]) * floorWay(track));
    expect(left).toBeGreaterThan(100);
    expect(right).toBeLessThan(-100);
    // The start pose again, and no belt has run.
    expect([...watch.clear().values()]).toEqual([0, 0]);
    sim.dispose();
  });
});

describe('a rover on tracks with a raised end', () => {
  it("tells each belt's run from the wheels on the floor, not from those that spin in the air up the raised end", () => {
    const doc = trackedRover({ idlerRise: 40 });
    const { sim, base } = simulate(doc);
    const robot = doc.robot!;
    const nodes = linkNodes(doc.scene);
    const geo = robotGeometry(nodes, Object.fromEntries(nodes.map((n) => [n.id, linkOf(robot, n.id).collision])), false);
    const pkg = buildMjcfModel(doc, new Map(geo.map((g) => [g.id, { ...g, visual: [] }])), robot, 'flat');
    const links = new Set(pkg.bodies.map((b) => b.body));
    const tracks = nodes.flatMap((node) => {
      const track = trackOf(node);
      if (typeof track === 'string') return [];
      const name = pkg.bodies.find((b) => b.node === node.id)!.body;
      const stand = standIns(track.figures);
      return [{ node: node.id, body: sim.bodies.indexOf(name), wheels: beltWheels(sim.bodies, name, (b) => links.has(b)), axis: beltAxis(track.toDesign).axis, radius: stand.radius, floor: standInsOnFloor(track.figures, stand.centers) }];
    });
    // Some of each track's wheels are on the floor and some up the raised end, one flag for each wheel of the model.
    for (const t of tracks) {
      expect(t.floor.length).toBe(t.wheels.length);
      expect(t.floor.filter(Boolean).length).toBeGreaterThan(1);
      expect(t.floor.filter((on) => !on).length).toBeGreaterThan(1);
    }
    const [floor, all] = [new BeltWatch(tracks), new BeltWatch(tracks.map(({ floor: _floor, ...t }) => t))];
    const run = (seconds: number): number[][] => {
      let [a, b] = [new Map<string, number>(), new Map<string, number>()];
      for (let t = 0; t < seconds; t += 1 / 60) {
        sim.step(1 / 60);
        [a, b] = [floor.see(sim.poses()), all.see(sim.poses())];
      }
      return tracks.map((t) => [a.get(t.node)!, b.get(t.node)!]);
    };
    floor.clear();
    all.clear();
    const settled = run(0.5);
    const start = position(sim, base);
    sim.drive(1, 0);
    const ahead = run(2);
    const went = Math.hypot(position(sim, base)[0] - start[0], position(sim, base)[1] - start[1]) * 1000;
    expect(went).toBeGreaterThan(500);
    ahead.forEach(([onFloor, every], i) => {
      const [f, e] = [Math.abs(onFloor - settled[i][0]), Math.abs(every - settled[i][1])];
      // The wheels on the floor carry the rover, and the belt has run as far as it went, but for what they slipped.
      expect(f).toBeGreaterThan(went);
      expect(f).toBeLessThan(1.15 * went);
      // Going straight, the wheels in the air turn hardly faster than those: a thousandth.
      expect(e / f).toBeGreaterThan(1);
      expect(e / f).toBeLessThan(1.01);
    });
    // Turning on the spot the wheels on the floor are held back by the skid and those in the air are not: counted in,
    // they would show the belt running faster than the wheels that carry the rover turn. Each motor holds its speed,
    // so it is by little: under a thousandth, and more than twice what it is going straight.
    sim.drive(0, 0);
    const stopped = run(0.5);
    sim.drive(0, 1);
    const turned = run(1.5);
    turned.forEach(([onFloor, every], i) => {
      const [f, e] = [Math.abs(onFloor - stopped[i][0]), Math.abs(every - stopped[i][1])];
      expect(f).toBeGreaterThan(500);
      expect(e / f).toBeGreaterThan(1.0005);
      expect(e / f).toBeLessThan(1.01);
    });
    sim.dispose();
  });
});

describe('the mecanum rover', () => {
  it('slides to its left on its rollers, without turning or creeping forward', () => {
    const { sim, base } = simulate(make('mecanum'));
    // The rollers are bodies of the model, and no joint of theirs has a motor.
    expect(sim.bodies.filter((b) => b.includes('_roller_')).length).toBe(36);
    expect(sim.actuators.map((a) => a.kind)).toEqual(['motor', 'motor', 'motor', 'motor']);
    sim.step(0.5);
    const start = position(sim, base);
    sim.drive(0, 0, 1);
    sim.step(2);
    const end = position(sim, base);
    // It faces +Y, so its left is -X. A 37D motor turns a 100 mm wheel at about 0.8 m/s.
    expect(start[0] - end[0]).toBeGreaterThan(1);
    expect(Math.abs(end[1] - start[1])).toBeLessThan(0.05);
    expect(Math.abs(yaw(sim, base))).toBeLessThan(5);
    sim.dispose();
  });

  it('drives forward and turns on the spot as told', () => {
    const { sim, base } = simulate(make('mecanum'));
    sim.step(0.5);
    const start = position(sim, base);
    sim.drive(1, 0);
    sim.step(2);
    const end = position(sim, base);
    expect(end[1] - start[1]).toBeGreaterThan(1);
    expect(Math.abs(end[0] - start[0])).toBeLessThan(0.05);
    expect(Math.abs(yaw(sim, base))).toBeLessThan(5);
    sim.drive(0, 0.5);
    sim.step(0.5);
    expect(yaw(sim, base)).toBeGreaterThan(20);
    sim.dispose();
  });

  it('stands at the height its wheels give it, and stays level as it slides', () => {
    const { sim, base } = simulate(make('mecanum'));
    sim.step(0.5);
    const rest = position(sim, base)[2];
    // The body's middle is 80 mm up in the design, the wheels' rims on the floor.
    expect(rest).toBeGreaterThan(0.078);
    expect(rest).toBeLessThan(0.0805);
    sim.drive(0, 0, 1);
    // Once it is up to speed: setting off rocks it on its wheels.
    sim.step(1);
    let [low, high] = [Infinity, -Infinity];
    for (let i = 0; i < 40; i++) {
      sim.step(0.025);
      const z = position(sim, base)[2];
      low = Math.min(low, z);
      high = Math.max(high, z);
    }
    // The rollers' balls keep the wheel round to well under a millimeter.
    expect(high - low).toBeLessThan(0.0005);
    sim.dispose();
  });
});

describe('the car', () => {
  it('steers its front wheels and curves', () => {
    const { sim, base } = simulate(make('car'));
    const steer = sim.actuators.filter((a) => a.kind === 'servo');
    expect(steer).toHaveLength(2);
    sim.step(0.5);
    sim.drive(1, 1);
    sim.step(1.5);
    // The steering servos reach their 30° limit.
    expect(sim.jointValue(steer[0].joint)).toBeGreaterThan(0.4);
    expect(yaw(sim, base)).toBeGreaterThan(10);
    expect(position(sim, base)[1]).toBeGreaterThan(0.1);
    sim.dispose();
  });

  it('goes round the circle its steering asks, alike to the left and to the right: the inner knuckle turns further, the outer wheel runs faster', () => {
    const radii = [1, -1].map((side) => {
      const { sim, base } = simulate(make('car'));
      sim.step(0.5);
      // A third of its top speed, half its sharpest curve: 1.35 m from the middle of the rear axle to the point it turns about.
      sim.drive(0.4, 0.5 * side);
      sim.step(3);
      const steer = sim.actuators.filter((a) => a.kind === 'servo').map((a) => Math.abs(sim.jointValue(a.joint)));
      const [inner, outer] = side > 0 ? steer : [...steer].reverse();
      // 14.6° and 12.2° asked.
      expect(inner).toBeGreaterThan(outer + 0.03);
      let path = 0;
      let last = position(sim, base);
      const from = yaw(sim, base);
      let turned = 0;
      let heading = from;
      for (let i = 0; i < 80; i++) {
        sim.step(0.05);
        const now = position(sim, base);
        path += Math.hypot(now[0] - last[0], now[1] - last[1]);
        last = now;
        const h = yaw(sim, base);
        turned += ((h - heading + 540) % 360) - 180;
        heading = h;
      }
      sim.dispose();
      return path / ((Math.abs(turned) * Math.PI) / 180);
    });
    // The base's frame stands midway between the axles, 160 mm ahead of the rear one: its own circle is that much wider.
    const c = 0.5 * (Math.tan(Math.PI / 6) / (0.32 + 0.122 * Math.tan(Math.PI / 6)));
    const asked = Math.hypot(1 / c, 0.16);
    // The steering servos stop a little short of their angles against the tyres' scrub, so the car goes a few percent wide.
    // 105.4 % both ways when this was written.
    for (const r of radii) expect(r / asked).toBeGreaterThan(0.98);
    for (const r of radii) expect(r / asked).toBeLessThan(1.08);
    expect(Math.abs(radii[0] - radii[1]) / asked).toBeLessThan(0.01);
  });

  it('steers when its body reaches over the wheels: the robot\'s own shapes pass through each other, as in Gazebo and Isaac Sim', () => {
    const doc = make('car');
    // The body widened into a shell over the front wheels and their knuckles.
    doc.scene[0] = { ...doc.scene[0], size: [380, 440, 80] };
    const { sim, base } = simulate(doc);
    const steer = sim.actuators.filter((a) => a.kind === 'servo');
    sim.step(0.5);
    sim.drive(1, 1);
    sim.step(1.5);
    expect(sim.jointValue(steer[0].joint)).toBeGreaterThan(0.4);
    expect(yaw(sim, base)).toBeGreaterThan(10);
    expect(position(sim, base)[1]).toBeGreaterThan(0.1);
    sim.dispose();
  });

  it('gives a wheel with no speed no motor, and still runs on the other', () => {
    const doc = make('car');
    doc.robot!.joints[0].velocity = 0;
    const { sim, base } = simulate(doc);
    expect(sim.actuators.filter((a) => a.kind === 'motor')).toHaveLength(1);
    sim.drive(1, 0);
    sim.step(1);
    // Every body is somewhere, and every joint at some angle: nothing has become not a number.
    expect([...sim.poses()].every(Number.isFinite)).toBe(true);
    for (const a of sim.actuators) expect(Number.isFinite(sim.jointValue(a.joint))).toBe(true);
    expect(position(sim, base)[1]).toBeGreaterThan(0.02);
    sim.dispose();
  });
});

describe('the arm', () => {
  it('keeps pace with the clock when stepped a frame at a time', () => {
    const { sim } = simulate(make('arm'));
    // Sixty frames of a sixtieth of a second: each is eight time steps and a third, and the thirds add up.
    for (let i = 0; i < 60; i++) sim.step(1 / 60);
    expect(sim.time).toBeCloseTo(1, 2);
    sim.reset();
    expect(sim.step(0.0015)).toBe(0);
    expect(sim.step(0.0015)).toBe(1);
    sim.dispose();
  });

  it('moves a follower as far as the pose in the app does: a rack going 0.5 mm for each degree of its pinion', () => {
    const doc = make('arm');
    const [turret, shoulder] = doc.robot!.joints;
    // The upper arm slides sideways off the turret as the turret turns, the way a rack runs on a pinion.
    Object.assign(shoulder, { type: 'prismatic', axis: [1, 0, 0], lower: -60, upper: 60, mimic: { joint: turret.id, multiplier: 0.5, offset: 0 } });
    const { sim } = simulate(doc);
    const servo = sim.actuators.find((a) => a.joint === 'Turret_joint')!;
    sim.setTarget(servo.name, 1);
    sim.step(3);
    const turned = (sim.jointValue('Turret_joint') * 180) / Math.PI;
    expect(turned).toBeGreaterThan(40);
    const posed = forward(doc.robot!, doc.scene, new Map([[turret.id, turned]]));
    // Within half a millimeter of the 28 or so the app shows.
    expect(posed.values.get(shoulder.id)).toBeGreaterThan(20);
    expect(sim.jointValue('Shoulder') * 1000).toBeCloseTo(posed.values.get(shoulder.id)!, 0);
    sim.dispose();
  });

  it('holds a servo at its target within its range', () => {
    const { sim } = simulate(make('arm'));
    const shoulder = sim.actuators.find((a) => a.joint === 'Shoulder')!;
    expect(shoulder.kind).toBe('servo');
    expect(shoulder.min).toBeCloseTo(-Math.PI / 2, 3);
    expect(shoulder.max).toBeCloseTo(Math.PI / 2, 3);
    sim.setTarget(shoulder.name, 0.5);
    sim.step(2);
    expect(sim.jointValue('Shoulder')).toBeCloseTo(0.5, 1);
    // A target past the range is held at the range.
    sim.setTarget(shoulder.name, 9);
    sim.step(2);
    expect(sim.jointValue('Shoulder')).toBeCloseTo(Math.PI / 2, 1);
    expect(sim.jointValue('Nope')).toBeNaN();
    sim.dispose();
  });
});

/** How high the base link's frame is in the design, in meters: the middle of the base object. */
const bodyHeight = (doc: Doc): number => doc.scene.find((n) => n.id === doc.robot!.root)!.pos[2] / 1000;

describe('the quadruped', () => {
  it('stands on its feet', () => {
    const doc = make('quadruped');
    const { sim, base } = simulate(doc);
    sim.step(2);
    // The base's frame is in the body, as high as the design has it; it stays there as long as the legs hold.
    expect(Math.abs(position(sim, base)[2] - bodyHeight(doc))).toBeLessThan(0.01);
    for (const leg of ['front_left', 'rear_right']) expect(Math.abs(sim.jointValue(`Knee_${leg}`))).toBeLessThan(0.2);
    sim.dispose();
  });

  it('hangs still in the air while held, its legs swinging free, and starts again on the floor when let go', () => {
    const doc = make('quadruped');
    const { sim, base } = simulate(doc);
    expect(sim.floating).toBe(true);
    sim.step(0.5);
    const stood = position(sim, base);
    sim.hold(true);
    const hung = position(sim, base);
    // Level over where it began, and well clear of the floor.
    expect(hung[2]).toBeGreaterThan(stood[2] + 0.05);
    expect(Math.hypot(hung[0], hung[1])).toBeLessThan(1e-6);
    // Every joint thrown as far as it goes: the base does not move a hair, and nothing reaches the floor.
    for (const a of sim.actuators) sim.setTarget(a.name, a.max);
    sim.step(1.5);
    expect(position(sim, base)).toEqual(hung);
    expect(Math.abs(sim.jointValue('Knee_front_left'))).toBeGreaterThan(1);
    expect(sim.touchForces(['Foot_front_left', 'Foot_rear_right'])).toEqual(new Float32Array([0, 0]));
    expect(sim.floorContacts().length).toBe(0);
    // A reset leaves it hanging, at its start.
    sim.reset();
    expect(position(sim, base)).toEqual(hung);
    expect(Math.abs(sim.jointValue('Knee_front_left'))).toBeLessThan(1e-6);
    // Let go and started again, it stands where it stood.
    sim.hold(false);
    sim.reset();
    sim.step(0.5);
    expect(Math.abs(position(sim, base)[2] - stood[2])).toBeLessThan(0.005);
    sim.dispose();
  });

  it('has nothing to hold on an arm bolted down', () => {
    const { sim, base } = simulate(make('arm'));
    expect(sim.floating).toBe(false);
    const at = position(sim, base);
    sim.hold(true);
    sim.step(0.2);
    expect(position(sim, base)).toEqual(at);
    sim.dispose();
  });

  it('begins with its knees where their start has them, and holds them there', () => {
    const doc = make('quadruped');
    const knees = doc.robot!.joints.filter((j) => j.name.startsWith('Knee'));
    expect(knees).toHaveLength(4);
    // Inside the knee's range, whichever way it bends.
    const start = knees[0].upper > 25 ? 25 : -25;
    doc.robot!.joints = doc.robot!.joints.map((j) => (j.name.startsWith('Knee') ? { ...j, start } : j));
    const { sim, base } = simulate(doc);
    const rad = (start * Math.PI) / 180;
    for (const leg of ['front_left', 'rear_right']) expect(sim.jointValue(`Knee_${leg}`)).toBeCloseTo(rad, 5);
    // Bent knees bring the body down: it begins lower than it was designed, on its feet, and stays there.
    const begun = position(sim, base)[2];
    expect(begun).toBeLessThan(bodyHeight(doc) - 0.002);
    sim.step(2);
    for (const leg of ['front_left', 'rear_right']) expect(Math.abs(sim.jointValue(`Knee_${leg}`) - rad)).toBeLessThan(0.1);
    expect(Math.abs(position(sim, base)[2] - begun)).toBeLessThan(0.01);
    sim.dispose();
  });

  it('stands on the slope as it stands on the flat', () => {
    const doc = make('quadruped');
    doc.robot!.world = 'slope';
    const { sim, base } = simulate(doc);
    sim.step(3);
    const i = sim.bodies.indexOf(base);
    const p = sim.poses();
    const [w, x, y, z] = [p[7 * i + 3], p[7 * i + 4], p[7 * i + 5], p[7 * i + 6]];
    // The body's own up against the floor's, which is tilted 0.14 rad about X: upright on it, and the base's frame still as far from the floor as the design has it.
    const up = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
    const normal = [0, -Math.sin(0.14), Math.cos(0.14)];
    expect(up[0] * normal[0] + up[1] * normal[1] + up[2] * normal[2]).toBeGreaterThan(0.99);
    const [px, py, pz] = position(sim, base);
    expect(Math.abs(px * normal[0] + py * normal[1] + pz * normal[2] - bodyHeight(doc))).toBeLessThan(0.01);
    for (const leg of ['front_left', 'rear_right']) expect(Math.abs(sim.jointValue(`Knee_${leg}`))).toBeLessThan(0.2);
    sim.dispose();
  });

  it('has its training starter reward speed the way it is set to face', () => {
    const env = (doc: Doc): string => {
      const nodes = linkNodes(doc.scene);
      const geo = robotGeometry(nodes, Object.fromEntries(nodes.map((n) => [n.id, linkOf(doc.robot!, n.id).collision])), false);
      const pkg = buildMjcfModel(doc, new Map(geo.map((g) => [g.id, { ...g, visual: [] }])), doc.robot!, 'flat');
      return new TextDecoder().decode(pkg.files.find((f) => f.name === 'env.py')!.bytes);
    };
    const doc = make('quadruped');
    // With no wheels to say, it faces +Y until set to face another way.
    expect(env(doc)).toContain('self.forward = np.array([0,1,0], dtype=float)');
    expect(env({ ...doc, robot: { ...doc.robot!, faces: [1, 0, 0] } })).toContain('self.forward = np.array([1,0,0], dtype=float)');
  });

  it('feels the floor under every foot, and nothing under a sensor the model lacks', () => {
    const { sim } = simulate(make('quadruped'));
    sim.step(2);
    const forces = sim.touchForces(['Foot_front_left', 'Foot_rear_left', 'Foot_front_right', 'Foot_rear_right', 'Foot_fifth']);
    // Each foot carries a share of the body: a few newtons; a name the model has no sensor for reads -1.
    for (let i = 0; i < 4; i++) expect(forces[i]).toBeGreaterThan(0.1);
    expect(forces[4]).toBe(-1);
    sim.dispose();
  });

  it('touches the floor under its four lower legs and nowhere else', () => {
    const doc = make('quadruped');
    const { sim, base } = simulate(doc);
    sim.step(2);
    const at = sim.floorContacts();
    expect(at.length % 4).toBe(0);
    expect(at.length).toBeGreaterThanOrEqual(16);
    const [bx, by] = position(sim, base);
    const corners = new Set<string>();
    const touching = new Set<string>();
    for (let i = 0; i < at.length; i += 4) {
      // Each point is at the floor, and out at a corner of the body: under a leg, not under the trunk.
      expect(Math.abs(at[i + 2])).toBeLessThan(0.005);
      expect(Math.abs(at[i] - bx)).toBeGreaterThan(0.02);
      expect(Math.abs(at[i + 1] - by)).toBeGreaterThan(0.02);
      corners.add(`${Math.sign(at[i] - bx)},${Math.sign(at[i + 1] - by)}`);
      touching.add(sim.bodies[at[i + 3]]);
    }
    expect(corners.size).toBe(4);
    expect([...touching].sort()).toEqual(['Lower_leg_front_left', 'Lower_leg_front_right', 'Lower_leg_rear_left', 'Lower_leg_rear_right']);
    sim.dispose();
  });
});

describe('the linkage', () => {
  it.each(['linkage', 'palletizer', 'five-bar', 'lift'])('keeps the loops of the %s shut while its motor is told to go at once', (which) => {
    const xmls: string[] = [];
    const { sim } = simulate(make(which), (xml) => (xmls.push(xml), xml));
    // Where each pin is in its two bodies: the file gives it in the first, and the loop is shut as it begins.
    const frame = (body: string): [Vector3, Quaternion] => {
      const i = 7 * sim.bodies.indexOf(body);
      const p = sim.poses();
      return [new Vector3(p[i], p[i + 1], p[i + 2]), new Quaternion(p[i + 4], p[i + 5], p[i + 6], p[i + 3])];
    };
    const at = (body: string, local: Vector3): Vector3 => {
      const [pos, turn] = frame(body);
      return local.clone().applyQuaternion(turn).add(pos);
    };
    const pins = [...xmls[0].matchAll(/<connect .*body1="([^"]+)" body2="([^"]+)" anchor="([^"]+)"/g)].map(([, body1, body2, anchor]) => {
      const in1 = new Vector3(...(anchor.split(' ').map(Number) as [number, number, number]));
      const [pos, turn] = frame(body2);
      return { body1, body2, in1, in2: at(body1, in1).sub(pos).applyQuaternion(turn.invert()) };
    });
    expect(pins.length).toBe(which === 'palletizer' ? 2 : 1);
    const servo = sim.actuators.find((a) => /Crank|Shoulder/.test(a.joint))!;
    const from = sim.jointValue(servo.joint);
    sim.setTarget(servo.name, from + 0.35);
    let gap = 0;
    for (let i = 0; i < 100; i++) {
      sim.step(0.004);
      gap = Math.max(gap, ...pins.map((p) => at(p.body1, p.in1).distanceTo(at(p.body2, p.in2))));
    }
    expect(sim.jointValue(servo.joint) - from).toBeGreaterThan(0.3);
    // A step's give (under 0.5 mm in MuJoCo's own Python); a motor's damping on the bars and MuJoCo's own soft pin let the lift's open 29 mm.
    expect(gap).toBeLessThan(0.0008);
    sim.dispose();
  });

  it('swings on its crank alone: the passive joints go where the loop takes them, and the coupler stays level', () => {
    const { sim } = simulate(make('linkage'));
    // One servo, on the crank: a passive joint has none.
    expect(sim.actuators.map((a) => a.joint)).toEqual(['Crank_joint']);
    sim.setTarget(sim.actuators[0].name, 0.5);
    sim.step(2);
    expect(sim.jointValue('Crank_joint')).toBeCloseTo(0.5, 2);
    expect(sim.jointValue('Rocker_joint')).toBeCloseTo(0.5, 2);
    expect(sim.jointValue('Coupler_joint')).toBeCloseTo(-0.5, 2);
    // The loop is shut: the coupler has not turned, and sits where the crank's end carries it.
    const i = sim.bodies.indexOf('Coupler');
    const p = sim.poses();
    expect(Math.abs(p[7 * i + 3])).toBeCloseTo(1, 3);
    expect(p[7 * i + 2]).toBeCloseTo(0.015 + 0.1 * Math.cos(0.5), 3);
    sim.dispose();
  });
});

describe('a mecanum drive on wheels that are not the part, each replaced by one', () => {
  /** Every wheel the checks offer to replace, replaced; the design must then have nothing against it. */
  const replaced = (doc: Doc): Doc => {
    let next = doc;
    const offered = checkRobot(doc, new Map()).filter((p) => p.fix === 'mecanum-wheel');
    expect(offered.length).toBe(4);
    for (const p of offered) next = { ...next, ...withMecanumWheel(next.scene, next.robot!, p.link!)! };
    expect(checkRobot(next, new Map()).filter((p) => p.level === 'error')).toEqual([]);
    return next;
  };
  const slides = (doc: Doc): void => {
    const { sim, base } = simulate(doc);
    expect(sim.bodies.filter((b) => b.includes('_roller_')).length).toBe(36);
    sim.step(0.5);
    const start = position(sim, base);
    const turned = yaw(sim, base);
    sim.drive(0, 0, 1);
    sim.step(2);
    const end = position(sim, base);
    // It faces +Y, so its left is -X: as far as the reference rover on the part goes.
    expect(start[0] - end[0]).toBeGreaterThan(1);
    expect(Math.abs(end[1] - start[1])).toBeLessThan(0.05);
    expect(Math.abs(yaw(sim, base) - turned)).toBeLessThan(5);
    sim.dispose();
  };

  it('slides on wheels that were plain cylinders', () => {
    const doc = make('mecanum');
    doc.scene = doc.scene.map((n): SceneNode => (n.type === 'part' ? { id: n.id, name: n.name, type: 'shape', shape: 'cylinder', params: {}, pos: n.pos, rot: n.rot, size: n.size, hole: false, color: n.color } : n));
    slides(replaced(doc));
  });

  it('slides on a robot brought in from a ROS package, whose wheels come as meshes', () => {
    const source = make('mecanum');
    const nodes = linkNodes(source.scene);
    const geo = robotGeometry(nodes, Object.fromEntries(nodes.map((n) => [n.id, linkOf(source.robot!, n.id).collision])), true);
    const pkg = buildRobotPackage(source, new Map(geo.map((g) => [g.id, g])), source.robot!);
    const urdf = pkg.files.find((f) => f.name.endsWith('.urdf'))!;
    const imported = parseUrdf(urdf.bytes, pkg.files.filter((f) => f !== urdf).map((f) => ({ name: f.name, bytes: f.bytes })));
    expect(imported.robot.drive?.kind).toBe('mecanum');
    expect(imported.scene.filter((n) => n.type === 'part').length).toBe(0);
    setAssets(imported.assets);
    const doc: Doc = { ...emptyDoc(), name: imported.name, scene: imported.scene, assets: imported.assets, robot: imported.robot };
    const after = replaced(doc);
    // Each wheel is the 100 mm wheel again, where the mesh was.
    for (const w of after.scene.filter((n) => n.type === 'part')) {
      expect(w.type === 'part' && w.params.size).toBe('100');
      const was = imported.scene.find((n) => n.id === w.id)!;
      w.pos.forEach((x, i) => expect(x).toBeCloseTo(was.pos[i], 1));
    }
    slides(after);
  });
});
