// Rounding and chamfering an object's edges. The object's surface is read for
// its sharp edges, joined into runs that carry on without a corner (a straight
// edge, the rim of a cylinder, the whole outline of a slot). For a run to be
// finished, its two faces are followed away from the edge, across it at every
// segment, to where a ball of the radius asked for touches both; the section
// between the edge and the ball, swept along the run, is a body to cut away
// from an outside edge or to add in an inside one. Everything is worked out on
// the mesh itself, so it holds for imported models as for shapes and parts.
import { cornerBody, cornersOf } from './corners';
import type { Corner, CornerBody, Outline } from './corners';
import { CREASE_ANGLE } from './mesh';
import type { MeshData } from './mesh';
import { add, cross, dot, length, normalize, scale, sub } from '../model/math';
import type { EdgeSet, EdgeSpot, Vec3 } from '../model/types';

/** Positions this close (mm) are one vertex. */
const WELD = 1e-4;
/** A point this near (mm) to the line between two others is on it. */
const IN_LINE = 1e-3;
/** How far (mm) a cutter stands out of the surface it cuts from, so that nothing is left as thin as a rounding error. */
const CLEAR = 0.01;
/** Facets round a ball: as fine as the round shapes are shown, and twice that for a fine export. */
const ARC_STEP = (5.625 * Math.PI) / 180;
/** A facet may lie this far (mm) inside the round it stands for, and turn no more than this: what a small fillet needs no more facets for. */
const ROUND_ENOUGH = 0.0025;
const WIDEST_STEP = (22.5 * Math.PI) / 180;
/** Points a curved face is followed by at most, from the edge to where the ball touches it, and the numbers tried before that. */
const CURVE_STEPS = 6;
const CURVES = [1, 2, 3, CURVE_STEPS];
/** An edge is looked for this near to where it was, as a share of the object's diagonal: how far a rim moves when its number of sides is changed. */
const NEARBY = 0.03;
/** A face is followed across this many triangles at most. */
const MAX_WALK = 5000;
/** An edge with less room than this (mm) has next to none: it is not offered to pick, and is left sharp when others of its set have more, instead of holding them all to it. */
const LEAST = 0.1;

/** One straight piece of a run, with the triangle on each side: `left` is the one that runs along it from `a` to `b`. */
interface Segment {
  a: number;
  b: number;
  along: Vec3;
  left: number;
  right: number;
  /** The piece of it `left` and `right` are on, from vertex to vertex, where it is several in one line (see `inLine`). */
  piece: [number, number];
}

/** Edge segments that carry on from one to the next without a corner, all outside edges or all inside ones. */
interface EdgeRun {
  segments: Segment[];
  closed: boolean;
  /** An outside edge, to cut away from; else an inside one, to fill. */
  convex: boolean;
}

export interface EdgeSurface {
  points: Vec3[];
  /** Three vertices per triangle, in the order of the mesh it was read from. */
  triangles: Uint32Array;
  normals: Vec3[];
  /** The triangles on each edge, by `keyOf`. */
  sides: Map<number, number[]>;
  /** The run each sharp edge belongs to, by `keyOf`; one that is in none (an open rim) is -1. */
  sharp: Map<number, number>;
  /** The sharp edges at each vertex that has any, by `keyOf`. */
  meeting: Map<number, number[]>;
  regionOf: Int32Array;
  /** The triangles of each face. */
  facesOf: number[][];
  runs: EdgeRun[];
  diagonal: number;
}

const keyOf = (s: Pick<EdgeSurface, 'points'>, a: number, b: number): number => (a < b ? a * s.points.length + b : b * s.points.length + a);

/** Reads the edges of a closed mesh at the size the object has. */
export function readEdges(mesh: MeshData): EdgeSurface {
  const points: Vec3[] = [];
  const index = new Map<string, number>();
  const welded = new Uint32Array(mesh.positions.length / 3);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < welded.length; i++) {
    const p: Vec3 = [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
    const key = `${Math.round(p[0] / WELD)},${Math.round(p[1] / WELD)},${Math.round(p[2] / WELD)}`;
    let v = index.get(key);
    if (v === undefined) {
      v = points.length;
      index.set(key, v);
      points.push(p);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[k]);
        max[k] = Math.max(max[k], p[k]);
      }
    }
    welded[i] = v;
  }
  const triangles = mesh.triangles.map((v) => welded[v]);
  const count = triangles.length / 3;
  const normals: Vec3[] = [];
  const surface: EdgeSurface = { points, triangles, normals, sides: new Map(), sharp: new Map(), meeting: new Map(), regionOf: new Int32Array(count).fill(-1), facesOf: [], runs: [], diagonal: points.length ? length(sub(max, min)) : 0 };
  const { sides, sharp, meeting: at, regionOf, facesOf } = surface;
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]];
    normals.push(normalize(cross(sub(points[b], points[a]), sub(points[c], points[a]))));
    // A triangle welded to a line has no side to speak of.
    if (a === b || b === c || c === a) continue;
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const key = keyOf(surface, from, to);
      const list = sides.get(key);
      if (list) list.push(t);
      else sides.set(key, [t]);
    }
  }
  const cosCrease = Math.cos((CREASE_ANGLE * Math.PI) / 180);
  for (const [key, tris] of sides) if (tris.length !== 2 || dot(normals[tris[0]], normals[tris[1]]) < cosCrease) sharp.set(key, -1);

  // The faces: triangles joined across edges that are not sharp.
  let regions = 0;
  for (let seed = 0; seed < count; seed++) {
    if (regionOf[seed] >= 0) continue;
    const stack = [seed];
    const face: number[] = [];
    facesOf.push(face);
    regionOf[seed] = regions;
    while (stack.length) {
      const t = stack.pop()!;
      face.push(t);
      for (let k = 0; k < 3; k++) {
        const key = keyOf(surface, triangles[t * 3 + k], triangles[t * 3 + ((k + 1) % 3)]);
        if (sharp.has(key)) continue;
        for (const other of sides.get(key) ?? []) {
          if (regionOf[other] >= 0) continue;
          regionOf[other] = regions;
          stack.push(other);
        }
      }
    }
    regions++;
  }

  // The runs: sharp edges followed from one to the next while just two meet, near enough in line and folded the same way.
  for (const [key] of sharp) {
    for (const v of [Math.floor(key / points.length), key % points.length]) {
      const list = at.get(v);
      if (list) list.push(key);
      else at.set(v, [key]);
    }
  }
  const segmentFrom = (key: number, from: number): Segment | null => {
    const tris = sides.get(key)!;
    if (tris.length !== 2) return null;
    const [p, q] = [Math.floor(key / points.length), key % points.length];
    const to = p === from ? q : p;
    const runsAlong = (t: number): boolean => [0, 1, 2].some((k) => triangles[t * 3 + k] === from && triangles[t * 3 + ((k + 1) % 3)] === to);
    if (runsAlong(tris[0]) === runsAlong(tris[1])) return null;
    const [left, right] = runsAlong(tris[0]) ? tris : [tris[1], tris[0]];
    const span = sub(points[to], points[from]);
    return { a: from, b: to, along: normalize(span), left, right, piece: [from, to] };
  };
  const convex = (s: Segment): boolean => dot(cross(normals[s.left], normals[s.right]), s.along) > 0;
  const taken = new Set<number>();
  const onward = (s: Segment): { key: number; segment: Segment } | null => {
    const here = at.get(s.b)!;
    if (here.length !== 2) return null;
    const key = here.find((k) => k !== keyOf(surface, s.a, s.b))!;
    const segment = segmentFrom(key, s.b);
    return segment && convex(segment) === convex(s) && dot(segment.along, s.along) > cosCrease ? { key, segment } : null;
  };
  const turned = (s: Segment): Segment => ({ ...s, a: s.b, b: s.a, along: scale(s.along, -1), left: s.right, right: s.left, piece: [s.b, s.a] });
  for (const key of sharp.keys()) {
    if (taken.has(key)) continue;
    let first = segmentFrom(key, Math.floor(key / points.length));
    if (!first) continue;
    // Back to where the run starts, or once round.
    const start = keyOf(surface, first.a, first.b);
    let closed = false;
    for (let back = turned(first); ; ) {
      const next = onward(back);
      if (!next) {
        first = turned(back);
        break;
      }
      if (next.key === start) {
        closed = true;
        break;
      }
      back = next.segment;
    }
    const segments = [first];
    const run = surface.runs.length;
    sharp.set(keyOf(surface, first.a, first.b), run);
    taken.add(keyOf(surface, first.a, first.b));
    for (let next = onward(first); next && !taken.has(next.key); next = onward(next.segment)) {
      taken.add(next.key);
      sharp.set(next.key, run);
      segments.push(next.segment);
    }
    surface.runs.push({ segments: inLine(surface, segments, closed), closed, convex: convex(first) });
  }
  return surface;
}

/**
 * The segments of a run with those that lie in one line, between the same two flat faces, made one. Cutting a mesh leaves
 * points in the middle of its straight edges, some a hair from a corner: a piece that short next to a bend would leave no room for a finish.
 */
function inLine(s: EdgeSurface, segments: Segment[], closed: boolean): Segment[] {
  const sameFaces = (a: Segment, b: Segment): boolean => dot(s.normals[a.left], s.normals[b.left]) > 0.99999 && dot(s.normals[a.right], s.normals[b.right]) > 0.99999;
  // One that goes round is begun where its faces change, not in the middle of a line.
  const start = closed ? Math.max(0, segments.findIndex((seg, i) => !sameFaces(segments[(i + segments.length - 1) % segments.length], seg))) : 0;
  const out: Segment[] = [];
  /** The points passed over in the last one of `out`. */
  let passed: Vec3[] = [];
  const long = ([a, b]: [number, number]): number => length(sub(s.points[b], s.points[a]));
  for (const seg of [...segments.slice(start), ...segments.slice(0, start)]) {
    const had = out[out.length - 1];
    if (had && had.a !== seg.b && sameFaces(had, seg)) {
      const from = s.points[had.a];
      const along = normalize(sub(s.points[seg.b], from));
      const over = [...passed, s.points[seg.a]];
      if (over.every((p) => length(cross(sub(p, from), along)) < IN_LINE)) {
        const { left, right, piece } = long(had.piece) >= long(seg.piece) ? had : seg;
        out[out.length - 1] = { a: had.a, b: seg.b, along, left, right, piece };
        passed = over;
        continue;
      }
    }
    out.push(seg);
    passed = [];
  }
  return out;
}

/** The middle of a segment, or of the piece of it whose faces it goes by. */
const middle = (s: EdgeSurface, { piece: [a, b] }: Segment): Vec3 => scale(add(s.points[a], s.points[b]), 0.5);
const outward = (s: EdgeSurface, seg: Segment): Vec3 => normalize(add(s.normals[seg.left], s.normals[seg.right]));

/** An edge as it is picked from: the points along it, the way out from each stretch between them (three numbers each), and how a design refers to it. */
export interface EdgeLine {
  points: Float32Array;
  outs: Float32Array;
  spot: EdgeSpot;
  /** The faces beside it are too narrow for any finish, where other edges of the object have room. */
  tight?: true;
}

/** The edges of an object `size` large, in the order of its runs. */
export function linesOf(s: EdgeSurface, size: Vec3): EdgeLine[] {
  const round = (v: number): number => Math.round(v * 1e6) / 1e6 || 0;
  return s.runs.map((run) => {
    // Known from now on by the middle of its middle segment.
    const seg = run.segments[Math.floor(run.segments.length / 2)];
    const p = middle(s, seg);
    return {
      points: Float32Array.from([...s.points[run.segments[0].a], ...run.segments.flatMap((x) => s.points[x.b])]),
      outs: Float32Array.from(run.segments.flatMap((x) => outward(s, x))),
      spot: { at: [round(p[0] / size[0]), round(p[1] / size[1]), round(p[2] / size[2])], out: outward(s, seg).map(round) as Vec3 },
    };
  });
}

/** The same lines with those marked that have next to no room, even finished alone. On an object with none that has, all of it that small, no line is. */
export function withRoom(s: EdgeSurface, lines: EdgeLine[]): EdgeLine[] {
  const none: ReadonlySet<number> = new Set();
  const room = s.runs.map((run) => {
    const faces = facesAlong(s, run, none);
    return (['chamfer', 'round'] as const).some((style) => rings(s, run, faces, style, LEAST, false) !== null);
  });
  return room.includes(true) ? lines.map((l, i) => (room[i] ? l : { ...l, tight: true as const })) : lines;
}

/** The edge a spot is on: the nearest whose faces point the way they did, if it is near enough; -1 for one that is gone. */
export function lineAt(lines: Pick<EdgeLine, 'points' | 'outs'>[], spot: EdgeSpot, size: Vec3): number {
  const p: Vec3 = [spot.at[0] * size[0], spot.at[1] * size[1], spot.at[2] * size[2]];
  let best = -1;
  let nearest = NEARBY * length(size);
  lines.forEach(({ points, outs }, i) => {
    for (let k = 0; k < outs.length; k += 3) {
      if (outs[k] * spot.out[0] + outs[k + 1] * spot.out[1] + outs[k + 2] * spot.out[2] < 0.6) continue;
      const a: Vec3 = [points[k], points[k + 1], points[k + 2]];
      const span = sub([points[k + 3], points[k + 4], points[k + 5]], a);
      const t = Math.max(0, Math.min(1, dot(sub(p, a), span) / dot(span, span)));
      const d = length(sub(p, add(a, scale(span, t))));
      if (d < nearest) [nearest, best] = [d, i];
    }
  });
  return best;
}

const spotKey = ({ at, out }: EdgeSpot): string => `${at.join()},${out.join()}`;
/** For the lines of an object: the line each spot is just the name of, and what was found for each list of spots. */
const finders = new WeakMap<EdgeLine[], { named: Map<string, number>; found: WeakMap<EdgeSpot[], { size: string; at: number[] }> }>();

/** The edge each spot of a set is on (see `lineAt`). A set may be of thousands, and is asked for at every step of a slider: what was found is kept, and a spot that names an edge as it is now is not searched for. */
export function linesAt(lines: EdgeLine[], spots: EdgeSpot[], size: Vec3): number[] {
  let finder = finders.get(lines);
  if (!finder) finders.set(lines, (finder = { named: new Map(lines.map((l, i) => [spotKey(l.spot), i])), found: new WeakMap() }));
  const { named, found } = finder;
  const key = size.join('x');
  const had = found.get(spots);
  if (had?.size === key) return had.at;
  const at = spots.map((spot) => named.get(spotKey(spot)) ?? lineAt(lines, spot, size));
  found.set(spots, { size: key, at });
  return at;
}

// --- the section across an edge ---------------------------------------------------

/** A face followed away from the edge, across it: the points on the way, how far each is along, and the normal on each stretch between them. */
interface Profile {
  points: Vec3[];
  far: number[];
  normals: Vec3[];
  flat: boolean;
  /** The sharp edge the face ends at, by `keyOf`; null when it was not followed that far. */
  end: number | null;
  /** How far along a finish may meet it: all of it, or half where the edge it ends at is finished alike. */
  room: number;
}

function follow(s: EdgeSurface, seg: Segment, first: number, alike: ReadonlySet<number>): Profile {
  const origin = middle(s, seg);
  const side = (v: number): number => dot(sub(s.points[v], origin), seg.along);
  const inSection = (n: Vec3): Vec3 => normalize(sub(n, scale(seg.along, dot(n, seg.along))));
  const out: Profile = { points: [origin], far: [0], normals: [], flat: true, end: null, room: 0 };
  let t = first;
  let [p, q] = seg.piece;
  const start = inSection(s.normals[first]);
  for (let step = 0; step < MAX_WALK; step++) {
    const corner = [0, 1, 2].map((k) => s.triangles[t * 3 + k]).find((v) => v !== p && v !== q);
    if (corner === undefined) break;
    // The section leaves by the side whose ends lie on either side of it.
    if (side(corner) >= 0 === side(p) >= 0) p = corner;
    else q = corner;
    const [dp, dq] = [side(p), side(q)];
    const x = add(s.points[p], scale(sub(s.points[q], s.points[p]), dp / (dp - dq)));
    const step = length(sub(x, out.points[out.points.length - 1]));
    if (step > 1e-7) {
      const n = inSection(s.normals[t]);
      if (dot(n, start) < 0.99999) out.flat = false;
      out.points.push(x);
      out.far.push(out.far[out.far.length - 1] + step);
      out.normals.push(n);
    }
    const key = keyOf(s, p, q);
    if (s.sharp.has(key)) {
      out.end = key;
      break;
    }
    const next = s.sides.get(key)!.find((o) => o !== t);
    if (next === undefined) break;
    t = next;
  }
  const reach = out.far[out.far.length - 1];
  out.room = out.end !== null && alike.has(s.sharp.get(out.end)!) ? reach / 2 : reach;
  return out;
}

/** The point `far` along a profile, and the normal there, turning evenly from one stretch to the next. */
function along(p: Profile, far: number): { at: Vec3; normal: Vec3 } {
  let i = 0;
  while (i < p.normals.length - 1 && p.far[i + 1] < far) i++;
  const t = (far - p.far[i]) / (p.far[i + 1] - p.far[i]);
  const at = add(p.points[i], scale(sub(p.points[i + 1], p.points[i]), t));
  if (p.flat) return { at, normal: p.normals[0] };
  const joint = (k: number): Vec3 => (k <= 0 ? p.normals[0] : k >= p.normals.length ? p.normals[p.normals.length - 1] : normalize(add(p.normals[k - 1], p.normals[k])));
  return { at, normal: normalize(add(scale(joint(i), 1 - t), scale(joint(i + 1), t))) };
}

/** The nearest point of a profile to `c`: how far along it is, and its distance. */
function nearestOn(p: Profile, c: Vec3): { far: number; distance: number } {
  let best = { far: 0, distance: Infinity };
  for (let i = 0; i < p.normals.length; i++) {
    const span = p.far[i + 1] - p.far[i];
    const d = scale(sub(p.points[i + 1], p.points[i]), 1 / span);
    const t = Math.max(0, Math.min(span, dot(sub(c, p.points[i]), d)));
    const distance = length(sub(c, add(p.points[i], scale(d, t))));
    if (distance < best.distance) best = { far: p.far[i] + t, distance };
  }
  return best;
}

interface Contacts {
  left: number;
  right: number;
  center: Vec3 | null;
}

/** Where a finish of this size meets the two faces, and the middle of its ball; null when it runs off either. */
function contacts(left: Profile, right: Profile, convex: boolean, style: EdgeSet['style'], size: number): Contacts | null {
  // A face too thin to be followed at all has room for nothing.
  if (!left.normals.length || !right.normals.length) return null;
  if (style === 'chamfer') return size < left.room && size < right.room ? { left: size, right: size, center: null } : null;
  const way = convex ? -size : size;
  const centerAt = (far: number): Vec3 => {
    const { at, normal } = along(left, far);
    return add(at, scale(normal, way));
  };
  if (left.flat && right.flat) {
    const far = size * Math.sqrt((1 - dot(left.normals[0], right.normals[0])) / (1 + dot(left.normals[0], right.normals[0])));
    return far < left.room && far < right.room ? { left: far, right: far, center: centerAt(far) } : null;
  }
  // The ball rolls out along the one face until it no longer reaches into the other.
  const gap = (far: number): number => nearestOn(right, centerAt(far)).distance - size;
  const steps = 48;
  const furthest = Math.min(left.room, size * 20);
  for (let i = 1; i <= steps; i++) {
    let hi = (furthest * i) / steps;
    if (gap(hi) < 0) continue;
    let lo = (furthest * (i - 1)) / steps;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (gap(mid) < 0) lo = mid;
      else hi = mid;
    }
    const center = centerAt(hi);
    const other = nearestOn(right, center).far;
    return hi < left.room && other > 1e-9 && other < right.room - 1e-9 ? { left: hi, right: other, center } : null;
  }
  return null;
}

/** How far a face stands out between `steps` points along the first `far` of its profile. */
function bulgeOf(p: Profile, far: number, steps: number): number {
  if (p.flat) return 0;
  let bulge = 0;
  for (let i = 0; i < steps; i++) {
    const a = along(p, (far * i) / steps).at;
    const b = along(p, (far * (i + 1)) / steps).at;
    const m = along(p, (far * (i + 0.5)) / steps).at;
    bulge = Math.max(bulge, length(sub(m, scale(add(a, b), 0.5))));
  }
  return bulge;
}

/** The section across one segment, as a closed outline round it: the new surface from the left face to the right one, then back outside the old one. */
function sectionOf(left: Profile, right: Profile, convex: boolean, c: Contacts, size: number, arc: number, curve: number): Vec3[] {
  const from = along(left, c.left);
  const to = along(right, c.right);
  const out: Vec3[] = [];
  if (c.center) {
    const [u, v] = [sub(from.at, c.center), sub(to.at, c.center)];
    const angle = Math.acos(Math.max(-1, Math.min(1, dot(normalize(u), normalize(v)))));
    for (let i = 0; i <= arc; i++) {
      const t = i / arc;
      out.push(i === 0 ? from.at : i === arc ? to.at : add(c.center, add(scale(u, Math.sin((1 - t) * angle) / Math.sin(angle)), scale(v, Math.sin(t * angle) / Math.sin(angle)))));
    }
  }
  // Outside the surface for a body to cut with, inside it for one to add; further on a curved face, whose own facets stand out between the points.
  const way = convex ? 1 : -1;
  const clear = Math.min(CLEAR, size * 0.02);
  const lift = (p: Profile, far: number): number => clear + 2 * bulgeOf(p, far, curve);
  const outside = (p: Profile, far: number, by: number): Vec3 => {
    const { at, normal } = along(p, far);
    return add(at, scale(normal, way * by));
  };
  const [lifted, lowered] = [lift(left, c.left), lift(right, c.right)];
  if (!c.center) {
    // A straight cut goes on through both faces, to where the outline round it is, so that it meets each at a clean line.
    const across = normalize(sub(to.at, from.at));
    out.push(sub(from.at, scale(across, lifted / Math.max(0.05, Math.abs(dot(across, from.normal))))), add(to.at, scale(across, lowered / Math.max(0.05, Math.abs(dot(across, to.normal))))));
  }
  const first = c.center ? curve : curve - 1;
  for (let i = first; i > 0; i--) out.push(outside(right, (c.right * i) / curve, lowered));
  const [m, n] = [left.normals[0], right.normals[0]];
  out.push(add(left.points[0], scale(add(m, n), (way * Math.max(lifted, lowered)) / Math.max(0.05, 1 + dot(m, n)))));
  for (let i = 1; i <= first; i++) out.push(outside(left, (c.left * i) / curve, lifted));
  return out;
}

/** The two faces of a segment, followed as far as a finish may go. */
type Faces = { left: Profile; right: Profile }[];

const facesAlong = (s: EdgeSurface, run: EdgeRun, alike: ReadonlySet<number>): Faces => run.segments.map((seg) => ({ left: follow(s, seg, seg.left, alike), right: follow(s, seg, seg.right, alike) }));

/** The section at every vertex of a run, one outline each, and which point of an outline is the corner over the edge. */
interface Sections {
  all: Vec3[][];
  corner: number;
}

/** How many facets go round `angle` of a ball: fewer round a small one, whose facets are nowhere far from round. */
const stepsOf = (angle: number, size: number, fine: boolean): number => {
  const step = Math.min(WIDEST_STEP, Math.max(ARC_STEP, 2 * Math.acos(Math.max(0, 1 - ROUND_ENOUGH / size))));
  return Math.max(2, Math.ceil(angle / (fine ? step / 2 : step) - 1e-6));
};
/** The facets round an edge that is rounded: as many as its sharpest stretch asks for. */
const arcSteps = (s: EdgeSurface, run: EdgeRun, size: number, fine: boolean): number => stepsOf(Math.max(...run.segments.map((seg) => Math.acos(Math.max(-1, Math.min(1, dot(s.normals[seg.left], s.normals[seg.right])))))), size, fine);

/** An end of a run that stops `back` short of its corner, square to it, as the corner is carried round from there: in the outline `on`, where the corner's own body starts from one. */
interface Stop {
  back: number;
  on?: Outline;
}
/** How the start and the end of a run stop; null for one that goes all the way. */
type Short = [Stop | null, Stop | null];

/** The sections of a run, `short` of its ends; null when a finish of this size does not fit. */
function rings(s: EdgeSurface, run: EdgeRun, faces: Faces, style: EdgeSet['style'], size: number, fine: boolean, short: Short = [null, null]): Sections | null {
  const { segments, closed, convex } = run;
  const arc = style === 'chamfer' ? 1 : arcSteps(s, run, size, fine);
  const met: Contacts[] = [];
  for (const { left, right } of faces) {
    const c = contacts(left, right, convex, style, size);
    if (!c) return null;
    met.push(c);
  }
  // A curved face is followed closely only where it curves enough over so short a way.
  const near = Math.min(CLEAR, size * 0.02) / 4;
  const curve = CURVES.find((n) => n === CURVE_STEPS || faces.every((f, i) => bulgeOf(f.left, met[i].left, n) < near && bulgeOf(f.right, met[i].right, n) < near))!;
  // Each section from its segment's middle, as steps away from the edge.
  const sections: Vec3[][] = [];
  for (let i = 0; i < segments.length; i++) {
    const section = sectionOf(faces[i].left, faces[i].right, convex, met[i], size, arc, curve);
    const from = middle(s, segments[i]);
    sections.push(section.map((p) => sub(p, from)));
  }
  /** Moved along its segment onto the plane through `v` square to `n`. */
  const onto = (i: number, v: Vec3, n: Vec3): Vec3[] => {
    const { along: d } = segments[i];
    return sections[i].map((p) => add(v, sub(p, scale(d, dot(p, n) / dot(d, n)))));
  };
  const out: Vec3[][] = [];
  const count = segments.length;
  for (let i = 0; i < count + (closed ? 0 : 1); i++) {
    if (!closed && (i === 0 || i === count)) {
      const [seg, stop] = i === 0 ? [segments[0], short[0]] : [segments[count - 1], short[1]];
      if (stop) {
        const tip = i === 0 ? add(s.points[seg.a], scale(seg.along, stop.back)) : sub(s.points[seg.b], scale(seg.along, stop.back));
        const { on } = stop;
        const over = (p: Vec3, t: number): Vec3 => add(on!.hub, scale(sub(p, on!.hub), t)).map(Math.fround) as Vec3;
        const lifts = Array.from({ length: curve }, (_, k) => (k + 1) / curve);
        const end = on ? [...on.arc, ...[...lifts].reverse().map((t) => (t === 1 ? on.over[1] : over(on.over[1], t))), on.hub, ...lifts.map((t) => (t === 1 ? on.over[0] : over(on.over[0], t)))] : sections[i === 0 ? 0 : count - 1].map((p) => add(tip, p));
        // It goes on by a hair inside the corner's body, drawn in from the outline they share: two bodies that only touch may leave a wafer between them.
        const inside = on && end.map((p) => add(add(p, scale(sub(on.hub, p), 0.1)), scale(seg.along, i === 0 ? -CLEAR : CLEAR)));
        out.push(...(!inside ? [end] : i === 0 ? [inside, end] : [end, inside]));
      } else out.push(i === 0 ? endOf(s, run, 0, -1, sections[0]) : endOf(s, run, count - 1, 1, sections[count - 1]));
      continue;
    }
    const before = (i + count - 1) % count;
    const v = s.points[segments[i].a];
    const mitre = normalize(add(segments[before].along, segments[i].along));
    const [p, q] = [onto(before, v, mitre), onto(i, v, mitre)];
    out.push(p.map((a, j) => scale(add(a, q[j]), 0.5)));
  }
  // On the inside of a bend the sections close up: past the middle of it they would fold over.
  const skip = short[0]?.on ? 1 : 0;
  for (let i = 0; i < count; i++) {
    const [p, q] = [out[i + skip], out[(i + skip + 1) % out.length]];
    if (p.some((a, j) => dot(sub(q[j], a), segments[i].along) < 1e-6)) return null;
  }
  return { all: out, corner: out[0].length - 1 - (style === 'chamfer' ? curve - 1 : curve) };
}

/** The triangles at each vertex, and the box round each triangle (least, then most): what is near the end of a run is asked for at every end and size. */
interface Near {
  at: number[][];
  boxes: Float64Array;
}
const nears = new WeakMap<EdgeSurface, Near>();

function nearOf(s: EdgeSurface): Near {
  const had = nears.get(s);
  if (had) return had;
  const at: number[][] = s.points.map(() => []);
  const count = s.regionOf.length;
  const boxes = new Float64Array(count * 6);
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [s.triangles[t * 3], s.triangles[t * 3 + 1], s.triangles[t * 3 + 2]];
    at[a].push(t);
    if (b !== a) at[b].push(t);
    if (c !== a && c !== b) at[c].push(t);
    for (let k = 0; k < 3; k++) {
      boxes[t * 6 + k] = Math.min(s.points[a][k], s.points[b][k], s.points[c][k]);
      boxes[t * 6 + 3 + k] = Math.max(s.points[a][k], s.points[b][k], s.points[c][k]);
    }
  }
  const near = { at, boxes };
  nears.set(s, near);
  return near;
}

/**
 * The last section of an open run, drawn out or back to the face the edge ends at (`way` is 1 at its end, -1 at its
 * start): the edge may end on a slant or against a round wall, and nothing of it is to be left there, nor anything
 * else to be touched.
 */
function endOf(s: EdgeSurface, run: EdgeRun, i: number, way: 1 | -1, section: Vec3[]): Vec3[] {
  const seg = run.segments[i];
  const v = way > 0 ? seg.b : seg.a;
  const tip = s.points[v];
  const square = section.map((p) => add(tip, p));
  const d = scale(seg.along, way);
  const own = new Set([s.regionOf[seg.left], s.regionOf[seg.right]]);
  // The face at the end is the one there that looks most along the edge.
  let face = -1;
  let most = 0.2;
  const { at, boxes } = nearOf(s);
  for (const t of at[v]) {
    if (own.has(s.regionOf[t])) continue;
    const facing = Math.abs(dot(s.normals[t], d));
    if (facing > most) [face, most] = [t, facing];
  }
  if (face < 0) return square;
  const n = s.normals[face];
  // Ending in the open, a cutter goes on past the end; ending against a wall, what is added goes into it.
  const over = dot(n, d) > 0 === run.convex ? CLEAR : 0;
  // The face near there, carried on where the object itself is in the way of it: a point goes by the plane of the triangle it comes out nearest to.
  const span = 2 * Math.max(...section.map(length));
  const wall: number[] = [];
  for (const t of s.facesOf[s.regionOf[face]]) {
    const b = t * 6;
    if (boxes[b] > tip[0] + span || boxes[b + 3] < tip[0] - span || boxes[b + 1] > tip[1] + span || boxes[b + 4] < tip[1] - span || boxes[b + 2] > tip[2] + span || boxes[b + 5] < tip[2] - span) continue;
    if (Math.abs(dot(s.normals[t], d)) >= 0.1) wall.push(t);
  }
  return square.map((p) => {
    let best = { to: dot(sub(tip, p), n) / dot(d, n), distance: Infinity };
    for (const t of wall) {
      const [a, b, c] = [0, 1, 2].map((k) => s.points[s.triangles[t * 3 + k]]);
      const to = dot(sub(a, p), s.normals[t]) / dot(d, s.normals[t]);
      const distance = fromTriangle(add(p, scale(d, to)), a, b, c);
      if (distance < best.distance - 1e-9) best = { to, distance };
    }
    return add(p, scale(d, best.to + over));
  });
}

/** Distance of a point in the plane of a triangle from the triangle: 0 inside it. */
function fromTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const n = cross(sub(b, a), sub(c, a));
  let distance = Infinity;
  let inside = true;
  for (const [from, to] of [
    [a, b],
    [b, c],
    [c, a],
  ]) {
    const side = sub(to, from);
    if (dot(cross(side, sub(p, from)), n) < 0) inside = false;
    const t = Math.max(0, Math.min(1, dot(sub(p, from), side) / dot(side, side)));
    distance = Math.min(distance, length(sub(p, add(from, scale(side, t)))));
  }
  return inside ? 0 : distance;
}

/** What rounds or chamfers one run, or makes a corner smooth: a body to cut away, or to add. */
export interface EdgeTool {
  mesh: MeshData;
  add: boolean;
  /** For a corner that goes by what the edges left, so is made once they are. */
  corner: boolean;
  /** A triangle of the surface beside the edge: the new surface looks like it. */
  beside: number;
  /** The set it is of, by its number, and the line it finishes; null for a corner. */
  set: number;
  line: number | null;
}

function sweep(run: Pick<EdgeRun, 'closed'>, { all, corner }: Sections): MeshData {
  const size = all[0].length;
  const positions = Float32Array.from(all.flat(2));
  const triangles: number[] = [];
  const last = run.closed ? all.length : all.length - 1;
  for (let i = 0; i < last; i++) {
    const next = (i + 1) % all.length;
    for (let j = 0; j < size; j++) {
      const k = (j + 1) % size;
      triangles.push(i * size + j, next * size + j, next * size + k, i * size + j, next * size + k, i * size + k);
    }
  }
  if (!run.closed) {
    // The ends, as a fan from the corner outside the edge, which sees all of the outline.
    const base = (all.length - 1) * size;
    for (let j = 1; j < size - 1; j++) {
      const [p, q] = [(corner + j) % size, (corner + j + 1) % size];
      triangles.push(corner, p, q);
      triangles.push(base + corner, base + q, base + p);
    }
  }
  // The outline runs one way round a cutter and the other round what is added.
  let volume = 0;
  const at = (v: number): Vec3 => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
  const origin = at(0);
  for (let i = 0; i < triangles.length; i += 3) volume += dot(sub(at(triangles[i]), origin), cross(sub(at(triangles[i + 1]), origin), sub(at(triangles[i + 2]), origin)));
  if (volume < 0) for (let i = 0; i < triangles.length; i += 3) [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2], triangles[i + 1]];
  return { positions, triangles: Uint32Array.from(triangles) };
}

/** What became of a set of edges on the object as it is. */
export interface EdgeOutcome {
  /** How many of its edges are no longer there. */
  missing: number;
  /** The largest size that fits all the edges that are, or, where each has the size asked for or none, any of them; 0 when none does. The set is held to it. */
  largest: number;
  /** The lines of its edges left sharp, as they have too little room and others have more. */
  sharp: number[];
  /** How many edges (which are among `sharp`) and corners were left as they are, as no sound body could be made for them. */
  unsound: { edges: number; corners: number };
  /** Corners that were to be smooth and are not: a face there is curved, or edges meet in a way there is no smooth corner for. */
  creased: number;
  /** Smooth corners of a kind only this app makes, which have no exact form in a STEP file. */
  own: number;
  /** Each edge has the size asked for or none (see `edgeTools`): `largest` is the most any of them has room for. */
  each?: true;
}

/** A set of finished edges as it is made: the lines it is on, as runs of points, and the size it has. */
export interface FinishedEdges {
  style: EdgeSet['style'];
  size: number;
  /** It has smooth corners that have no exact form. */
  own: boolean;
  lines: ArrayLike<number>[];
}

/** What finding a finish takes that does not depend on its size, kept with the surface it is of: a size is changed many times over while a slider is moved. */
interface Known {
  size: string;
  lines: EdgeLine[];
  /** The faces beside each run and the most that fits there, by the runs finished alike with it and the style. */
  work: Map<string, { run: EdgeRun; faces: Faces }[]>;
  largest: Map<string, number[]>;
  corners: Map<string, Corners>;
}
const known = new WeakMap<EdgeSurface, Known>();

function knownOf(s: EdgeSurface, size: Vec3): Known {
  const key = size.join('x');
  let k = known.get(s);
  if (!k || k.size !== key) known.set(s, (k = { size: key, lines: linesOf(s, size), work: new Map(), largest: new Map(), corners: new Map() }));
  return k;
}

/** The value under `key`, made if it is not there yet. */
function kept<T>(map: Map<string, T>, key: string, make: () => T): T {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = make()));
  return value;
}

/** The corners of a set, and what they ask of its runs. */
interface Corners {
  corners: Corner[];
  creased: number;
  /** The largest radius with room on every edge for the corners at its ends. */
  largest: number;
}

/** How far a run goes on straight from one of its ends, and whether that is all of it. */
function straight(s: EdgeSurface, run: EdgeRun, atEnd: boolean): { length: number; whole: boolean } {
  const segments = atEnd ? [...run.segments].reverse() : run.segments;
  const bend = segments.findIndex((seg) => dot(seg.along, segments[0].along) < 0.99999);
  const part = bend < 0 ? segments : segments.slice(0, bend);
  return { length: part.reduce((sum, seg) => sum + length(sub(s.points[seg.b], s.points[seg.a])), 0), whole: bend < 0 };
}

/** The corners between the runs in `rounded`. Those with less room than `least` keep their crease: all of them, or, with `hold`, only where others have more. */
function cornersWithin(s: EdgeSurface, rounded: ReadonlySet<number>, finished: ReadonlySet<number>, least: number, hold: boolean): Corners {
  const { corners, creased } = cornersOf(s, rounded, finished);
  /** What each corner has room for. */
  const roomOf = (among: Corner[]): Map<Corner, number> => {
    const most = new Map(among.map((c) => [c, Infinity]));
    const reach = new Map<number, { sum: number; of: Corner[] }>();
    for (const c of among) {
      c.spokes.forEach(({ run, atEnd }, i) => {
        if (!(c.reach[i] > 0)) return;
        const { length: room, whole } = straight(s, s.runs[run], atEnd);
        // An edge straight from end to end is shared by the corners at both.
        const had = whole ? reach.get(run) : undefined;
        const shared = { sum: c.reach[i] + (had?.sum ?? 0), of: [...(had?.of ?? []), c] };
        if (whole) reach.set(run, shared);
        for (const o of shared.of) most.set(o, Math.min(most.get(o)!, room / shared.sum));
      });
    }
    return most;
  };
  const all = roomOf(corners);
  // As with the edges: a corner with next to no room keeps its crease, instead of holding the others to it.
  const roomy = corners.filter((c) => all.get(c)! >= least);
  const smooth = roomy.length || !hold ? roomy : corners;
  const largest = Math.min(Infinity, ...(smooth === corners ? all : roomOf(smooth)).values());
  return { corners: smooth, creased: creased + corners.length - smooth.length, largest: Math.floor(largest * 100 + 1e-6) / 100 };
}

/** The mesh of a corner's body: as its outlines are swept, or from its triangles, each turned to face the way it should. */
function bodyMesh({ rings, hub, faces }: CornerBody): MeshData {
  if (!faces) return sweep({ closed: false }, { all: rings!, corner: hub! });
  const positions: number[] = [];
  const index = new Map<string, number>();
  const triangles: number[] = [];
  for (const { corners, from } of faces) {
    const [a, b, c] = corners.map((p) => {
      const key = p.join();
      let v = index.get(key);
      if (v === undefined) {
        index.set(key, (v = positions.length / 3));
        positions.push(...p);
      }
      return v;
    });
    const [p, q, r] = corners;
    triangles.push(...(dot(cross(sub(q, p), sub(r, p)), sub(p, from)) >= 0 ? [a, b, c] : [a, c, b]));
  }
  return { positions: Float32Array.from(positions), triangles: Uint32Array.from(triangles) };
}

/** The bodies that make corners smooth, and how far short of them the runs there stop, by run. */
function cornerTools(s: EdgeSurface, corners: Corner[], size: number, fine: boolean, set: number): { tools: EdgeTool[]; short: Map<number, Short>; own: number } {
  const short = new Map<number, Short>();
  const tools: EdgeTool[] = [];
  let own = 0;
  const clear = Math.min(CLEAR, size * 0.02);
  for (const c of corners) {
    const room = c.spokes.map(({ run, atEnd }) => {
      const { length: all, whole } = straight(s, s.runs[run], atEnd);
      if (!whole) return all;
      const other = corners.find((o) => o !== c && o.spokes.some((k) => k.run === run));
      return other ? Math.min(all / 2, all - other.reach[other.spokes.findIndex((k) => k.run === run)] * size) : all;
    });
    const made = cornerBody(c, size, clear, (angle) => stepsOf(angle, size, fine), (run) => arcSteps(s, s.runs[run], size, fine), room);
    if (!made) continue;
    tools.push({ mesh: bodyMesh(made), add: made.add, corner: c.kind !== 'ball', beside: made.beside, set, line: null });
    if (c.kind === 'blend' || (c.kind === 'roll' && !c.third)) own++;
    if (c.kind === 'blend') continue;
    for (const [i, { run, atEnd }] of c.spokes.entries()) {
      if (c.kind === 'roll' && i === 2) continue;
      const ends = short.get(run) ?? [null, null];
      ends[atEnd ? 1 : 0] = { back: c.reach[i] * size, on: made.stops?.[i] };
      short.set(run, ends);
    }
  }
  return { tools, short, own };
}

/**
 * The bodies that finish an object's edges, and what became of each set. An edge in two sets goes by the later one. A
 * set is held to the size that fits all of it; with `each`, an edge has the size asked for where it fits and stays
 * sharp where it does not: a mesh from elsewhere may have thousands of edges, the narrowest of which would hold all the others to nothing.
 */
export function edgeTools(s: EdgeSurface, sets: EdgeSet[], size: Vec3, fine: boolean, each = false): { tools: EdgeTool[]; outcomes: EdgeOutcome[] } {
  const have = knownOf(s, size);
  const { lines } = have;
  const found = sets.map((set) => linesAt(lines, set.spots, size));
  const last = new Map<number, number>();
  found.forEach((runs, i) => runs.forEach((r) => r >= 0 && last.set(r, i)));
  const tools: EdgeTool[] = [];
  const finished = new Set(last.keys());
  const outcomes = sets.map((set, i): EdgeOutcome => {
    const alike = new Set([...last].filter(([, of]) => of === i).map(([r]) => r));
    const runs = [...alike].sort((a, b) => a - b);
    const key = runs.join();
    const all = kept(have.work, key, () => runs.map((r) => ({ run: s.runs[r], faces: facesAlong(s, s.runs[r], alike) })));
    const most = kept(have.largest, `${each}:${set.style}:${key}`, () => (each ? [roomiest(s, all, set.style)] : all.map((w) => largestOf(s, w.run, w.faces, set.style, s.diagonal))));
    // With `each`, what the roomiest edge has room for is the most there is to ask for.
    const asked = each ? Math.min(set.size, Math.max(LEAST, ...most)) : LEAST;
    const plain = all.map((w) => (each ? rings(s, w.run, w.faces, set.style, asked, false) : null));
    const roomy = each ? plain.map((r) => r !== null) : most.map((l) => l >= asked);
    if (!each && !roomy.includes(true)) roomy.fill(true);
    const work = all.filter((_, k) => roomy[k]);
    const sharp = runs.filter((_, k) => !roomy[k]);
    let largest = !roomy.includes(true) ? 0 : each ? most[0] : Math.min(...most.filter((_, k) => roomy[k]));
    const smooth = set.style === 'round' && set.smooth === true;
    const corners = smooth ? kept(have.corners, `${each ? asked : ''}|${key}|${[...finished].sort((a, b) => a - b).join()}`, () => cornersWithin(s, new Set(runs.filter((_, k) => roomy[k])), new Set([...finished].filter((r) => !sharp.includes(r))), asked, !each)) : null;
    if (corners && !each) largest = Math.min(largest, corners.largest);
    // Between faces that curve, one size may fit and a smaller one not: what is told is then the most that fits below the one asked for.
    if (!each && set.size < largest && work.some((w) => !rings(s, w.run, w.faces, set.style, set.size, false))) largest = Math.min(...work.map((w) => largestOf(s, w.run, w.faces, set.style, set.size)));
    const at = Math.min(set.size, largest);
    let creased = corners?.creased ?? 0;
    let own = 0;
    if (at > 0) {
      const made = corners && cornerTools(s, corners.corners, at, fine, i);
      if (made) {
        creased += corners.corners.length - made.tools.length;
        own = made.own;
      }
      all.forEach(({ run, faces }, k) => {
        if (!roomy[k]) return;
        const short = made?.short.get(runs[k]);
        // What it was tried with is what it is made with, unless it stops short or is to be finer.
        const sections = plain[k] && !short && !fine ? plain[k] : rings(s, run, faces, set.style, at, fine, short);
        if (sections) tools.push({ mesh: sweep(run, sections), add: !run.convex, corner: false, beside: run.segments[0].left, set: i, line: runs[k] });
      });
      if (made) tools.push(...made.tools);
    }
    return { missing: found[i].filter((r) => r < 0).length, largest, sharp, unsound: { edges: 0, corners: 0 }, creased, own, ...(each ? { each: true as const } : {}) };
  });
  return { tools, outcomes };
}

/** The most any of these runs has room for: only one with room for more than the best so far is measured. */
function roomiest(s: EdgeSurface, all: { run: EdgeRun; faces: Faces }[], style: EdgeSet['style']): number {
  let best = 0;
  for (const { run, faces } of all) if (rings(s, run, faces, style, best + 0.01, false)) best = Math.max(best, largestOf(s, run, faces, style, s.diagonal));
  return best;
}

/** The largest size up to `below` a run can be finished at, in hundredths of a millimeter rounded down. */
function largestOf(s: EdgeSurface, run: EdgeRun, faces: Faces, style: EdgeSet['style'], below: number): number {
  const fits = (size: number): boolean => rings(s, run, faces, style, size, false) !== null;
  // Every face is asked first by its length alone, and a few of the curved ones by the ball: following it everywhere, at every size tried, is slow.
  const every = Math.ceil(faces.length / 12);
  const few = faces.filter((f, i) => i % every === 0 || (f.left.flat && f.right.flat));
  const might = (size: number): boolean => few.every((f) => contacts(f.left, f.right, run.convex, style, size) !== null);
  let lo = 0;
  let hi = below;
  for (let k = 0; k < 40 && hi - lo > 1e-3; k++) {
    const mid = (lo + hi) / 2;
    if (might(mid)) lo = mid;
    else hi = mid;
  }
  if (fits(lo)) return Math.floor(lo * 100 + 1e-6) / 100;
  hi = lo;
  lo = 0;
  for (let k = 0; k < 40 && hi - lo > 1e-3; k++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo * 100 + 1e-6) / 100;
}
