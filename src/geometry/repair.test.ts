import { describe, expect, it } from 'vitest';
import { meshProperties } from '../robot/inertia';
import type { MeshWithUV } from './mesh';
import { repairMesh } from './repair';

/** A 10 mm cube from faces of four corners each, every triangle with corners of its own, as an STL gives them. */
const FACES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
const at = (i: number, size = 10) => [i & 1 ? size : 0, i & 2 ? size : 0, i & 4 ? size : 0];
function cube(faces = FACES, change: (triangles: number[][][]) => void = () => {}): MeshWithUV {
  const t = faces.flatMap(([a, b, c, d]) => [[at(a), at(b), at(c)], [at(a), at(c), at(d)]]);
  change(t);
  return { positions: Float32Array.from(t.flat(2)), triangles: Uint32Array.from({ length: t.length * 3 }, (_, i) => i) };
}
const volume = (m: MeshWithUV) => meshProperties(m).volume;
/** Every edge is run along as often one way as the other. */
function closed({ triangles: t }: MeshWithUV): boolean {
  const sum = new Map<string, number>();
  for (let i = 0; i < t.length; i += 3) for (let k = 0; k < 3; k++) {
    const [a, b] = [t[i + k], t[i + ((k + 1) % 3)]];
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    sum.set(key, (sum.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  return [...sum.values()].every((n) => n === 0);
}

describe('repairing a mesh', () => {
  it('leaves a closed one as it is', () => {
    const r = repairMesh(cube());
    expect(r).toMatchObject({ joined: 0, dropped: 0, turned: 0, filled: 0, open: [] });
    expect(closed(r.mesh)).toBe(true);
    expect(r.mesh.positions).toHaveLength(24);
    expect(volume(r.mesh)).toBeCloseTo(1000, 3);
  });

  it('caps a missing side, flat however wide, facing out', () => {
    for (const missing of FACES) {
      const r = repairMesh(cube(FACES.filter((f) => f !== missing)));
      expect(r.filled).toBe(1);
      expect(closed(r.mesh)).toBe(true);
      expect(volume(r.mesh)).toBeCloseTo(1000, 3);
    }
  });

  it('joins corners that nearly meet, and drops faces given twice', () => {
    const r = repairMesh(cube(FACES, (t) => {
      t[3][1] = t[3][1].map((x) => x + 0.0001);
      t.push(t[0], t[0]);
      // The same face both ways is a fold with nothing in it.
      t.push([at(0), at(1), at(6)], [at(0), at(6), at(1)]);
    }));
    expect(r.joined).toBe(1);
    expect(r.dropped).toBe(4);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(1000, 1);
  });

  it('turns faces wound against their neighbors', () => {
    const r = repairMesh(cube(FACES, (t) => [1, 6, 7].forEach((i) => t[i].reverse())));
    expect(r).toMatchObject({ turned: 3, filled: 0 });
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(1000, 3);
  });

  it('leaves a wide hole that is not flat to be asked for, by its number', () => {
    // Two sides that meet are gone, at one end of a row of cubes far enough apart to be holes of their own.
    const one = cube(FACES.slice(0, 1).concat(FACES.slice(2, 5)));
    const n = one.positions.length;
    const positions = new Float32Array(2 * n);
    positions.set(one.positions);
    one.positions.forEach((x, i) => (positions[n + i] = x + (i % 3 === 0 ? 20 : 0)));
    const mesh = { positions, triangles: Uint32Array.from({ length: (2 * n) / 3 }, (_, i) => i) };
    const first = repairMesh(mesh);
    expect(first.open).toHaveLength(2);
    expect(closed(first.mesh)).toBe(false);
    // What is left keeps its number however often it is looked at.
    expect(repairMesh(first.mesh).open).toEqual(first.open);
    const second = repairMesh(first.mesh, [1]);
    expect(second.open).toEqual([first.open[0]]);
    const both = repairMesh(second.mesh, [0]);
    expect(both.open).toEqual([]);
    expect(closed(both.mesh)).toBe(true);
    expect(closed(repairMesh(mesh, 'all').mesh)).toBe(true);
  });

  it('fills a narrow slit that runs round a corner', () => {
    // A box of 100 mm whose front and right sides stop 0.4 mm short of its top.
    const [s, h] = [100, 99.6];
    const [a, b, c, d]: number[][] = [[0, 0], [s, 0], [s, s], [0, s]];
    const at = ([x, y]: number[], z: number) => [x, y, z];
    const quads = [
      [at(a, 0), at(d, 0), at(c, 0), at(b, 0)],
      [at(a, s), at(b, s), at(c, s), at(d, s)],
      [at(a, 0), at(b, 0), at(b, h), at(a, h)],
      [at(b, 0), at(c, 0), at(c, h), at(b, h)],
      [at(c, 0), at(d, 0), at(d, s), at(c, s)],
      [at(d, 0), at(a, 0), at(a, s), at(d, s)],
    ];
    // The two sides that stand whole meet the short ones part of the way up.
    const corners = quads.flatMap(([p, q, r, t]) => [p, q, r, p, r, t]);
    corners.push(at(a, 0), at(a, h), at(a, s), at(c, 0), at(c, s), at(c, h));
    const mesh = { positions: Float32Array.from(corners.flat()), triangles: Uint32Array.from(corners, (_, i) => i) };
    const r = repairMesh(mesh);
    expect(r.open).toEqual([]);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(s ** 3, -1);
  });

  it('keeps the texture of the faces, and gives a cap the color beside it', () => {
    const mesh = cube(FACES.slice(1));
    mesh.uv = Float32Array.from({ length: mesh.triangles.length * 2 }, (_, i) => (i % 2 ? 0.25 : 0.5));
    const { mesh: out } = repairMesh(mesh);
    expect(out.uv).toHaveLength(out.triangles.length * 2);
    expect(out.uv!.every((v, i) => v === (i % 2 ? 0.25 : 0.5))).toBe(true);
  });

  it('caps a rim of many corners', () => {
    // A cup of 400 sides with no lid.
    const n = 400;
    const ring = (z: number) => Array.from({ length: n }, (_, i) => [10 * Math.cos((2 * Math.PI * i) / n), 10 * Math.sin((2 * Math.PI * i) / n), z]);
    const [low, high] = [ring(0), ring(10)];
    const t = low.flatMap((p, i) => {
      const j = (i + 1) % n;
      return [[p, low[j], high[j]], [p, high[j], high[i]], [[0, 0, 0], low[j], p]];
    });
    const r = repairMesh({ positions: Float32Array.from(t.flat(2)), triangles: Uint32Array.from({ length: t.length * 3 }, (_, i) => i) });
    expect(r.filled).toBe(1);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(Math.PI * 1000, -1);
  });
});
