// What the app tells a model of its work: the faults a change brought, and nothing of what was left alone.
import { beforeAll, expect, it } from 'vitest';
import { encodeFloat32, encodeUint32 } from '../io/base64';
import { initKernel, setAssets } from '../geometry/kernel';
import { makeShape } from '../model/ops';
import type { ImportNode, Scene, SceneNode, Vec3 } from '../model/types';
import { Bench } from './bench';
import { review } from './review';
import { work } from './work';

const cube = (name: string, pos: Vec3): SceneNode => ({ ...makeShape('box', pos), pos, size: [20, 20, 20], id: name, name });
/** A cube without its lid. */
const tray = (pos: Vec3): ImportNode => ({ ...cube('tray', pos), type: 'import', asset: 'tray', natural: [20, 20, 20] }) as unknown as ImportNode;

beforeAll(async () => {
  await initKernel();
  const positions = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1, (i >> 1) & 1, i >> 2].map((v) => v * 20 - 10)));
  const triangles = Uint32Array.from([0, 2, 1, 1, 2, 3, 0, 1, 4, 1, 5, 4, 1, 3, 5, 3, 7, 5, 3, 2, 7, 2, 6, 7, 2, 0, 6, 0, 4, 6]);
  setAssets({ tray: { kind: 'mesh', positions: encodeFloat32(positions), triangles: encodeUint32(triangles) } });
});

const reviewed = (now: Scene, before: Scene = []): string[] => {
  const [a, b] = [new Bench(), new Bench()];
  a.scene = now;
  b.scene = before;
  return review(a, b);
};

it('works on a design with a mesh that is not watertight, and says what cannot be measured', async () => {
  const before = [tray([0, 0, 10])];
  const scene = [...before, cube('lid', [0, 0, 30]), cube('far', [60, 0, 40])];
  const { facts, picture } = await work({ do: 'review', scene, before, draw: true });
  expect(facts).toContainEqual(expect.stringMatching(/^"far" hangs 30 mm/));
  expect(facts.join()).not.toContain('"lid" hangs');
  expect(facts).toContain('1 other object is as before the request.');
  expect(picture).not.toBeNull();
  expect(reviewed(before)).toContainEqual(expect.stringContaining('"tray" is an open mesh'));
  const bench = new Bench();
  bench.scene = scene;
  expect(bench.context()).toContain('"not_watertight":true');
  expect(await bench.run('probe', { axis: 'z', at: [0, 0, 0] })).toMatchObject({ ok: true, result: { left_out_as_not_watertight: ['tray'] } });
});

it('tells of what changed, and of what that did to the rest', () => {
  const [base, top, apart] = [cube('base', [0, 0, 10]), cube('top', [0, 0, 30]), cube('apart', [60, 0, 50])];
  const before = [base, top, apart];
  // Taken from under it, the base leaves the top hanging; the one that hung before is not mentioned.
  const facts = reviewed([top, apart], before);
  expect(facts).toEqual([expect.stringMatching(/^"top" hangs 20 mm/), '2 other objects are as before the request.']);
  // Moved into another, a new fault; still on the plate.
  expect(reviewed([{ ...base, pos: [5, 0, 15] }, top, apart], before)).toContain('"base" and "top" run into each other.');
  // The one changed in its color alone hung already.
  expect(reviewed([base, top, { ...apart, color: '#112233' }], before)).toContainEqual(expect.stringMatching(/^"apart" hangs .*It was so before the request/));
});

it('keeps the faults when there is too much to tell', () => {
  const many = Array.from({ length: 100 }, (_, i) => cube(`c${i}`, [(i % 10) * 30, Math.floor(i / 10) * 30, i === 99 ? 40 : 10]));
  const facts = reviewed(many);
  expect(facts).toHaveLength(61);
  expect(facts[0]).toMatch(/^"c99" hangs/);
  expect(facts[60]).toMatch(/^41 more findings are left out/);
});
