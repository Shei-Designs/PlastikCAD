// The round thing under the pointer, for putting a joint on it: the shaft, bore
// or housing a triangle of a mesh is part of, as the axis it is round about.
// Meshes come as they come: turned by a lathe into even facets, or thinned by
// a modeller until the facets are of every size and the edges ragged. So
// nothing is taken from the edges alone. The surface is grown out from the
// triangle for as long as its corners lie on one cylinder, and the cylinder is
// fitted to those corners anew each time. Where an edge or a flat end is what
// is pointed at, the circle that runs there says the axis instead.
import type { Vec3 } from '../model/types';
import type { FeatureIndex } from './features';
import { cross, dot, normalize } from '../model/math';

/** A round place to put a joint: the middle of it, on the axis it is round about. */
export interface Round {
  at: Vec3;
  axis: Vec3;
  radius: number;
  /** How long it is along the axis, half of it each way from `at`; 0 for a circle. */
  length: number;
}

/** What has been found out about a mesh, by triangle: a surface is fitted once, however long the pointer stays on it. */
export type Rounds = Map<number, Round | null>;

/** Corners this near a cylinder (mm, or this share of its radius) lie on it. */
const NEAR = 0.04;
const NEAR_SHARE = 0.004;
/** A surface has to go this far round (degrees) to say where its middle is. */
const LEAST_SWEEP = 60;
/** An arc along an edge says less than a surface: it has to go farther round. */
const LEAST_ARC = 75;
/** Neighbouring facets of one round surface turn by no more than this: an eight-sided shaft is round, a six-sided one is not. */
const LEAST_COS = Math.cos((46 * Math.PI) / 180);
/** Axes within this of one of the directions given are along it: what is left is the mesh, not the part. */
const TRUE_COS = Math.cos((0.6 * Math.PI) / 180);
/** The most triangles a surface is grown to: enough for its fit, and quick enough to follow the pointer. */
const MOST = 3000;

interface Cylinder {
  at: Vec3;
  axis: Vec3;
  radius: number;
}

function basis(axis: Vec3): [Vec3, Vec3] {
  const u = normalize(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [u, cross(axis, u)];
}

/** Solves the symmetric system `a`·x = `b` (row by row, n by n) by elimination with pivoting; null when it has no one answer. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
    if (Math.abs(a[p][i]) < 1e-12) return null;
    [a[i], a[p]] = [a[p], a[i]];
    [b[i], b[p]] = [b[p], b[i]];
    for (let r = i + 1; r < n; r++) {
      const f = a[r][i] / a[i][i];
      for (let c = i; c < n; c++) a[r][c] -= f * a[i][c];
      b[r] -= f * b[i];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let c = i + 1; c < n; c++) b[i] -= a[i][c] * b[c];
    b[i] /= a[i][i];
  }
  return b;
}

/** The middle of the circle nearest to points of a plane; null when they are all in a line. */
function throughAll(points: [number, number][]): [number, number] | null {
  const a = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  // Counted from one of them, so that a part far from the middle of the design loses no figures.
  const [x0, y0] = points[0];
  for (const [px, py] of points) {
    const row = [px - x0, py - y0, 1];
    for (let r = 0; r < 3; r++) {
      b[r] += row[r] * (row[0] * row[0] + row[1] * row[1]);
      for (let c = 0; c < 3; c++) a[r][c] += row[r] * row[c];
    }
  }
  const by = solve(a, b);
  return by && [x0 + by[0] / 2, y0 + by[1] / 2];
}

/** Where the line through `p` along `n` meets the one through `q` along `m`; null when they run side by side. */
function meeting(p: [number, number], n: [number, number], q: [number, number], m: [number, number]): [number, number] | null {
  const det = m[0] * n[1] - n[0] * m[1];
  if (Math.abs(det) < 1e-6) return null;
  const s = (m[0] * (q[1] - p[1]) - m[1] * (q[0] - p[0])) / det;
  return [p[0] + s * n[0], p[1] + s * n[1]];
}

/**
 * The cylinder nearest the corners, from one that is near them already
 * (Gauss-Newton on their distances from it). With `turns` off its axis is kept
 * and only where it is and how wide are fitted.
 */
function fitted(from: Cylinder, corners: number[], at: Float32Array, turns: boolean): Cylinder | null {
  let { at: c, axis, radius } = from;
  const n = turns ? 5 : 3;
  for (let step = 0; step < 6; step++) {
    const [u, v] = basis(axis);
    const a = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const b = new Array<number>(n).fill(0);
    // Lengths are taken in radii, so that a turn and a shift weigh alike.
    for (const i of corners) {
      const d: Vec3 = [at[i * 3] - c[0], at[i * 3 + 1] - c[1], at[i * 3 + 2] - c[2]];
      const x = dot(d, u);
      const y = dot(d, v);
      const rho = Math.hypot(x, y);
      if (rho < 1e-9) return null;
      const z = dot(d, axis) / radius;
      const row = turns ? [x / rho, y / rho, 1, (x / rho) * z, (y / rho) * z] : [x / rho, y / rho, 1];
      const off = rho - radius;
      for (let r = 0; r < n; r++) {
        b[r] += row[r] * off;
        for (let k = 0; k < n; k++) a[r][k] += row[r] * row[k];
      }
    }
    // A short ring says little of which way its axis leans: held to where it is, a little.
    if (turns) for (const k of [3, 4]) a[k][k] += 1e-3 * corners.length;
    const by = solve(a, b);
    if (!by) return null;
    c = [c[0] + by[0] * u[0] + by[1] * v[0], c[1] + by[0] * u[1] + by[1] * v[1], c[2] + by[0] * u[2] + by[1] * v[2]];
    radius += by[2];
    if (turns) axis = normalize([axis[0] + (by[3] * u[0] + by[4] * v[0]) / radius, axis[1] + (by[3] * u[1] + by[4] * v[1]) / radius, axis[2] + (by[3] * u[2] + by[4] * v[2]) / radius]);
    if (!(radius > 0) || !Number.isFinite(radius)) return null;
    if (Math.hypot(...by) < 1e-7) break;
  }
  return { at: c, axis, radius };
}

/** The triangles round `seed`, nearest first, across edges that turn by no more than a facet of something round does. */
function around(index: FeatureIndex, seed: number, most: number): number[] {
  const { normals } = index;
  const { across } = index.surface;
  const out = [seed];
  const seen = new Set(out);
  for (let i = 0; i < out.length && out.length < most; i++) {
    const t = out[i];
    for (let k = 0; k < 3; k++) {
      const o = across[t * 3 + k];
      if (o < 0 || seen.has(o)) continue;
      if (normals[t * 3] * normals[o * 3] + normals[t * 3 + 1] * normals[o * 3 + 1] + normals[t * 3 + 2] * normals[o * 3 + 2] < LEAST_COS) continue;
      seen.add(o);
      out.push(o);
    }
  }
  return out;
}

/** The round surface the triangle is part of, as the axis through its middle, and the triangles found to lie on it. */
function surfaceAt(index: FeatureIndex, seed: number, along: Vec3[]): { round: Round; triangles: number[] } | null {
  const { normals } = index;
  const { corners: at, triangles: tri, across } = index.surface;
  const N = (t: number): Vec3 => [normals[t * 3], normals[t * 3 + 1], normals[t * 3 + 2]];
  const P = (i: number): Vec3 => [at[i * 3], at[i * 3 + 1], at[i * 3 + 2]];
  const n0 = N(seed);
  /** Whether the triangle lies on the cylinder: its corners do, and it faces straight away from the axis or to it. */
  const on = (c: Cylinder, u: Vec3, v: Vec3, t: number, near: number): boolean => {
    let mx = 0;
    let my = 0;
    for (let k = 0; k < 3; k++) {
      const i = tri[t * 3 + k];
      const d: Vec3 = [at[i * 3] - c.at[0], at[i * 3 + 1] - c.at[1], at[i * 3 + 2] - c.at[2]];
      const x = dot(d, u);
      const y = dot(d, v);
      if (Math.abs(Math.hypot(x, y) - c.radius) > near) return false;
      mx += x;
      my += y;
    }
    const n = N(t);
    const m = Math.hypot(mx, my);
    return m > 0 && Math.abs(dot(n, u) * mx + dot(n, v) * my) > 0.9 * m;
  };
  const nearOf = (r: number, slack: number) => slack * Math.max(NEAR, NEAR_SHARE * r);
  // Which growth last came by a triangle: a list to mark is quicker than a set to fill, some hundred times over.
  const passed = new Int32Array(tri.length / 3);
  let growth = 0;
  /** The surface grown from the seed for as long as it lies on `c`. */
  const grown = (c: Cylinder, slack: number): number[] => {
    const [u, v] = basis(c.axis);
    const near = nearOf(c.radius, slack);
    if (!on(c, u, v, seed, near)) return [];
    const out = [seed];
    passed[seed] = ++growth;
    for (let i = 0; i < out.length && out.length < MOST; i++) {
      for (let k = 0; k < 3; k++) {
        const o = across[out[i] * 3 + k];
        if (o < 0 || passed[o] === growth) continue;
        passed[o] = growth;
        if (on(c, u, v, o, near)) out.push(o);
      }
    }
    return out;
  };
  const marked = new Int32Array(at.length / 3);
  let marking = 0;
  const cornersOf = (triangles: number[]): number[] => {
    marking++;
    const out: number[] = [];
    for (const t of triangles) {
      for (let k = 0; k < 3; k++) {
        const i = tri[t * 3 + k];
        if (marked[i] === marking) continue;
        marked[i] = marking;
        out.push(i);
      }
    }
    return out;
  };
  const sweepOf = (c: Cylinder, corners: number[]): number => {
    const [u, v] = basis(c.axis);
    const angles = corners.map((i) => Math.atan2(dot([at[i * 3] - c.at[0], at[i * 3 + 1] - c.at[1], at[i * 3 + 2] - c.at[2]], v), dot([at[i * 3] - c.at[0], at[i * 3 + 1] - c.at[1], at[i * 3 + 2] - c.at[2]], u))).sort((a, b) => a - b);
    let gap = angles.length ? angles[0] + 2 * Math.PI - angles[angles.length - 1] : 2 * Math.PI;
    for (let i = 1; i < angles.length; i++) gap = Math.max(gap, angles[i] - angles[i - 1]);
    // The gap between two facets of a whole ring is no gap.
    const facet = (4 * Math.PI) / Math.max(4, angles.length);
    return ((2 * Math.PI - (gap <= Math.max(facet, 0.8) ? 0 : gap)) * 180) / Math.PI;
  };

  // Where to start: the seed with each of some neighbours it is turned from. Two facets of a cylinder say which way its
  // axis runs, and the circle through their corners where that is, or else the place their normals meet.
  let best: { c: Cylinder; triangles: number[] } | null = null;
  const hood = around(index, seed, 160);
  const middle = (t: number): Vec3 => {
    const [a, b, c] = [P(tri[t * 3]), P(tri[t * 3 + 1]), P(tri[t * 3 + 2])];
    return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
  };
  const m0 = middle(seed);
  let tried = 0;
  for (const other of hood) {
    const turn = cross(n0, N(other));
    const sine = Math.hypot(...turn);
    if (sine < 0.07 || sine > 0.95) continue;
    if (++tried > 24) break;
    let axis = normalize(turn);
    const straight = along.find((a) => Math.abs(dot(a, axis)) > 0.995);
    if (straight) axis = straight;
    const [u, v] = basis(axis);
    const flat = (p: Vec3): [number, number] => [dot(p, u), dot(p, v)];
    const pair = cornersOf([seed, other]).map((i) => flat(P(i)));
    for (const [cx, cy] of [throughAll(pair), meeting(flat(m0), flat(n0), flat(middle(other)), flat(N(other)))].filter((c) => c !== null)) {
      const h = dot(m0, axis);
      const radius = pair.reduce((sum, [x, y]) => sum + Math.hypot(x - cx, y - cy), 0) / pair.length;
      if (!(radius > 0.3) || radius > 1e4) continue;
      // Two facets of the surface found already say nothing new.
      if (best && Math.abs(dot(best.c.axis, axis)) > 0.99 && Math.abs(best.c.radius - radius) < 0.1 * radius) continue;
      let c: Cylinder | null = { at: [cx * u[0] + cy * v[0] + h * axis[0], cx * u[1] + cy * v[1] + h * axis[1], cx * u[2] + cy * v[2] + h * axis[2]], axis, radius };
      for (const slack of [8, 4, 2, 1, 1]) {
        const triangles = grown(c, slack);
        const corners = cornersOf(triangles);
        c = corners.length < 6 ? null : fitted(c, corners, at, triangles.length >= 6);
        if (!c) break;
      }
      if (!c) continue;
      const triangles = grown(c, 1);
      if (triangles.length < 6) continue;
      if (!best || triangles.length > best.triangles.length) best = { c, triangles };
      break;
    }
    if (best && best.triangles.length > 400) break;
  }
  if (!best) return null;
  let { c } = best;
  let { triangles } = best;
  // Along one of the directions a part is made to: exactly along it, and fitted anew.
  const straight = along.find((a) => Math.abs(dot(a, c.axis)) > TRUE_COS);
  if (straight) {
    const again = fitted({ ...c, axis: straight }, cornersOf(triangles), at, false);
    if (again) {
      const held = grown(again, 2);
      if (held.length >= 0.6 * triangles.length) {
        c = again;
        triangles = held;
      }
    }
  }
  const corners = cornersOf(triangles);
  if (sweepOf(c, corners) < LEAST_SWEEP) return null;
  // Halfway along what there is of it.
  let low = Infinity;
  let high = -Infinity;
  for (const i of corners) {
    const h = dot([at[i * 3] - c.at[0], at[i * 3 + 1] - c.at[1], at[i * 3 + 2] - c.at[2]], c.axis);
    low = Math.min(low, h);
    high = Math.max(high, h);
  }
  const h = (low + high) / 2;
  return { round: { at: [c.at[0] + h * c.axis[0], c.at[1] + h * c.axis[1], c.at[2] + h * c.axis[2]], axis: c.axis, radius: c.radius, length: high - low }, triangles };
}

/** The round surface the triangle is part of; null where it is part of none. What is found goes for every triangle of it. */
export function roundAt(index: FeatureIndex, seed: number, along: Vec3[] = [], known: Rounds = new Map()): Round | null {
  if (seed < 0 || seed * 3 >= index.surface.triangles.length) return null;
  const had = known.get(seed);
  if (had !== undefined) return had;
  const found = surfaceAt(index, seed, along);
  known.set(seed, found?.round ?? null);
  if (found) for (const t of found.triangles) if (!known.has(t)) known.set(t, found.round);
  return found?.round ?? null;
}

/**
 * The round thing at a pick on the surface: the circle whose edge is within
 * `reach` mm of it, else the round surface it is on, else the circle round it
 * on the flat face it is on (the end of a shaft, a flange). Its axis is kept
 * to one of `along` when it is nearly that.
 */
export function roundUnder(index: FeatureIndex, hit: Vec3, triangle: number, reach: number, along: Vec3[] = [], known?: Rounds): Round | null {
  const { normals } = index;
  if (triangle < 0 || triangle * 3 >= normals.length) return null;
  const straight = (axis: Vec3): Vec3 => along.find((a) => Math.abs(dot(a, axis)) > TRUE_COS) ?? axis;
  const whole = index.circles.filter((c) => c.sweep >= LEAST_ARC);
  let near: { round: Round; off: number } | null = null;
  let inside: Round | null = null;
  const n: Vec3 = [normals[triangle * 3], normals[triangle * 3 + 1], normals[triangle * 3 + 2]];
  for (const c of whole) {
    const d: Vec3 = [hit[0] - c.center[0], hit[1] - c.center[1], hit[2] - c.center[2]];
    const h = dot(d, c.normal);
    const rho = Math.sqrt(Math.max(0, dot(d, d) - h * h));
    const off = Math.hypot(rho - c.radius, h);
    const round = { at: c.center, axis: straight(c.normal), radius: c.radius, length: 0 };
    if (off <= Math.min(reach, c.radius / 2) && (!near || off < near.off)) near = { round, off };
    if (Math.abs(h) < 0.05 && Math.abs(dot(n, c.normal)) > 0.999 && rho < c.radius && (!inside || c.radius < inside.radius)) inside = round;
  }
  return near?.round ?? roundAt(index, triangle, along, known) ?? inside;
}
