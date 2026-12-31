import { describe, expect, it } from 'vitest';
import { multiply, rotation, scaling, translation } from '../model/math';
import type { Mat } from '../model/math';
import { blocksOf, boundsOfBlocks, boundsOfCorners } from './extents';

/** Figures that look random and are the same on every run. */
const figures = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/** Corners on a lumpy ball, `n` of them. */
function ball(n: number, next: () => number): Float32Array {
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const [a, z, r] = [next() * 2 * Math.PI, next() * 2 - 1, 20 + 3 * next()];
    out.set([r * Math.sqrt(1 - z * z) * Math.cos(a), 2 * r * Math.sqrt(1 - z * z) * Math.sin(a), 0.5 * r * z], i * 3);
  }
  return out;
}

describe('the bounds of a turned mesh', () => {
  it('come out the same from its blocks as from every corner, to the last digit', () => {
    const next = figures(7);
    const meshes = [
      ball(20_000, next),
      ball(5, next),
      // Flat, a line, and one corner alone.
      Float32Array.from({ length: 3000 }, (_, i) => (i % 3 === 2 ? 4 : next() * 50)),
      Float32Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? next() * 50 : 1)),
      new Float32Array([3, 4, 5]),
    ];
    for (const mesh of meshes) {
      const blocks = blocksOf(mesh);
      expect(blocks.order.length).toBe(mesh.length / 3);
      for (let k = 0; k < 40; k++) {
        const m: Mat = multiply(translation([next() * 90, -next() * 90, next()]), multiply(rotation([next() * 360, next() * 360, next() * 360]), scaling([next() + 0.1, k % 2 ? -1 : 1, 2])));
        expect(boundsOfBlocks(blocks, m)).toEqual(boundsOfCorners(mesh, m));
      }
    }
  });

  it('looks at few of the corners of a detailed mesh', () => {
    const mesh = ball(200_000, figures(3));
    const blocks = blocksOf(mesh);
    let looked = 0;
    const order = new Proxy(blocks.order, { get: (t, k) => (looked++, Reflect.get(t, k) as unknown) });
    boundsOfBlocks({ ...blocks, order }, rotation([20, 35, 50]));
    expect(looked).toBeGreaterThan(0);
    // A ball is the worst there is: as much of it is near its edge on every side. Six looks, one each way along each axis.
    expect(looked).toBeLessThan(200_000 * 0.25);
  });

  it('are empty for a mesh with no corners', () => {
    const none = new Float32Array(0);
    expect(boundsOfBlocks(blocksOf(none), rotation([10, 20, 30]))).toEqual(boundsOfCorners(none, rotation([10, 20, 30])));
  });
});
