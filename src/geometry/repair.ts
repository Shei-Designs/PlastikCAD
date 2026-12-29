// Closing an open mesh, so that it can be weighed, cut and joined as a solid. The kernel takes a mesh as closed when
// every edge is run along as often one way as the other. Where a file's mesh fails that, corners that nearly meet are
// joined, faces given twice are dropped, faces wound against their neighbors are turned, and what is still open is
// a set of rims, each capped. A rim that is small, flat or a narrow slit has one sensible cap; a wide one that is not is the
// user's to judge, so it is left and told of.
import earcut from 'earcut';
import type { Vec3 } from '../model/types';
import type { MeshWithUV } from './mesh';

/** The rim of a hole: its corners in order, in the mesh's own coordinates. */
export type Rim = Vec3[];

/** A hole as it is shown: its rim as a closed line, and the corners of the triangles that would fill it, three by three. */
export interface Hole {
  points: Float32Array;
  cap: Float32Array;
}

export interface Repair {
  mesh: MeshWithUV;
  /** What was done, by count. */
  joined: number;
  dropped: number;
  turned: number;
  filled: number;
  /** Rims left open. */
  open: Rim[];
}

/** Corners on open edges this close, as a part of the mesh's size, are one corner a file has written twice. */
const JOIN = 2e-5;
/** A rim no longer round than this part of the mesh's size is capped whatever its shape. */
const SMALL = 0.12;
/** A longer one is capped if its corners lie within this part of its own length of one plane. */
const FLAT = 0.01;
/** So is a slit, however long: the surface across it is this narrow on average, as a part of the mesh's size. */
const NARROW = 0.01;
/** Rims of up to this many corners are capped by the smallest surface across them, whose cost goes up with the cube. */
const MANY = 120;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

/** One number for a run from corner `a` to corner `b`. */
const run = (a: number, b: number): number => a * 0x4000000 + b;

/** Which rims are capped besides the small, the flat and the narrow ones: none, all, or those of these numbers among the ones a repair leaves open. */
export type Fill = 'safe' | 'all' | number[];

/** Closes what can be closed. The same mesh is always gone about in the same order, so a rim keeps its number. */
export function repairMesh(mesh: MeshWithUV, fill: Fill = 'safe'): Repair {
  const at = (i: number): Vec3 => [mesh.positions[3 * i], mesh.positions[3 * i + 1], mesh.positions[3 * i + 2]];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], mesh.positions[i]);
    hi[i % 3] = Math.max(hi[i % 3], mesh.positions[i]);
  }
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);

  // The corners at one place are one corner; then those on open edges that nearly meet.
  const root = samePlaces(mesh.positions);
  let faces = facesOf(mesh.triangles, root);
  const first = faces.length;
  faces = withoutDoubles(faces);
  let dropped = first - faces.length;
  const joined = joinNear(openEnds(faces), at, root, size * JOIN);
  if (joined) {
    faces = withoutDoubles(facesOf(mesh.triangles, root));
    dropped = first - faces.length;
  }
  const turned = windAlike(faces);

  // What is left: rims. A cap runs along a rim the other way from the faces round it.
  const added: number[] = [];
  /** The corner each added triangle has its texture from. */
  const wears: number[] = [];
  let wide = 0;
  const open: Rim[] = [];
  let filled = 0;
  for (const rim of rimsOf(faces)) {
    const corners = rim.map(at);
    const cap = capOf(corners);
    if (!cappable(corners, cap, size)) {
      const number = wide++;
      if (fill === 'safe' || (fill !== 'all' && !fill.includes(number))) {
        open.push(corners);
        continue;
      }
    }
    for (const [a, b, c] of cap) {
      added.push(rim[a], rim[b], rim[c]);
      wears.push(rim[0]);
    }
    filled++;
  }

  // Only the corners still in use, numbered as they come up.
  const used = new Map<number, number>();
  const number = (corner: number): number => {
    const had = used.get(corner);
    if (had !== undefined) return had;
    used.set(corner, used.size);
    return used.size - 1;
  };
  const triangles = new Uint32Array(faces.length * 3 + added.length);
  faces.forEach((f, i) => triangles.set(f.at.map(number), i * 3));
  triangles.set(added.map(number), faces.length * 3);
  const positions = new Float32Array(used.size * 3);
  for (const [corner, i] of used) positions.set(mesh.positions.subarray(corner * 3, corner * 3 + 3), i * 3);
  const out: MeshWithUV = { positions, triangles };
  if (mesh.uv) {
    // Texture coordinates are given per corner of each face. A cap has none of its own: it is all the color its rim begins with.
    const uv = new Float32Array(triangles.length * 2);
    const worn = new Map<number, Float32Array>();
    faces.forEach((f, i) => {
      for (let c = 0; c < 3; c++) {
        const from = (f.from * 3 + f.order[c]) * 2;
        const pair = mesh.uv!.subarray(from, from + 2);
        uv.set(pair, (i * 3 + c) * 2);
        if (wears.length && !worn.has(f.at[c])) worn.set(f.at[c], pair);
      }
    });
    wears.forEach((corner, i) => {
      for (let c = 0; c < 3; c++) uv.set(worn.get(corner)!, ((faces.length + i) * 3 + c) * 2);
    });
    out.uv = uv;
  }
  return { mesh: out, joined, dropped, turned, filled, open };
}

interface Face {
  at: [number, number, number];
  /** The triangle of the mesh it is, and which of its corners each of `at` is. */
  from: number;
  order: [number, number, number];
}

function samePlaces(p: Float32Array): Int32Array {
  const seen = new Map<string, number>();
  const root = new Int32Array(p.length / 3);
  for (let i = 0; i < root.length; i++) {
    const key = `${p[3 * i] + 0},${p[3 * i + 1] + 0},${p[3 * i + 2] + 0}`;
    const had = seen.get(key);
    if (had === undefined) seen.set(key, i);
    root[i] = had ?? i;
  }
  return root;
}

const top = (root: Int32Array, i: number): number => {
  while (root[i] !== i) i = root[i] = root[root[i]];
  return i;
};

/** The triangles by their joined corners; one with two corners in one is no face. */
function facesOf(t: Uint32Array, root: Int32Array): Face[] {
  const out: Face[] = [];
  for (let i = 0; i < t.length; i += 3) {
    const a = top(root, t[i]);
    const b = top(root, t[i + 1]);
    const c = top(root, t[i + 2]);
    if (a !== b && b !== c && a !== c) out.push({ at: [a, b, c], from: i / 3, order: [0, 1, 2] });
  }
  return out;
}

/** One of each face: of those with the same three corners, one if more are wound one way than the other, none if they even out. */
function withoutDoubles(faces: Face[]): Face[] {
  const groups = new Map<string, Face[]>();
  for (const f of faces) {
    const key = [...f.at].sort((a, b) => a - b).join();
    const same = groups.get(key);
    if (same) same.push(f);
    else groups.set(key, [f]);
  }
  if (groups.size === faces.length) return faces;
  const keep = new Set<Face>();
  for (const same of groups.values()) {
    const way = (f: Face) => {
      const i = f.at.indexOf(Math.min(...f.at));
      return f.at[(i + 1) % 3] < f.at[(i + 2) % 3];
    };
    const one = same.filter(way);
    const other = same.filter((f) => !way(f));
    if (one.length !== other.length) keep.add(one.length > other.length ? one[0] : other[0]);
  }
  return faces.filter((f) => keep.has(f));
}

/** How often each edge is run along from its lower corner to its higher one, less how often the other way: only those that do not even out. */
function unevenEdges(faces: Face[]): Map<number, number> {
  const sum = new Map<number, number>();
  for (const { at } of faces) {
    for (let i = 0; i < 3; i++) {
      const a = at[i];
      const b = at[(i + 1) % 3];
      const key = a < b ? run(a, b) : run(b, a);
      const next = (sum.get(key) ?? 0) + (a < b ? 1 : -1);
      if (next) sum.set(key, next);
      else sum.delete(key);
    }
  }
  return sum;
}

function openEnds(faces: Face[]): number[] {
  const out = new Set<number>();
  for (const key of unevenEdges(faces).keys()) out.add(Math.floor(key / 0x4000000)).add(key % 0x4000000);
  return [...out];
}

/** Joins the corners among `ends` within `reach` of each other, nearest first; says how many went. */
function joinNear(ends: number[], at: (i: number) => Vec3, root: Int32Array, reach: number): number {
  const cells = new Map<string, number[]>();
  const cell = (p: Vec3) => p.map((x) => Math.floor(x / reach));
  let joined = 0;
  for (const e of ends) {
    const p = at(e);
    const [x, y, z] = cell(p);
    let best = -1;
    let near = reach;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++)
          for (const o of cells.get(`${x + i},${y + j},${z + k}`) ?? []) {
            const d = length(sub(at(o), p));
            if (d <= near) [best, near] = [o, d];
          }
    if (best >= 0) {
      root[top(root, e)] = top(root, best);
      joined++;
    } else {
      const key = `${x},${y},${z}`;
      const here = cells.get(key);
      if (here) here.push(e);
      else cells.set(key, [e]);
    }
  }
  return joined;
}

/** Turns the faces that are wound against their neighbors over, piece by piece: the fewer of each piece. Says how many. */
function windAlike(faces: Face[]): number {
  const uneven = unevenEdges(faces);
  if (![...uneven.values()].some((n) => Math.abs(n) === 2)) return 0;
  // The two faces of every edge that has just two.
  const pairs = new Map<number, number[]>();
  faces.forEach(({ at }, f) => {
    for (let i = 0; i < 3; i++) {
      const a = at[i];
      const b = at[(i + 1) % 3];
      const key = a < b ? run(a, b) : run(b, a);
      const has = pairs.get(key);
      if (has) has.push(f);
      else pairs.set(key, [f]);
    }
  });
  const side = new Int8Array(faces.length);
  let turned = 0;
  for (let start = 0; start < faces.length; start++) {
    if (side[start]) continue;
    const piece = [start];
    side[start] = 1;
    for (let n = 0; n < piece.length; n++) {
      const { at } = faces[piece[n]];
      for (let i = 0; i < 3; i++) {
        const a = at[i];
        const b = at[(i + 1) % 3];
        const two = pairs.get(a < b ? run(a, b) : run(b, a))!;
        if (two.length !== 2) continue;
        const other = two[0] === piece[n] ? two[1] : two[0];
        if (side[other]) continue;
        const o = faces[other].at;
        const same = [0, 1, 2].some((j) => o[j] === a && o[(j + 1) % 3] === b);
        side[other] = same ? -side[piece[n]] : side[piece[n]];
        piece.push(other);
      }
    }
    const against = piece.filter((f) => side[f] < 0);
    for (const f of against.length * 2 > piece.length ? piece.filter((x) => side[x] > 0) : against) {
      const { at, order } = faces[f];
      faces[f] = { ...faces[f], at: [at[0], at[2], at[1]], order: [order[0], order[2], order[1]] };
      turned++;
    }
  }
  return turned;
}

/** The rims of what is open, each wound as its cap is. Every face runs round a ring, so what is left over is rings too. */
function rimsOf(faces: Face[]): number[][] {
  const next = new Map<number, number[]>();
  for (const [key, n] of unevenEdges(faces)) {
    const a = Math.floor(key / 0x4000000);
    const b = key % 0x4000000;
    const [from, to] = n > 0 ? [b, a] : [a, b];
    const ways = next.get(from) ?? [];
    for (let i = 0; i < Math.abs(n); i++) ways.push(to);
    next.set(from, ways);
  }
  const rims: number[][] = [];
  for (const start of next.keys()) {
    while (next.get(start)!.length) {
      // Wherever the walk comes back to a corner it has passed, the ring from there is a rim of its own.
      const path = [start];
      const place = new Map([[start, 0]]);
      for (;;) {
        const to = next.get(path[path.length - 1])!.pop()!;
        const seen = place.get(to);
        if (seen === undefined) {
          place.set(to, path.length);
          path.push(to);
          continue;
        }
        const rim = path.splice(seen);
        for (const c of rim) place.delete(c);
        if (rim.length > 2) rims.push(rim);
        if (path.length === 0) break;
        place.set(to, path.length);
        path.push(to);
      }
    }
  }
  return rims;
}

const around = (rim: Rim): number => rim.reduce((sum, p, i) => sum + length(sub(rim[(i + 1) % rim.length], p)), 0);

/** Twice the area a rim goes round, as a vector across it (Newell). */
function across(rim: Rim): Vec3 {
  const n: Vec3 = [0, 0, 0];
  for (let i = 0; i < rim.length; i++) {
    const c = cross(sub(rim[i], rim[0]), sub(rim[(i + 1) % rim.length], rim[0]));
    for (let k = 0; k < 3; k++) n[k] += c[k];
  }
  return n;
}

function cappable(rim: Rim, cap: [number, number, number][], size: number): boolean {
  const round = around(rim);
  if (round <= size * SMALL) return true;
  const area = cap.reduce((sum, [a, b, c]) => sum + length(cross(sub(rim[b], rim[a]), sub(rim[c], rim[a]))) / 2, 0);
  if ((2 * area) / round <= size * NARROW) return true;
  const n = across(rim);
  const l = length(n);
  if (!(l > 0)) return false;
  const off = rim.map((p) => (p[0] * n[0] + p[1] * n[1] + p[2] * n[2]) / l);
  return Math.max(...off) - Math.min(...off) <= round * FLAT;
}

/** Triangles across a rim, by the numbers of its corners. */
export function capOf(rim: Rim): [number, number, number][] {
  const n = rim.length;
  if (n === 3) return [[0, 1, 2]];
  if (n > MANY) return flatCap(rim);
  // The triangulation of the least area: best[i][j] for the corners from i to j, by where its middle corner is.
  const best = new Float64Array(n * n);
  const middle = new Int32Array(n * n);
  for (let gap = 2; gap < n; gap++) {
    for (let i = 0; i + gap < n; i++) {
      const j = i + gap;
      let least = Infinity;
      for (let m = i + 1; m < j; m++) {
        const area = best[i * n + m] + best[m * n + j] + length(cross(sub(rim[m], rim[i]), sub(rim[j], rim[i])));
        if (area < least) {
          least = area;
          middle[i * n + j] = m;
        }
      }
      best[i * n + j] = least;
    }
  }
  const out: [number, number, number][] = [];
  const left: [number, number][] = [[0, n - 1]];
  while (left.length) {
    const [i, j] = left.pop()!;
    if (j - i < 2) continue;
    const m = middle[i * n + j];
    out.push([i, m, j]);
    left.push([i, m], [m, j]);
  }
  return out;
}

/** A long rim laid flat and cut into triangles; as a fan where it folds over itself so that they do not add up. */
function flatCap(rim: Rim): [number, number, number][] {
  const n = across(rim);
  const drop = [0, 1, 2].reduce((a, b) => (Math.abs(n[b]) > Math.abs(n[a]) ? b : a));
  const [u, v] = n[drop] >= 0 ? [(drop + 1) % 3, (drop + 2) % 3] : [(drop + 2) % 3, (drop + 1) % 3];
  const cut = earcut(rim.flatMap((p) => [p[u], p[v]]));
  if (cut.length === (rim.length - 2) * 3) {
    const out: [number, number, number][] = [];
    for (let i = 0; i < cut.length; i += 3) {
      const [a, b, c] = [cut[i], cut[i + 1], cut[i + 2]];
      const area = (rim[b][u] - rim[a][u]) * (rim[c][v] - rim[a][v]) - (rim[b][v] - rim[a][v]) * (rim[c][u] - rim[a][u]);
      out.push(area >= 0 ? [a, b, c] : [a, c, b]);
    }
    return out;
  }
  return Array.from({ length: rim.length - 2 }, (_, i) => [0, i + 1, i + 2]);
}
