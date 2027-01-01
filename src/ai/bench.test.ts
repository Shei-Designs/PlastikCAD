import { beforeAll, expect, it } from 'vitest';
import { initKernel } from '../geometry/kernel';
import { makeShape } from '../model/ops';
import type { SceneNode } from '../model/types';
import { Bench } from './bench';

beforeAll(async () => void (await initKernel()));

const shape = (id: string, x: number, more: Partial<SceneNode> = {}): SceneNode => ({ ...makeShape('box', [x, 0, 10]), id, name: id, ...more }) as SceneNode;

it('no command changes an object the user locked', async () => {
  for (const [name, args] of [
    ['change', { ids: ['kept'], size: [5, 5, 5] }],
    ['place', { ids: ['kept', 'free'], move: [1, 0, 0] }],
    ['rotate', { ids: ['kept'], axis: 'z', degrees: 30 }],
    ['group', { ids: ['kept', 'free'] }],
    ['remove', { ids: ['kept'] }],
    ['finish_edges', { id: 'kept', style: 'fillet', size: 2 }],
  ] as const) {
    const bench = new Bench();
    bench.scene = [shape('kept', 0, { locked: true }), shape('free', 40)];
    const before = JSON.stringify(bench.scene);
    const { ok, result } = await bench.run(name, args);
    expect([name, ok, JSON.stringify(result)]).toEqual([name, false, expect.stringContaining('locked by the user')]);
    expect(JSON.stringify(bench.scene)).toBe(before);
  }
});

it('a locked object can be placed against and copied, and the others changed', async () => {
  const bench = new Bench();
  bench.scene = [shape('kept', 0, { locked: true }), shape('free', 40)];
  expect(bench.context()).toContain('"locked":true');
  expect((await bench.run('place', { ids: ['free'], rules: [{ axis: 'x', side: 'min', to: 'kept', to_side: 'max' }] })).ok).toBe(true);
  expect((await bench.run('copy', { ids: ['kept'], grid: { count: [2, 1, 1], pitch: [0, 0, 0] } })).ok).toBe(true);
});

it('says as much of the objects as their number leaves room for, and finds them by name or place', async () => {
  const bench = new Bench();
  const row = (n: number): SceneNode[] => Array.from({ length: n }, (_, i) => shape(`Peg ${i + 1}`, i * 40, { id: `p${i + 1}` }));
  bench.scene = row(12);
  expect(JSON.parse(bench.context())).toMatchObject({ objects: expect.arrayContaining([expect.objectContaining({ id: 'p1', box: expect.anything() })]) });
  bench.scene = row(40);
  expect((JSON.parse(bench.context()) as { objects: string[] }).objects[1]).toMatch(/^p2 \| Peg 2 \| box \| /);
  bench.scene = [...row(300), shape('Bracket', 0, { id: 'b', pos: [0, 200, 10] })];
  const words = bench.context();
  expect(words.length).toBeLessThan(600);
  expect(words).toContain('300 × Peg (box)');
  const found = async (args: Record<string, unknown>): Promise<string[]> => ((await bench.run('find', args)).result as { objects: string[] }).objects.map((o) => o.split(' | ')[0]);
  expect(await found({ name: 'brack' })).toEqual(['b']);
  expect(await found({ near: 'p5', within: 25 })).toEqual(['p4', 'p6']);
  expect(await found({ at: [80, 0, 10] })).toEqual(['p3']);
  expect(await found({ name: 'peg' })).toHaveLength(40);
  await bench.run('group', { ids: ['p7', 'b'], name: 'Pair' });
  expect((await bench.run('find', { name: 'bracket' })).result).toMatchObject({ found: 1, objects: [expect.stringMatching(new RegExp(` \\| ${bench.scene.find((n) => n.name === 'Pair')!.id}$`))] });
  expect((await bench.run('find', {})).ok).toBe(false);
});
