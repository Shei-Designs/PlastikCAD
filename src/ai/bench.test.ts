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
