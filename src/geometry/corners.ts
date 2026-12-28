// Smooth corners: what is made where rounded edges of one set meet, in place of
// the crease their rounds would meet in. There are three kinds.
//
// - `ball`: every edge at the corner is rounded and all fold the same way (the
//   corner of a box, the tip of a pyramid, the bottom corner of a pocket). A
//   ball rests in the corner, or a few where no one ball touches all the faces.
// - `roll`: of three edges two fold one way and the third, square to the face
//   between them, the other (the foot of a block on a plate). The round of the
//   two is carried about the third, whether that is rounded or sharp.
// - `blend`: of three edges that fold the same way, two are rounded and the
//   third stays sharp. The crease is rounded by an arc that grows from nothing,
//   where the sharp edge ends, to the radius at the face the two share.
//
// All of it holds for a corner of flat faces only; another one keeps its crease.
// Inside and outside corners are worked out alike, as one is the other with
// material and air changed about.
import { add, cross, dot, length, normalize, scale, sub } from '../model/math';
import type { Vec3 } from '../model/types';
import type { EdgeSurface } from './edges';

/** One rounded or sharp edge where it leaves a corner. */
interface Spoke {
  run: number;
  /** Whether the corner is at the end of the run, not its start. */
  atEnd: boolean;
  /** The way along it from the corner. */
  along: Vec3;
  /** The faces beside it. */
  faces: [number, number];
  convex: boolean;
}

interface Base {
  at: Vec3;
  spokes: Spoke[];
  /** How far along each spoke the corner takes over from the rounds, for a radius of 1. */
  reach: number[];
  /** How far from the corner its faces are flat. */
  flat: number;
  /** A triangle beside the corner: the new surface looks like it. */
  beside: number;
}

interface Ball extends Base {
  kind: 'ball';
  /** The ways out of the faces (into them, for an inside corner). */
  normals: Vec3[];
  /** The middles of the balls for a radius of 1, from the corner, with the faces each touches. */
  apexes: { at: Vec3; on: number[] }[];
  /** The ball each spoke leaves from, and its two faces, as places in `normals`. */
  leaves: { apex: number; between: [number, number] }[];
}

interface Turned extends Base {
  kind: 'roll' | 'blend';
  /** The face the first two spokes share, and the walls beside them. The third spoke is between the walls. */
  floor: Vec3;
  walls: [Vec3, Vec3];
  /** Whether the third edge is rounded with the others. */
  third: boolean;
}

export type Corner = Ball | Turned;

/** Faces and edges closer to square, or to one plane, than this are taken to be so. */
const EVEN = 0.99999;

/** The corners of a surface where edges of `rounded` meet, as far as they can be smooth, and how many cannot. `finished` are all edges finished in any way. */
export function cornersOf(s: EdgeSurface, rounded: ReadonlySet<number>, finished: ReadonlySet<number>): { corners: Corner[]; creased: number } {
  const corners: Corner[] = [];
  let creased = 0;
  const flats = new Map<number, boolean>();
  const seen = new Set<number>();
  for (const r of rounded) {
    const { segments, closed } = s.runs[r];
    if (closed) continue;
    for (const v of [segments[0].a, segments[segments.length - 1].b]) {
      if (seen.has(v)) continue;
      seen.add(v);
      const keys = s.meeting.get(v)!;
      if (keys.filter((k) => rounded.has(s.sharp.get(k)!)).length < 2) continue;
      const corner = cornerAt(s, v, keys, rounded, finished, flats);
      if (corner) corners.push(corner);
      else creased++;
    }
  }
  return { corners, creased };
}

function cornerAt(s: EdgeSurface, v: number, keys: number[], rounded: ReadonlySet<number>, finished: ReadonlySet<number>, flats: Map<number, boolean>): Corner | null {
  if (keys.length < 3) return null;
  const spokes: Spoke[] = [];
  const normals = new Map<number, Vec3>();
  let beside = -1;
  for (const key of keys) {
    const run = s.sharp.get(key)!;
    // An edge finished in another way than these has a surface of its own here.
    if (run < 0 || (finished.has(run) && !rounded.has(run))) return null;
    const { segments, convex } = s.runs[run];
    const last = segments[segments.length - 1];
    const atEnd = last.b === v && s.sides.get(key)!.includes(last.left);
    const seg = atEnd ? last : segments[0];
    if (!atEnd && seg.a !== v) return null;
    spokes.push({ run, atEnd, along: scale(seg.along, atEnd ? -1 : 1), faces: [s.regionOf[seg.left], s.regionOf[seg.right]], convex });
    normals.set(s.regionOf[seg.left], s.normals[seg.left]);
    normals.set(s.regionOf[seg.right], s.normals[seg.right]);
    if (rounded.has(run)) beside = seg.left;
  }
  const faces = [...normals.keys()];
  if (faces.length !== keys.length) return null;
  const base = { at: s.points[v], flat: flatRound(s, v, normals, flats), beside };
  if (!(base.flat > 0)) return null;
  const on = spokes.map((k) => rounded.has(k.run));
  const alike = spokes.every((k) => k.convex === spokes[0].convex);
  if (alike && on.every(Boolean)) return ball(base, spokes, faces, normals);
  if (keys.length !== 3) return null;
  // Two that are rounded and fold alike, and the third.
  const odd = [2, 1, 0].find((i) => {
    const [p, q] = [0, 1, 2].filter((k) => k !== i);
    return on[p] && on[q] && spokes[p].convex === spokes[q].convex && (alike ? !on[i] : spokes[i].convex !== spokes[p].convex);
  });
  if (odd === undefined) return null;
  const [p, q] = [0, 1, 2].filter((k) => k !== odd).map((k) => spokes[k]);
  const shared = p.faces.find((f) => q.faces.includes(f));
  if (shared === undefined) return null;
  const floor = normals.get(shared)!;
  const wall = (k: Spoke): Vec3 => normals.get(k.faces.find((f) => f !== shared)!)!;
  const third = on[odd];
  const order = [p, q, spokes[odd]];
  if (alike) return { ...base, kind: 'blend', spokes: order, reach: [0, 0, 0], floor, walls: [wall(p), wall(q)], third };
  if (Math.abs(dot(order[2].along, floor)) < EVEN) return null;
  const [m, n] = [wall(p), wall(q)];
  const reach = third ? Math.sqrt((1 - dot(m, n)) / (1 + dot(m, n))) : 0;
  return { ...base, kind: 'roll', spokes: order, reach: [reach, reach, 0], floor, walls: [m, n], third };
}

/** How far round a corner its faces are flat: 0 where one is not even at the corner itself. */
function flatRound(s: EdgeSurface, v: number, normals: Map<number, Vec3>, flats: Map<number, boolean>): number {
  let reach = Infinity;
  for (const [region, n] of normals) {
    const even = (t: number): boolean => dot(s.normals[t], n) >= EVEN;
    let flat = flats.get(region);
    if (flat === undefined) flats.set(region, (flat = s.facesOf[region].every(even)));
    if (flat) continue;
    for (const t of s.facesOf[region]) {
      if (even(t)) continue;
      const [a, b, c] = [0, 1, 2].map((k) => s.points[s.triangles[t * 3 + k]]);
      // A triangle thinner than a rounding error has no way it faces.
      if (length(cross(sub(b, a), sub(c, a))) < 1e-9) continue;
      reach = Math.min(reach, toTriangle(s.points[v], a, b, c));
    }
  }
  return reach < 1e-6 ? 0 : reach;
}

/** Distance of a point from a triangle. */
function toTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const n = normalize(cross(sub(b, a), sub(c, a)));
  let distance = Infinity;
  let inside = true;
  for (const [from, to] of [[a, b], [b, c], [c, a]]) {
    const side = sub(to, from);
    if (dot(cross(side, sub(p, from)), n) < 0) inside = false;
    const t = Math.max(0, Math.min(1, dot(sub(p, from), side) / dot(side, side)));
    distance = Math.min(distance, length(sub(p, add(from, scale(side, t)))));
  }
  return inside ? Math.abs(dot(sub(p, a), n)) : distance;
}

/** The point three planes share, each `m · x = d`; null where they do not meet in one. */
function meet(m: [Vec3, Vec3, Vec3], d: number): Vec3 | null {
  const [a, b, c] = m;
  const det = dot(a, cross(b, c));
  if (Math.abs(det) < 1e-6) return null;
  return scale(add(add(cross(b, c), cross(c, a)), cross(a, b)), d / det);
}

function ball(base: Pick<Base, 'at' | 'flat' | 'beside'>, spokes: Spoke[], faces: number[], normalOf: Map<number, Vec3>): Ball | null {
  const way = spokes[0].convex ? 1 : -1;
  const normals = faces.map((f) => scale(normalOf.get(f)!, way));
  const apexes: Ball['apexes'] = [];
  for (let i = 0; i < normals.length; i++)
    for (let j = i + 1; j < normals.length; j++)
      for (let k = j + 1; k < normals.length; k++) {
        const at = meet([normals[i], normals[j], normals[k]], -1);
        if (!at || normals.some((n) => dot(n, at) > -1 + 1e-5) || apexes.some((a) => length(sub(a.at, at)) < 1e-3)) continue;
        apexes.push({ at, on: normals.flatMap((n, f) => (dot(n, at) > -1 - 1e-3 ? [f] : [])) });
      }
  const leaves: Ball['leaves'] = [];
  for (const spoke of spokes) {
    const between = spoke.faces.map((f) => faces.indexOf(f)) as [number, number];
    const apex = apexes.findIndex((a) => between.every((f) => a.on.includes(f)));
    if (apex < 0) return null;
    leaves.push({ apex, between });
  }
  const reach = leaves.map(({ apex }, i) => dot(apexes[apex].at, spokes[i].along));
  return reach.every((r) => r > 0) ? { ...base, kind: 'ball', spokes, reach, normals, apexes, leaves } : null;
}

/** What makes a corner smooth: a body to cut away or to add. */
export interface CornerBody {
  add: boolean;
  beside: number;
  /** The body as the outline of it at each height, with the place of a point in it that sees all of it. */
  rings?: Vec3[][];
  hub?: number;
  /** The body as triangles, each with a point it faces away from, and the outline the round of each spoke has to stop in, so that the two fit together. */
  faces?: { corners: Vec3[]; from: Vec3 }[];
  stops?: Outline[];
}

/** The outline of a round where it stops: the points of its arc, and those over the ends of the arc and over the edge, clear of the surface. */
export interface Outline {
  arc: Vec3[];
  over: [Vec3, Vec3];
  hub: Vec3;
}

/** From one unit vector to another in even steps, both ends exact. */
function arcOf(from: Vec3, to: Vec3, steps: number): Vec3[] {
  const angle = Math.acos(Math.max(-1, Math.min(1, dot(from, to))));
  return Array.from({ length: steps + 1 }, (_, i) => {
    if (i === 0 || angle < 1e-9) return from;
    if (i === steps) return to;
    const t = i / steps;
    return add(scale(from, Math.sin((1 - t) * angle) / Math.sin(angle)), scale(to, Math.sin(t * angle) / Math.sin(angle)));
  });
}

const angleOf = (a: Vec3, b: Vec3): number => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

/**
 * The body that makes a corner smooth at a radius of `size`; null where its faces are not flat that far. `stepsOf`
 * gives the facets round an angle, `runSteps` those a run has round it, `room` how far along each spoke a blend may
 * reach. `clear` is how far the body stands out of the surface.
 */
export function cornerBody(c: Corner, size: number, clear: number, stepsOf: (angle: number) => number, runSteps: (run: number) => number, room: number[]): CornerBody | null {
  const made = c.kind === 'ball' ? ballBody(c, size, clear, stepsOf, runSteps) : turnedBody(c, size, clear, stepsOf, runSteps, room);
  if (!made) return null;
  return made.far > c.flat ? null : { ...made.body, beside: c.beside };
}

type Made = { body: CornerBody; far: number } | null;

/** The normals from the middle of a patch out to one of its sides, a row for each step, the last one the side itself. */
function rowsTo(mid: Vec3, side: Vec3[], steps: number): Vec3[][] {
  const n = side.length - 1;
  return Array.from({ length: steps + 1 }, (_, k) => {
    if (k === 0) return [mid];
    if (k === steps) return side;
    const count = Math.max(1, Math.round((n * k) / steps));
    const spread = arcOf(side[0], side[n], count);
    return spread.map((d) => arcOf(mid, d, steps)[k]);
  });
}

/**
 * The triangles of a patch of a ball with the diagonals between them turned until the patch bulges everywhere: of the
 * ways to join points on a ball that is the one whose facets lie closest to it.
 */
function bulging(patch: Vec3[][], middle: Vec3): Vec3[][] {
  const given: Vec3[] = [];
  const points: Vec3[] = [];
  const index = new Map<string, number>();
  const triangles = patch.map((corners) => {
    const [a, b, c] = corners.map((p) => {
      const key = p.join();
      let v = index.get(key);
      if (v === undefined) {
        index.set(key, (v = points.length));
        given.push(p);
        points.push(sub(p, middle));
      }
      return v;
    });
    return dot(cross(points[a], points[b]), points[c]) > 0 ? [a, b, c] : [a, c, b];
  });
  /** The triangle that runs along an edge in this direction. */
  const along = new Map<string, number>();
  const enter = (t: number): void => [0, 1, 2].forEach((k) => along.set(`${triangles[t][k]},${triangles[t][(k + 1) % 3]}`, t));
  triangles.forEach((_, t) => enter(t));
  const volume = (a: number, b: number, c: number, d: number): number => dot(cross(sub(points[b], points[a]), sub(points[c], points[a])), sub(points[d], points[a]));
  const least = 1e-9 * length(points[0]) ** 3;
  const open = [...along.keys()];
  // Each turn makes the patch larger, so it comes to an end; the count only guards against rounding errors.
  for (let turns = triangles.length * 20; open.length && turns > 0; ) {
    const [a, b] = open.pop()!.split(',').map(Number);
    const [t, u] = [along.get(`${a},${b}`), along.get(`${b},${a}`)];
    if (t === undefined || u === undefined) continue;
    const [c, d] = [triangles[t].find((v) => v !== a && v !== b)!, triangles[u].find((v) => v !== a && v !== b)!];
    // The far corner of the one stands out of the other: the edge between them is a valley.
    if (volume(a, b, c, d) <= least || along.has(`${c},${d}`) || along.has(`${d},${c}`)) continue;
    turns--;
    along.delete(`${a},${b}`);
    along.delete(`${b},${a}`);
    triangles[t] = [a, d, c];
    triangles[u] = [d, b, c];
    enter(t);
    enter(u);
    open.push(`${a},${d}`, `${d},${b}`, `${b},${c}`, `${c},${a}`);
  }
  return triangles.map((t) => t.map((v) => given[v]));
}

function ballBody(c: Ball, size: number, clear: number, stepsOf: (angle: number) => number, runSteps: (run: number) => number): Made {
  const { normals, at } = c;
  // As the kernel is given them in a mesh, so that a point worked out for two bodies is one point.
  const exact = (p: Vec3): Vec3 => p.map(Math.fround) as Vec3;
  const middles = c.apexes.map((a) => add(at, scale(a.at, size)));
  const round = (apex: number, n: Vec3): Vec3 => exact(add(middles[apex], scale(n, size)));
  const lifted = (apex: number, f: number): Vec3 => exact(add(add(middles[apex], scale(normals[f], size)), scale(normals[f], clear)));
  const faces: NonNullable<CornerBody['faces']> = [];
  // The way from a ball back past the corner leads out of every face.
  const tip = exact(sub(at, scale(c.apexes[0].at, clear)));
  /** Triangles all facing away from a point. */
  const put = (from: Vec3, ...triangles: Vec3[][]): void => void faces.push(...triangles.map((corners) => ({ corners, from })));
  const stops = c.leaves.map(({ apex, between: [p, q] }, i): Outline => {
    const edge = add(at, scale(c.spokes[i].along, c.reach[i] * size));
    return {
      arc: arcOf(normals[p], normals[q], runSteps(c.spokes[i].run)).map((n) => round(apex, n)),
      over: [lifted(apex, p), lifted(apex, q)],
      hub: exact(add(edge, scale(add(normals[p], normals[q]), clear / (1 + dot(normals[p], normals[q]))))),
    };
  });
  /** The facets between two faces are the same from both sides. */
  const sideOf = (apex: number, p: number, q: number): Vec3[] | null => {
    const i = c.leaves.findIndex((l) => l.apex === apex && l.between.includes(p) && l.between.includes(q));
    if (i >= 0) {
      const [a, b] = c.leaves[i].between;
      const arc = arcOf(normals[a], normals[b], runSteps(c.spokes[i].run));
      return a === p ? arc : arc.reverse();
    }
    const [a, b] = [Math.min(p, q), Math.max(p, q)];
    const arc = arcOf(normals[a], normals[b], stepsOf(angleOf(normals[a], normals[b])));
    return a === p ? arc : arc.reverse();
  };
  let far = 0;
  c.apexes.forEach((apex, i) => {
    const mid = normalize(apex.on.reduce<Vec3>((sum, f) => add(sum, normals[f]), [0, 0, 0]));
    const x = normalize(sub(normals[apex.on[0]], scale(mid, dot(normals[apex.on[0]], mid))));
    const y = cross(mid, x);
    const around = [...apex.on].sort((p, q) => Math.atan2(dot(normals[p], y), dot(normals[p], x)) - Math.atan2(dot(normals[q], y), dot(normals[q], x)));
    // The part of the ball that shows, from its middle to each of its sides, in rows that share their corners.
    const steps = Math.max(...around.map((f) => stepsOf(angleOf(mid, normals[f]))));
    const patch: Vec3[][] = [];
    around.forEach((p, k) => {
      const q = around[(k + 1) % around.length];
      const rows = rowsTo(mid, sideOf(i, p, q)!, steps).map((row) => row.map((n) => round(i, n)));
      for (let r = 1; r < rows.length; r++) {
        const [near, wide] = [rows[r - 1], rows[r]];
        for (let a = 0, b = 0; a < near.length - 1 || b < wide.length - 1; ) {
          const step = b < wide.length - 1 && (a === near.length - 1 || (b + 1) * (near.length - 1) <= (a + 1) * (wide.length - 1));
          patch.push(step ? [near[a], wide[b], wide[b + 1]] : [near[a], wide[b], near[a + 1]]);
          if (step) b++;
          else a++;
        }
      }
      far = Math.max(far, length(sub(round(i, normals[p]), at)));
      // Where the next ball touches the same two faces, the round between them runs straight from one to the other.
      const j = c.apexes.findIndex((o, n) => n > i && o.on.includes(p) && o.on.includes(q));
      if (j < 0 || c.leaves.some((l) => l.apex === i && l.between.includes(p) && l.between.includes(q))) return;
      const side = sideOf(i, p, q)!;
      for (let a = 0; a < side.length - 1; a++) {
        const [p1, p2, q1, q2] = [round(i, side[a]), round(i, side[a + 1]), round(j, side[a]), round(j, side[a + 1])];
        put(add(p1, sub(p1, middles[i])), [p1, p2, q2], [p1, q2, q1]);
      }
    });
    // What is cut away lies outside the ball, so its skin there faces the ball's middle.
    for (const corners of bulging(patch, middles[i])) faces.push({ corners, from: add(corners[0], sub(corners[0], middles[i])) });
  });
  normals.forEach((n, f) => {
    // The cover over a face, clear of it: from the tip to the edges beside the face, and to where the balls touch it.
    const [one, two] = c.leaves.flatMap((l, i) => (l.between.includes(f) ? [{ apex: l.apex, hub: stops[i].hub }] : []));
    const inside = sub(tip, scale(n, size));
    const over = (apex: number): Vec3 => lifted(apex, f);
    put(inside, [tip, one.hub, over(one.apex)], [tip, two.hub, over(two.apex)]);
    // The balls that touch it, one after the other from the one edge to the other.
    const chain = chainOf(c, f, one.apex, two.apex);
    for (let k = 1; k < chain.length; k++) {
      const [a, b] = [chain[k - 1], chain[k]];
      const [p, q] = [round(a, normals[f]), round(b, normals[f])];
      put(inside, [tip, over(a), over(b)]);
      put(at, [p, q, over(b)], [p, over(b), over(a)]);
    }
  });
  c.leaves.forEach((_, i) => {
    const { arc, over, hub } = stops[i];
    const outline = [...arc, over[1], hub, over[0]];
    const h = arc.length + 1;
    for (let j = 1; j < outline.length - 1; j++) faces.push({ corners: [hub, outline[(h + j) % outline.length], outline[(h + j + 1) % outline.length]], from: at });
  });
  return { body: { add: !c.spokes[0].convex, beside: 0, faces, stops }, far };
}

/** The balls that touch a face, in order from the one at one of its edges to the one at the other: each shares another face with the next. */
function chainOf(c: Ball, face: number, from: number, to: number): number[] {
  const chain = [from];
  while (chain[chain.length - 1] !== to) {
    const here = c.apexes[chain[chain.length - 1]];
    const next = c.apexes.findIndex((a, i) => !chain.includes(i) && a.on.includes(face) && a.on.some((f) => f !== face && here.on.includes(f)));
    if (next < 0) break;
    chain.push(next);
  }
  return chain;
}

function turnedBody(c: Turned, size: number, clear: number, stepsOf: (angle: number) => number, runSteps: (run: number) => number, room: number[]): Made {
  const { at, floor } = c;
  const [first, second, last] = c.spokes;
  const pair = first.convex ? 1 : -1;
  const odd = last.convex ? 1 : -1;
  // The corner is cut in levels alongside the floor, counted from it towards the walls.
  const up = scale(floor, -pair);
  // The round beside each wall: how far out of the material it stands at each level, along `out`.
  const sides = c.walls.map((wall, i) => {
    const out = normalize(sub(wall, scale(floor, dot(wall, floor))));
    const middle = scale(add(floor, wall), (-pair * size) / (1 + dot(floor, wall)));
    const points = arcOf(floor, wall, runSteps(c.spokes[i].run)).map((n) => {
      const p = add(middle, scale(n, pair * size));
      return { level: dot(p, up), out: dot(p, out) };
    });
    points[0].level = 0;
    const lean = -dot(wall, up) / dot(wall, out);
    const outAt = (level: number): number => {
      if (level <= 0) return points[0].out;
      const k = points.findIndex((p) => p.level >= level - 1e-9);
      if (k <= 0) return lean * level;
      const [a, b] = [points[k - 1], points[k]];
      return a.out + ((b.out - a.out) * Math.min(1, (level - a.level) / (b.level - a.level)));
    };
    return { out, levels: points.map((p) => p.level), outAt };
  });
  const [m, n] = [sides[0].out, sides[1].out];
  const turn = 1 + dot(m, n);
  if (turn < 1e-3) return null;
  const top = Math.max(...sides.flatMap((s) => s.levels));
  const levels = [...new Set(sides.flatMap((s) => s.levels))].sort((a, b) => a - b).filter((l, i, all) => i === 0 || l - all[i - 1] > 1e-6);
  /** Where the lines of the two walls meet at a level. */
  const crossing = (level: number): Vec3 => {
    const [a, b] = sides.map((s) => s.outAt(level));
    const k = dot(m, n);
    const d = 1 - k * k;
    return add(add(at, scale(up, level)), add(scale(m, (a - k * b) / d), scale(n, (b - k * a) / d)));
  };
  // How much further along an edge an arc touches it, for each unit of its radius.
  const tangent = Math.sqrt((1 - dot(m, n)) / turn);
  let widest = size;
  if (c.kind === 'blend') {
    const start = crossing(0);
    [first, second].forEach((spoke, i) => (widest = Math.min(widest, (room[i] - dot(sub(start, at), spoke.along)) / tangent)));
    if (!(widest > size * 0.05)) return null;
  }
  const radius = (level: number): number => {
    if (c.kind === 'blend') return Math.max(0, widest * (1 - level / top));
    return Math.max(0, (c.third ? size : 0) + odd * sides[0].outAt(level));
  };
  const arc = arcOf(m, n, c.third ? runSteps(last.run) : stepsOf(angleOf(m, n)));
  let far = 0;
  const ring = (level: number, height = level): Vec3[] => {
    const r = radius(level);
    const corner = add(crossing(level), scale(up, height - level));
    const middle = sub(corner, scale(add(m, n), (odd * r) / turn));
    const points = arc.map((d) => add(middle, scale(d, odd * r)));
    const [from, to] = [points[0], points[points.length - 1]];
    far = Math.max(far, length(sub(from, at)), length(sub(to, at)));
    if (c.kind === 'blend') return [...points, add(to, scale(n, odd * clear)), add(corner, scale(add(m, n), (odd * clear) / turn)), add(from, scale(m, odd * clear))];
    // It meets the two rounds it carries on from where they stop, and overlaps them and what is behind it below that.
    return [...points, sub(middle, scale(add(m, n), (odd * clear) / turn))];
  };
  const rings = [ring(0, -clear), ...levels.map((l) => ring(l))];
  return { body: { add: c.kind === 'blend' ? odd < 0 : pair < 0, beside: 0, rings, hub: c.kind === 'blend' ? arc.length + 1 : arc.length }, far };
}
