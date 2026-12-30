import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../model/types';
import { indexFeatures } from './features';
import type { FeatureIndex } from './features';
import { roundAt, roundUnder } from './round';
import type { Rounds } from './round';

const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** A round bar along Z from 0 to `height`, its facets at the given angles (degrees), closed at both ends; each corner goes through `put`. */
function bar(radius: number, height: number, angles: number[], put: (p: Vec3) => Vec3 = (p) => p): FeatureIndex {
  const out: number[] = [];
  const at = (a: number, z: number): Vec3 => put([radius * Math.cos((a * Math.PI) / 180), radius * Math.sin((a * Math.PI) / 180), z]);
  const tri = (...p: Vec3[]) => p.forEach((q) => out.push(...q));
  angles.forEach((a, i) => {
    const b = angles[(i + 1) % angles.length];
    tri(at(a, 0), at(b, 0), at(b, height));
    tri(at(a, 0), at(b, height), at(a, height));
    tri(put([0, 0, 0]), at(b, 0), at(a, 0));
    tri(put([0, 0, height]), at(a, height), at(b, height));
  });
  return indexFeatures(new Float32Array(out));
}
const even = (n: number) => Array.from({ length: n }, (_, i) => (i * 360) / n);
/** Facets of every size, as a mesh thinned by a modeller has them. */
const uneven = [0, 7, 21, 30, 52, 60, 88, 95, 120, 131, 150, 178, 190, 199, 226, 240, 247, 275, 290, 312, 325, 348];
/** Four triangles a facet: the first of each is on the side. */
const side = (facet: number) => facet * 4;
const near = (a: Vec3, b: Vec3, digits = 3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

describe('what is round under the pointer', () => {
  it('is the axis of a shaft, at the middle of its length, from any facet of it', () => {
    for (const angles of [even(8), even(32), even(96), uneven]) {
      const index = bar(12, 30, angles);
      for (const facet of [0, 3, angles.length - 1]) {
        const r = roundAt(index, side(facet), AXES)!;
        near(r.at, [0, 0, 15]);
        near(r.axis, [0, 0, 1]);
        expect(r.radius).toBeCloseTo(12, 3);
        expect(r.length).toBeCloseTo(30, 3);
      }
    }
  });

  it('is found on a part that stands askew, and on one a hair out of true is put true', () => {
    const lean = (deg: number) => {
      const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      return ([x, y, z]: Vec3): Vec3 => [x + 5, y * c - z * s, y * s + z * c];
    };
    const askew = roundAt(bar(12, 30, even(40), lean(25)), side(4), AXES)!;
    expect(Math.abs(askew.axis[1])).toBeCloseTo(Math.sin((25 * Math.PI) / 180), 3);
    expect(Math.abs(askew.axis[2])).toBeCloseTo(Math.cos((25 * Math.PI) / 180), 3);
    near(roundAt(bar(12, 30, even(40), lean(0.2)), side(4), AXES)!.axis, [0, 0, 1], 9);
  });

  it('is the circle round a flat end, and round an edge that is near', () => {
    const index = bar(12, 30, even(48));
    const end = roundUnder(index, [3, 1, 30], 3, 1, AXES)!;
    near(end.at, [0, 0, 30]);
    expect(end.length).toBe(0);
    near(roundUnder(index, [12, 0, 29.6], side(0), 1, AXES)!.at, [0, 0, 30]);
    near(roundUnder(index, [12, 0, 20], side(0), 1, AXES)!.at, [0, 0, 15]);
  });

  it('is nothing on a square bar', () => {
    const index = bar(12, 30, [45, 135, 225, 315]);
    for (let t = 0; t < 16; t++) expect(roundUnder(index, [0, 0, 15], t, 1, AXES)).toBeNull();
  });

  it('is worked out once for a whole surface', () => {
    const index = bar(12, 30, even(48));
    const known: Rounds = new Map();
    const first = roundAt(index, side(0), AXES, known);
    expect(known.size).toBe(96);
    expect(roundAt(index, side(20), AXES, known)).toBe(first);
  });
});
