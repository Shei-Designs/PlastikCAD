import { describe, expect, it } from 'vitest';
import { boxBounds, unionBounds } from './math';
import { makeShape } from './ops';
import { factorOf, scaledNode, scaledScene } from './scale';
import type { SceneNode, Vec3 } from './types';

const box = (id: string, pos: Vec3, size: Vec3 = [20, 20, 20]): SceneNode => ({ ...makeShape('box'), id, pos, size });

describe('scaling', () => {
  it('takes the lengths a resize leaves alone along', () => {
    const node: SceneNode = {
      ...makeShape('box'),
      size: [20, 30, 40],
      params: { radius: 2 },
      edges: [{ style: 'round', size: 1.5, spots: [] }],
      texture: { asset: 'a', mode: 'tile', scale: 10, turn: 0 },
    };
    const big = scaledNode(node, 3);
    expect(big.size).toEqual([60, 90, 120]);
    expect(big.type === 'shape' && big.params.radius).toBe(6);
    expect(big.edges?.[0].size).toBe(4.5);
    expect(big.texture?.scale).toBe(30);
    // The object it was made from is as it was.
    expect(node.edges?.[0].size).toBe(1.5);
  });

  it('leaves counts and the settings of a part alone', () => {
    const node = { ...makeShape('cylinder'), params: { sides: 24, radius: 1 } } as SceneNode;
    const big = scaledNode(node, 2);
    expect(big.type === 'shape' && big.params).toEqual({ sides: 24, radius: 2 });
  });

  it('grows the design from the middle of its foot, its objects keeping their places in it', () => {
    const base = [box('a', [40, 0, 10]), box('b', [80, 0, 30])];
    const scene = scaledScene({ base, whole: 0.5, each: {} }, boxBounds);
    const [before, after] = [base, scene].map((s) => unionBounds(s.map(boxBounds)));
    expect(after.min[2]).toBeCloseTo(before.min[2]);
    expect((after.min[0] + after.max[0]) / 2).toBeCloseTo(60);
    expect(after.max[0] - after.min[0]).toBeCloseTo(30);
    expect(scene[1].pos[0] - scene[0].pos[0]).toBeCloseTo(20);
  });

  it('grows one object from its own foot, on top of the scale of the design', () => {
    const base = [box('a', [40, 5, 10]), box('b', [80, 0, 10])];
    const scaling = { base, whole: 2, each: { a: 3 } };
    const [a, b] = scaledScene(scaling, boxBounds);
    expect(a.size).toEqual([120, 120, 120]);
    expect(boxBounds(a).min[2]).toBeCloseTo(0);
    expect(b.size).toEqual([40, 40, 40]);
    expect(factorOf(scaling, 'a')).toBe(6);
    expect(factorOf(scaling, 'b')).toBe(2);
  });

  it('gives back the very objects it was given at full size', () => {
    const base = [box('a', [40, 5, 10])];
    expect(scaledScene({ base, whole: 1, each: { a: 1 } }, boxBounds)[0]).toBe(base[0]);
  });
});
