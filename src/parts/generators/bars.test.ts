import { beforeAll, describe, expect, it } from 'vitest';
import { evaluate, initKernel } from '../testing';
import { QUALITY } from '../types';
import { bar } from './bars';
import { defaultParams } from './types';
import type { Params } from './types';

beforeAll(async () => {
  await initKernel();
});

const made = (over: Params = {}) => {
  const r = bar.build({ ...defaultParams(bar), ...over }, QUALITY.normal);
  return { ...r, stats: evaluate(r.solid).stats };
};
const size = ({ stats }: ReturnType<typeof made>) => stats.max.map((v, i) => v - stats.min[i]);
const lengthOf = (r: ReturnType<typeof made>) => r.info.find((i) => i.label === 'Bar length')?.value;
const area = (d: number) => (Math.PI / 4) * d * d;

describe('bars', () => {
  it('bends a bar round the radius asked for, between its two lengths', () => {
    const r = made({ diameter: 10, length: 40, angle1: 90, radius1: 20, leg1: 30 });
    expect(r.warnings).toEqual([]);
    const [x, y, z] = size(r);
    expect(x).toBeCloseTo(40 + 20 + 5, 1);
    expect(y).toBeCloseTo(5 + 20 + 30, 1);
    expect(z).toBeCloseTo(10, 1);
    const along = 40 + 30 + (Math.PI / 2) * 20;
    expect(lengthOf(r)).toBe(`${along.toFixed(1)} mm`);
    expect(r.stats.volume / (area(10) * along)).toBeGreaterThan(0.985);
    expect(r.stats.volume / (area(10) * along)).toBeLessThan(1.001);
  });

  it('is a straight bar without a bend, whatever its bends say', () => {
    const r = made({ bends: 0, length: 60, angle1: 170, radius1: 1 });
    expect(r.warnings).toEqual([]);
    expect(size(r)[0]).toBeCloseTo(60, 6);
    expect(made({ bends: 0, length: 0 }).stats.volume).toBeGreaterThan(0);
  });

  it('turns a bend about the bar: back the other way, or out of the plane', () => {
    // An S comes out running the way it went in; the same two bends unturned make a U.
    const s = made({ bends: 2, turn2: 180, leg1: 0 });
    expect(size(s)[0]).toBeCloseTo(40 + 20 + 20 + 40, 1);
    const u = made({ bends: 2, leg1: 0 });
    expect(size(u)[0]).toBeCloseTo(40 + 20 + 5, 1);
    expect(size(u)[2]).toBeCloseTo(10, 1);
    // A quarter turn stands the last length up; turning a round bar's first bend changes nothing.
    const up = made({ bends: 2, turn1: 75, turn2: 90 });
    expect(size(up)[2]).toBeCloseTo(5 + 20 + 40, 1);
    expect(size(up)[1]).toBeCloseTo(5 + 20 + 40 + 20 + 5, 1);
  });

  it('bends a flat bar edgewise, or the easy way when it is turned', () => {
    const flat: Params = { section: 'rect', width: 30, height: 4, radius1: 10 };
    const edge = made(flat);
    expect(edge.warnings).toHaveLength(1);
    expect(edge.warnings[0]).toMatch(/Bend 1: the radius was raised to 15.2 mm/);
    const easy = made({ ...flat, turn1: 90 });
    expect(easy.warnings).toEqual([]);
    expect(size(easy)[1]).toBeCloseTo(30, 6);
    expect(size(easy)[2]).toBeCloseTo(2 + 10 + 40, 1);
  });

  it('stays one sound solid where it meets itself', () => {
    // Two half circles make a ring, a torus all the way round.
    const ring = made({ length: 0, bends: 2, angle1: 180, leg1: 0, angle2: 180, leg2: 0 });
    expect(ring.stats.volume / (area(10) * 2 * Math.PI * 20)).toBeGreaterThan(0.985);
    expect(ring.stats.volume / (area(10) * 2 * Math.PI * 20)).toBeLessThan(1.001);
    // A loop that runs across its own start: the crossing counts once.
    const loop: Params = { length: 100, bends: 3, leg1: 30, leg2: 30, leg3: 100 };
    const crossed = made(loop);
    const along = 100 + 30 + 30 + 100 + 3 * (Math.PI / 2) * 20;
    // Two equal bars crossing square share 2/3 of the cube of their diameter.
    expect(crossed.stats.volume / (area(10) * along - (2 / 3) * 1000)).toBeCloseTo(1, 2);
    expect(crossed.stats.volume).toBeLessThan(area(10) * along - 600);
    const hollow = made({ ...loop, wall: 2 });
    expect(hollow.stats.volume).toBeGreaterThan(0);
    expect(hollow.stats.volume).toBeLessThan(crossed.stats.volume * 0.7);
  });

  it('builds all six bends, hollow and rectangular too', () => {
    for (const over of [{}, { wall: 2 }, { section: 'rect', width: 12, height: 6, corner: 1, wall: 1 }] as Params[]) {
      const r = made({ bends: 6, turn2: 90, turn3: -90, turn4: 45, turn5: 180, turn6: 30, angle4: 35, ...over });
      expect(r.warnings).toEqual([]);
      expect(r.stats.volume).toBeGreaterThan(0);
    }
  });
});
