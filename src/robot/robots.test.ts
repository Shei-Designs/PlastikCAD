// The reference robots (fixtures.ts) built with the real kernel. They must
// pass the checks and export cleanly in every format; with ROBOT_FIXTURES_OUT
// set, their MuJoCo models are written there for tools/mujoco_smoke.py to
// simulate, their ROS and SDF packages under its ros/ and sdf/ for
// tools/ros_smoke.sh, their Isaac Sim stages under usd/ for
// tools/isaac_stage_smoke.sh, and the designs themselves are saved under
// fixtures/robots for opening in the app.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, robotGeometry } from '../geometry/kernel';
import { serializeDoc } from '../model/file';
import { checkRobot } from './check';
import { buildIsaacStage, buildMjcfModel, buildRobotPackage, buildSdfModel } from './export';
import type { RobotPackage } from './export';
import { ROBOTS } from './fixtures';
import { linkNodes, linkOf } from './model';

beforeAll(async () => {
  await initKernel();
});

function write(pkg: RobotPackage, out: string): void {
  for (const f of pkg.files) {
    const path = join(out, pkg.name, f.name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, f.bytes);
  }
}

describe.each(ROBOTS)('the reference $file', ({ file, make }) => {
  it('passes the checks and exports in every format', () => {
    const doc = make();
    const robot = doc.robot!;
    const nodes = linkNodes(doc.scene);
    const geo = robotGeometry(nodes, Object.fromEntries(nodes.map((n) => [n.id, linkOf(robot, n.id).collision])), true);
    const geometry = new Map(geo.map((g) => [g.id, g]));
    expect(checkRobot(doc, new Map(geo.map((g) => [g.id, g.props])), robot)).toEqual([]);
    const packages = [buildRobotPackage(doc, geometry, robot), buildSdfModel(doc, geometry, robot), buildMjcfModel(doc, geometry, robot), buildIsaacStage(doc, geometry, robot)];
    for (const pkg of packages) expect(pkg.warnings).toEqual([]);
    const out = process.env.ROBOT_FIXTURES_OUT;
    if (out) {
      write(packages[0], join(out, 'ros'));
      write(packages[1], join(out, 'sdf'));
      write(packages[2], out);
      write(packages[3], join(out, 'usd'));
      writeFileSync(join('fixtures', 'robots', `${file}.plastikcad`), serializeDoc(doc));
    }
  });
});

// The reference quadruped again, crouched: its joints start well off the middle of their ranges, as a walking robot's
// do, which is what the starter scripts beside the MuJoCo model must keep it in (see tools/mujoco_smoke.py).
it('exports a quadruped that starts crouched, its home pose off the middle of its ranges', () => {
  const doc = ROBOTS.find((r) => r.file === 'quadruped')!.make();
  const starts: Record<string, number> = { Hip: 25, Knee: -50 };
  const joints = doc.robot!.joints.map((j) => ({ ...j, start: starts[j.name.split(' ')[0]] ?? j.start }));
  const robot = { ...doc.robot!, joints };
  const crouched = { ...doc, name: 'Crouched quadruped', robot };
  const nodes = linkNodes(doc.scene);
  const geo = robotGeometry(nodes, Object.fromEntries(nodes.map((n) => [n.id, linkOf(robot, n.id).collision])), true);
  expect(checkRobot(crouched, new Map(geo.map((g) => [g.id, g.props])), robot)).toEqual([]);
  const pkg = buildMjcfModel(crouched, new Map(geo.map((g) => [g.id, g])), robot);
  expect(pkg.warnings).toEqual([]);
  const xml = new TextDecoder().decode(pkg.files.find((f) => f.name.endsWith('.xml'))!.bytes);
  expect(xml).toMatch(/<key name="home" qpos="[^"]*0\.436332 -0\.872665/);
  if (process.env.ROBOT_FIXTURES_OUT) write(pkg, process.env.ROBOT_FIXTURES_OUT);
});
