// Solid modeling backend: turns scene nodes into meshes with the Manifold
// kernel, which guarantees watertight (printable) output from boolean
// operations. Runs inside the geometry worker (and directly under vitest).
import { curveStep, textWarp } from '../text/curve';
import type { TextCurve } from '../text/curve';
import { tr } from '../i18n';
import Module from 'manifold-3d';
import type { CrossSection, Manifold, ManifoldToplevel, Mat4, Mesh } from 'manifold-3d';
import { geomKey, isTextAsset, textAssetKey, textThickness } from '../model/geomKey';
import { paintOf } from '../model/ops';
import { apply, beforeStep, builtSize, determinant, emptyBounds, expandBounds, IDENTITY, invert, isEmptyBounds, lastStep, multiply, nodeMatrix, stepOf, unionBounds, withoutEdges } from '../model/math';
import type { Bounds, Mat } from '../model/math';
import type { Asset, EdgeSet, GroupNode, ImportNode, MeshAsset, OutlineAsset, PartNode, PictureNode, Polygon, SceneNode, TextNode, Vec2, Vec3 } from '../model/types';
import type { BuildResult, ColoredExport, ColoredObject, ColoredPart, ExportResult, LinkGeometry, LinkProperties, PieceMesh, TrackLooks } from '../worker/protocol';
import { meshProperties } from '../robot/inertia';
import type { CollisionKind } from '../robot/types';
import { buildBvh } from './bvh';
import { edgeTools, linesAt, linesOf, readEdges, withRoom } from './edges';
import { capOf, repairMesh } from './repair';
import type { Fill, Hole } from './repair';
import type { EdgeLine, EdgeOutcome, EdgeSurface, FinishedEdges } from './edges';
import { splitConvex } from './convex';
import type { Corner } from './convex';
import { CREASE_ANGLE, creaseEdges, creasedNormals, NO_SOURCE, samePlace } from './mesh';
import type { Faces, MeshData, MeshWithUV } from './mesh';
import { buildSolid } from '../parts/evaluate';
import { getGenerator } from '../parts/generators';
import { sanitizeParams } from '../parts/generators/types';
import { trackPieces } from '../parts/generators/track';
import { QUALITY } from '../parts/types';
import type { Solid as PartSolid } from '../parts/types';
import { buildShape } from './shapes';
import type { Keep } from './shapes';

let kernel: ManifoldToplevel | null = null;
let loading: Promise<ManifoldToplevel> | null = null;

/** Load the WASM kernel. `wasmUrl` is only needed in the browser, where the bundler relocates the file. */
export function initKernel(wasmUrl?: string): Promise<ManifoldToplevel> {
  loading ??= Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined)
    .then((m) => {
      m.setup();
      patchBinding(m);
      kernel = m;
      return m;
    })
    .catch((e: unknown) => {
      // So that the next call tries again instead of handing out the same failure.
      loading = null;
      throw e;
    });
  return loading;
}

/**
 * Lets go of a kernel that has stopped working (out of memory, say, after
 * which every call into it fails), so that the next `initKernel` loads a
 * fresh one. What was built goes with it; the imported data stays.
 */
export function resetKernel(): void {
  kernel = null;
  loading = null;
  // Dropped, not freed: these solids belong to the kernel that is gone.
  cache.clear();
  touched.clear();
}

type Vec2Arg = number | [number, number];
type Point = [number, number] | { x: number; y: number };
type Vec<T> = { push_back(item: T): void; size(): number; get(i: number): T; delete(): void };
type ContourVec = Vec<{ x: number; y: number }>;
type PolygonsVec = Vec<ContourVec>;
type RawCrossSection = { _ToPolygons(): PolygonsVec };
type RawModule = {
  Vector_vec2: new () => ContourVec;
  Vector2_vec2: new () => PolygonsVec;
  _Extrude(polygons: PolygonsVec, height: number, divisions: number, twist: number, scaleTop: { x: number; y: number }): Manifold;
  _Revolve(polygons: PolygonsVec, segments: number, degrees: number): Manifold;
};

/** The kernel's numbers for the fill rules, as the binding has them. */
const FILL_RULES: Record<string, number> = { EvenOdd: 0, NonZero: 1, Positive: 2, Negative: 3 };

/**
 * Mends the JS binding, which copies polygons into kernel vectors that it
 * never frees, some bytes a point on every call: the section's own in
 * `extrude` and `revolve`, each contour's on the way into the `CrossSection`
 * constructor and on the way out of `toPolygons`. A part makes a section and
 * extrudes or revolves it on every rebuild, so that added up without end.
 */
export function patchBinding(m: ManifoldToplevel): void {
  const raw = m as unknown as RawModule;
  // `m.CrossSection` is a wrapper function whose prototype merely inherits from the class's own,
  // where the methods live (and where the instances look them up).
  const proto = Object.getPrototypeOf(m.CrossSection.prototype) as RawCrossSection & Record<string, unknown> & { constructor: new (polygons: PolygonsVec, fillRule: number) => CrossSection };
  const vec2 = (v: Vec2Arg) => (typeof v === 'number' ? { x: v, y: v } : { x: v[0], y: v[1] });
  proto.extrude = function (this: RawCrossSection, height: number, divisions = 0, twist = 0, scaleTop: Vec2Arg = [1, 1], center = false) {
    const polygons = this._ToPolygons();
    try {
      const solid = raw._Extrude(polygons, height, divisions, twist, vec2(scaleTop));
      if (!center) return solid;
      const centered = solid.translate([0, 0, -height / 2]);
      solid.delete();
      return centered;
    } finally {
      polygons.delete();
    }
  };
  proto.revolve = function (this: RawCrossSection, segments = 0, degrees = 360) {
    const polygons = this._ToPolygons();
    try {
      return raw._Revolve(polygons, segments, degrees);
    } finally {
      polygons.delete();
    }
  };
  proto.toPolygons = function (this: RawCrossSection) {
    const polygons = this._ToPolygons();
    try {
      const out: [number, number][][] = [];
      for (let i = 0; i < polygons.size(); i++) {
        // A copy of the contour, which is ours to free.
        const contour = polygons.get(i);
        try {
          const points: [number, number][] = [];
          for (let j = 0; j < contour.size(); j++) {
            const p = contour.get(j);
            points.push([p.x, p.y]);
          }
          out.push(points);
        } finally {
          contour.delete();
        }
      }
      return out;
    } finally {
      polygons.delete();
    }
  };

  // The wrapper function itself is what leaks on the way in, so it is replaced by one that does not,
  // carrying everything the old one had on it (`union`, `square`, the prototype and so on).
  const Shipped = m.CrossSection as unknown as object;
  const Raw = proto.constructor;
  const Mended = function (polygons: Point[] | Point[][], fillRule = 'Positive') {
    // The binding's rule: a list that starts with fewer than three entries is a single contour.
    const contours = ((polygons[0] as unknown[]).length < 3 ? [polygons] : polygons) as Point[][];
    const vec = new raw.Vector2_vec2();
    try {
      for (const contour of contours) {
        const points = new raw.Vector_vec2();
        try {
          for (const p of contour) points.push_back(Array.isArray(p) ? { x: p[0], y: p[1] } : p);
          // The kernel takes a copy; ours is freed below.
          vec.push_back(points);
        } finally {
          points.delete();
        }
      }
      return new Raw(vec, FILL_RULES[fillRule] ?? FILL_RULES.Positive);
    } finally {
      vec.delete();
    }
  };
  for (const key of Reflect.ownKeys(Shipped)) {
    if (key === 'length' || key === 'name' || key === 'arguments' || key === 'caller') continue;
    if (key === 'prototype') Mended.prototype = m.CrossSection.prototype;
    else Object.defineProperty(Mended, key, Object.getOwnPropertyDescriptor(Shipped, key)!);
  }
  (m as unknown as { CrossSection: unknown }).CrossSection = Mended;
}

/**
 * The class behind `k.Manifold`. The wrapper around it throws when a mesh is
 * not manifold, without freeing the solid it made; this one makes it anyway,
 * and `status()` says what is wrong with it.
 */
export function rawManifold(k: ManifoldToplevel): new (mesh: Mesh) => Manifold {
  return (Object.getPrototypeOf(k.Manifold.prototype) as { constructor: new (mesh: Mesh) => Manifold }).constructor;
}


// ---------------------------------------------------------------------------
// Imported data

const assets = new Map<string, Asset>();

/** Adds imported data to the table that import nodes refer to. */
export function setAssets(incoming: Record<string, Asset>): void {
  let replaced = false;
  for (const [id, asset] of Object.entries(incoming)) {
    const old = assets.get(id);
    if (old && !sameAsset(old, asset)) replaced = true;
    assets.set(id, asset);
  }
  // Keys of import nodes (and of the groups around them) only name the asset, so
  // anything built from the old data would be stale.
  if (replaced) clearCache();
}

/**
 * Drops the imported data of designs that are no longer open, and anything
 * built from it. The outlines of lettering go without that: the key of what
 * was built from them names the words, so it stays good.
 */
export function forgetAssets(keep: Iterable<string>): void {
  const wanted = new Set(keep);
  let dropped = false;
  for (const id of [...assets.keys()]) {
    if (wanted.has(id)) continue;
    assets.delete(id);
    if (!isTextAsset(id)) dropped = true;
  }
  if (dropped) clearCache();
}

/** Number of assets held, lettering included. */
export const assetCount = (): number => assets.size;

function sameAsset(a: Asset, b: Asset): boolean {
  if (a === b) return true;
  if (a.kind === 'mesh') return b.kind === 'mesh' && a.positions === b.positions && a.triangles === b.triangles && a.uv === b.uv;
  if (a.kind === 'image') return b.kind === 'image' && a.data === b.data;
  return b.kind === 'outline' && JSON.stringify(a.shapes) === JSON.stringify(b.shapes);
}

// Decoded in pieces: one binary string for a whole large mesh would double its memory use.
// A multiple of four characters, so every piece decodes on its own.
const BASE64_CHUNK = 4 * 16384;

/** Base64 to bytes, using `atob`, which browsers, workers and node all have (unlike `Buffer`). */
export function decodeBase64(text: string): Uint8Array {
  const s = /[^A-Za-z0-9+/]/.test(text) ? text.replace(/[\s=]+/g, '') : text;
  const bytes = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += BASE64_CHUNK) {
    const bin = atob(s.slice(i, i + BASE64_CHUNK));
    for (let j = 0; j < bin.length; j++) bytes[o++] = bin.charCodeAt(j);
  }
  return bytes;
}

// Design files store typed arrays little-endian, which is also the byte order
// of every platform this app runs on, so the bytes are reinterpreted in place.
// The buffer is freshly made, hence always aligned.
function decodeMesh(asset: MeshAsset): MeshWithUV {
  const p = decodeBase64(asset.positions);
  const t = decodeBase64(asset.triangles);
  const mesh: MeshWithUV = {
    positions: new Float32Array(p.buffer, 0, Math.floor(p.length / 12) * 3),
    triangles: new Uint32Array(t.buffer, 0, Math.floor(t.length / 12) * 3),
  };
  if (asset.uv) {
    const u = decodeBase64(asset.uv);
    const uv = new Float32Array(u.buffer, 0, Math.floor(u.length / 8) * 2);
    // Only coordinates that cover every corner are of use.
    if (uv.length === mesh.triangles.length * 2 && uv.every(Number.isFinite)) mesh.uv = uv;
  }
  return mesh;
}

// ---------------------------------------------------------------------------
// Built geometry, cached by geometry key

type Deletable = { delete(): void };

/**
 * A part of a group, by the kernel's id for its faces and the path to it (see
 * `Faces`): places, not node ids, since a copy of the group shares this build
 * and its parts have ids of their own.
 */
interface Source {
  id: number;
  path: number[];
}

/** The geometry of a node as built: at its built size, centered on the origin. */
type Built =
  /**
   * `sources` for a group: the parts its faces came from, so each can be shown in its own color.
   * `outcomes` for an object with finished edges: what became of each set of them.
   * `box` for a part: its bounds as its generator made it, before it was centered.
   */
  | { solid: Manifold; triangles: number; sources?: Source[]; box?: Bounds; outcomes?: EdgeOutcome[] }
  /**
   * An imported mesh that is not watertight, or a group that holds one: its parts side by side, with `faces`
   * telling them apart. It can be shown and exported as it is, but not cut or intersected.
   */
  | { solid: null; open: MeshWithUV; faces?: Faces; triangles: number };

// Least recently used first (a Map iterates in insertion order; using an entry re-inserts it).
const cache = new Map<string, Built>();
const MAX_ENTRIES = 400;
/**
 * Every edit to a group makes a new key, so a few groups around a large import
 * would otherwise hold hundreds of copies of it (some hundred bytes a triangle).
 */
const MAX_TRIANGLES = 2_000_000;
/**
 * Keys used by the current (or latest) operation. They are never evicted: their
 * solids may be in use, and a design too big for the cache would otherwise be
 * rebuilt from scratch on every request.
 */
const touched = new Set<string>();

function evict(): void {
  let triangles = 0;
  for (const built of cache.values()) triangles += built.triangles;
  for (const [key, built] of cache) {
    if (cache.size <= MAX_ENTRIES && triangles <= MAX_TRIANGLES) break;
    if (touched.has(key)) continue;
    cache.delete(key);
    triangles -= built.triangles;
    built.solid?.delete();
  }
}

/** Frees all cached geometry. The imported data is kept. */
export function clearCache(): void {
  for (const built of cache.values()) built.solid?.delete();
  cache.clear();
  touched.clear();
  splits.clear();
}

/** Number of nodes whose geometry is being kept for reuse. */
export const cacheSize = (): number => cache.size;

/**
 * The convex pieces of nodes that were split (see `hullsOf`), by geometry key and the number asked for: the corners
 * of each piece in the node's built frame, so that they hold wherever it is moved, turned or resized to. Finding
 * the cuts takes seconds for a large mesh, and a test drive asks at every start. Least recently used first.
 */
const splits = new Map<string, Corner[][]>();
const MAX_SPLITS = 100;

/** Number of nodes whose convex pieces are being kept for reuse. */
export const splitsKept = (): number => splits.size;

/**
 * Runs `fn` and then deletes every kernel object it handed to `keep`, except
 * the one it returned (if it returned one). WASM memory is not garbage
 * collected, so every temporary has to go through here.
 */
function scoped<T>(fn: (keep: Keep) => T): T {
  const garbage: Deletable[] = [];
  let result: T | undefined;
  try {
    result = fn((o) => {
      garbage.push(o);
      return o;
    });
    return result;
  } finally {
    for (const o of garbage) if (o !== result) o.delete();
  }
}

/** One request from the outside. The cache is only trimmed once it is over, so no solid is deleted while in use. */
function operation<T>(fn: (k: ManifoldToplevel) => T): T {
  if (!kernel) throw new Error('Geometry kernel is not initialized');
  touched.clear();
  try {
    return fn(kernel);
  } finally {
    evict();
  }
}

/** Manifold's JS binding takes a full 4x4 matrix (column-major); it silently misreads a 3x4 one. */
const mat4 = (m: Mat): Mat4 => [m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, m[9], m[10], m[11], 1];

/** Forces evaluation (the kernel is lazy) and makes sure the result is usable. */
function checked(m: Manifold): Manifold {
  const status = m.status();
  if (status !== 'NoError') throw new Error(tr('Geometry kernel error: {status}', { status }));
  return m;
}

/**
 * The node's built geometry, from the cache or made now. `fine` is for an
 * export at fine detail: curved shapes and parts are then built with more
 * facets than are shown, under keys of their own. It is handed down to
 * everything a build is made of.
 */
function builtOf(k: ManifoldToplevel, node: SceneNode, fine: boolean, key = (fine ? 'fine:' : '') + geomKey(node)): Built {
  let entry = cache.get(key);
  if (entry) cache.delete(key);
  else entry = construct(k, node, fine);
  cache.set(key, entry);
  touched.add(key);
  return entry;
}

function construct(k: ManifoldToplevel, node: SceneNode, fine: boolean): Built {
  if (node.edges?.length) return finished(k, node, node.edges, fine);
  switch (node.type) {
    case 'shape':
      return solidEntry(scoped((keep) => checked(buildShape(k, node, keep, fine))));
    case 'group': {
      if (holdsOpen(k, node, fine)) return heldTogether(k, node, fine);
      const sources: Source[] = [];
      const solid = scoped((keep) => groupSolid(k, node, keep, fine, sources));
      return { solid, triangles: solid.numTri(), sources };
    }
    case 'import': {
      const asset = assets.get(node.asset);
      if (!asset || asset.kind === 'image') throw new Error(tr('The imported data of "{name}" is missing from this design.', { name: node.name }));
      return asset.kind === 'mesh' ? meshEntry(k, node, asset) : solidEntry(outlineSolid(k, node, asset));
    }
    case 'part':
      return scoped((keep) => {
        const made = partAsBuilt(k, node, keep, fine);
        const box = toBounds(made.boundingBox());
        // Moved from standing on the plate to being centered on its box, like every other node.
        const solid = made.translate([-(box.min[0] + box.max[0]) / 2, -(box.min[1] + box.max[1]) / 2, -(box.min[2] + box.max[2]) / 2]);
        return { ...solidEntry(solid), box };
      });
    case 'text': {
      // The outlines of lettering are sent along like imported drawings (see `textAssetKey`).
      const asset = assets.get(textAssetKey(node));
      if (asset?.kind !== 'outline') throw new Error(tr('"{name}" has no letters that can be drawn.', { name: node.name }));
      if (!node.curve) return solidEntry(outlineSolid(k, node, asset));
      return solidEntry(curvedText(k, node, asset, node.curve));
    }
    case 'picture':
      return solidEntry(scoped((keep) => pictureSheet(k, node, keep)));
  }
}

/** Whether there is an imported mesh in it: its edges are not of this app's making, and may be thousands. */
const fromElsewhere = (node: SceneNode): boolean => node.type === 'import' || (node.type === 'group' && node.children.some(fromElsewhere));

/**
 * An object with its edges finished: made sharp first, at the size it has (see `builtSize`), then the inside
 * edges filled and the outside ones cut. The new surface goes by the color of the part it is beside. Edges finished in
 * several steps (see `EdgeSet.step`) are done a step at a time, each on what the ones before it left.
 */
function finished(k: ManifoldToplevel, node: SceneNode, all: EdgeSet[], fine: boolean, own?: { sources: Source[]; used: Set<number> }): Built {
  const step = lastStep(node);
  const plain = beforeStep(node, step);
  const edges = all.filter((s) => stepOf(s) === step);
  const sources: Source[] = own?.sources ?? [];
  const built = own ? null : builtOf(k, plain, fine);
  if (built && !built.solid) throw new Error(tr('"{name}" is not a watertight mesh, so its edges cannot be finished.', { name: node.name }));
  if (built?.solid && built.sources) sources.push(...built.sources);
  let outcomes: EdgeOutcome[] = [];
  const solid = scoped((keep) => {
    const base = built?.solid ?? (plain.edges?.length ? keep(finished(k, plain, plain.edges, fine, own).solid!) : groupSolid(k, plain as GroupNode, keep, fine, sources, own?.used));
    const from = builtSize(plain);
    const sized = keep(base.scale([node.size[0] / from[0], node.size[1] / from[1], node.size[2] / from[2]]));
    // Read once for all the sizes its edges are tried at.
    const { mesh, surface } = surfaceOf(base, sized, node.size);
    const made = edgeTools(surface, edges, node.size, fine, fromElsewhere(node));
    outcomes = made.outcomes;
    const bodies = made.tools.flatMap((tool) => {
      const raw = keep(new (rawManifold(k))(new k.Mesh({ numProp: 3, vertProperties: tool.mesh.positions, triVerts: tool.mesh.triangles })));
      // On a jagged mesh one of thousands may come out unsound. Its edge is left as it is, and told of, for the sake of the rest.
      if (raw.status() !== 'NoError') {
        const outcome = outcomes[tool.set];
        if (tool.line === null) outcome.unsound.corners++;
        else {
          outcome.unsound.edges++;
          outcome.sharp.push(tool.line);
        }
        return [];
      }
      const body = keep(raw.asOriginal());
      const beside = sources.length ? sourceAt(mesh.runs, tool.beside, sources) : null;
      if (beside) sources.push({ id: body.originalID(), path: beside.path });
      own?.used.add(body.originalID());
      return [{ add: tool.add, corner: tool.corner, body }];
    });
    const those = (corner: boolean, add: boolean): Manifold[] => bodies.filter((b) => b.corner === corner && b.add === add).map((b) => b.body);
    let out = sized;
    const fill = (more: Manifold[]): void => void (more.length && (out = keep(k.Manifold.union([out, ...more]))));
    const cut = (more: Manifold[]): void => void (more.length && (out = keep(k.Manifold.difference([out, ...more]))));
    fill(those(false, true));
    cut(those(false, false));
    // The corners go by what the edges left.
    cut(those(true, false));
    fill(those(true, true));
    // The new surface runs into the old at its corners, missing them by a rounding error, which leaves triangles thin as a hair.
    if (bodies.length) out = welded(k, out, keep);
    if (isNothing(out)) throw new Error(tr('"{name}" has nothing left: its edges take all of it away.', { name: node.name }));
    return out;
  });
  return { solid, triangles: solid.numTri(), ...(node.type === 'group' ? { sources } : {}), ...(built?.solid && built.box ? { box: built.box } : {}), outcomes: inOrder(all, step, built?.outcomes ?? [], outcomes) };
}

/** What became of each of `sets`, in their order: of those of the last step, and of the others. */
function inOrder(sets: EdgeSet[], last: number, others: EdgeOutcome[], own: EdgeOutcome[]): EdgeOutcome[] {
  let [i, j] = [0, 0];
  return sets.map((s) => (stepOf(s) === last ? own[i++] : others[j++]));
}

/** The surface of a sharp object at the size it was last finished at; let go with the object. */
const surfaces = new WeakMap<Manifold, { size: string; mesh: ReturnType<typeof meshOf>; surface: EdgeSurface }>();

function surfaceOf(base: Manifold, sized: Manifold, size: Vec3): { mesh: ReturnType<typeof meshOf>; surface: EdgeSurface } {
  const key = size.join('x');
  let entry = surfaces.get(base);
  if (entry?.size !== key) {
    const mesh = meshOf(sized);
    surfaces.set(base, (entry = { size: key, mesh, surface: readEdges(mesh) }));
  }
  return entry!;
}

/** The part a triangle of a group's mesh came from. */
function sourceAt({ index, ids }: Runs, triangle: number, sources: Source[]): Source | null {
  const run = ids.findIndex((_, r) => triangle * 3 >= index[r] && (r + 1 >= index.length || triangle * 3 < index[r + 1]));
  return sources.find((s) => s.id === ids[run]) ?? null;
}

/** Corners this close (mm) are taken for one where finished edges meet the faces beside them; closer still on an object a few millimeters large. */
const SAME_CORNER = 2e-3;

/**
 * A solid with the corners that all but coincide made one, and the triangles between them left out. Its faces
 * keep the parts they came from. Should that leave it open somewhere, it stays as it was.
 */
function welded(k: ManifoldToplevel, solid: Manifold, keep: Keep): Manifold {
  const mesh = solid.getMesh();
  const { numProp: n, vertProperties: v, triVerts } = mesh;
  const count = v.length / n;
  const box = solid.boundingBox();
  const close = Math.min(SAME_CORNER, Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) * 1e-4);
  const parent = Uint32Array.from({ length: count }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const join = (a: number, b: number): void => {
    const [p, q] = [root(a), root(b)];
    if (p !== q) parent[Math.max(p, q)] = Math.min(p, q);
  };
  mesh.mergeFromVert.forEach((from, i) => join(from, mesh.mergeToVert[i]));
  // Corners are looked for by the cell they are in. The cells are far larger than the distance, so that few corners lie
  // near enough to the side of one to be looked for in the next as well. Two cells may share a number: the distance decides.
  const wide = close * 64;
  const first = new Map<number, number>();
  const next = new Int32Array(count).fill(-1);
  const number = (x: number, y: number, z: number): number => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
  for (let i = 0; i < count; i++) {
    const [px, py, pz] = [v[i * n], v[i * n + 1], v[i * n + 2]];
    const [x1, y1, z1] = [Math.floor((px + close) / wide), Math.floor((py + close) / wide), Math.floor((pz + close) / wide)];
    for (let x = Math.floor((px - close) / wide); x <= x1; x++)
      for (let y = Math.floor((py - close) / wide); y <= y1; y++)
        for (let z = Math.floor((pz - close) / wide); z <= z1; z++)
          for (let o = first.get(number(x, y, z)) ?? -1; o >= 0; o = next[o]) {
            const [dx, dy, dz] = [px - v[o * n], py - v[o * n + 1], pz - v[o * n + 2]];
            if (dx * dx + dy * dy + dz * dz < close * close) join(i, o);
          }
    const own = number(Math.floor(px / wide), Math.floor(py / wide), Math.floor(pz / wide));
    next[i] = first.get(own) ?? -1;
    first.set(own, i);
  }
  const triangles: number[] = [];
  const runIndex: number[] = [];
  let run = 0;
  for (let t = 0; t < triVerts.length; t += 3) {
    while (run < mesh.runOriginalID.length && mesh.runIndex[run] <= t) runIndex[run++] = triangles.length;
    const [a, b, c] = [triVerts[t], triVerts[t + 1], triVerts[t + 2]];
    if (root(a) !== root(b) && root(b) !== root(c) && root(c) !== root(a)) triangles.push(a, b, c);
  }
  while (run <= mesh.runOriginalID.length) runIndex[run++] = triangles.length;
  const from = Array.from({ length: count }, (_, i) => i).filter((i) => root(i) !== i);
  const made = keep(
    new (rawManifold(k))(
      new k.Mesh({ numProp: n, vertProperties: v, triVerts: Uint32Array.from(triangles), mergeFromVert: Uint32Array.from(from), mergeToVert: Uint32Array.from(from, root), runIndex: Uint32Array.from(runIndex), runOriginalID: mesh.runOriginalID }),
    ),
  );
  return made.status() === 'NoError' && !made.isEmpty() ? made : solid;
}

/** How thick the sheet of a picture is, in units of its size: thin enough to sit against a surface, thick enough to pick. */
export const SHEET = 0.02;

/**
 * The sheet a picture is shown on, at unit size: a flat square facing +Z, or a
 * band around Z of radius 1/2 covering `angle` degrees, its middle facing the
 * front (-Y).
 */
function pictureSheet(k: ManifoldToplevel, node: PictureNode, keep: Keep): Manifold {
  if (node.mapping === 'flat') return checked(keep(k.Manifold.cube([1, 1, SHEET], true)));
  const span = (Math.min(360, Math.max(1, node.angle)) * Math.PI) / 180;
  const n = Math.max(2, Math.ceil((span / (2 * Math.PI)) * 96));
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 2 - span / 2 + (span * i) / n;
    outer.push([0.5 * Math.cos(a), 0.5 * Math.sin(a)]);
    inner.push([(0.5 - SHEET) * Math.cos(a), (0.5 - SHEET) * Math.sin(a)]);
  }
  const contours = span >= 2 * Math.PI - 1e-9 ? [outer.slice(0, n), inner.slice(0, n).reverse()] : [[...outer, ...inner.reverse()]];
  const section = keep(new k.CrossSection(contours, 'EvenOdd'));
  return checked(keep(keep(section.extrude(1, 0, 0, [1, 1])).translate([0, 0, -0.5])));
}

/** Whether a group holds a mesh that is not watertight, so that its parts can only be kept side by side. One that cuts or intersects is not: making it says why. */
const holdsOpen = (k: ManifoldToplevel, node: GroupNode, fine: boolean): boolean =>
  !node.overlap && !node.children.some((c) => c.hole && c.type !== 'picture') && node.children.some((c) => c.type !== 'picture' && !builtOf(k, c, fine).solid);

/** A group's parts as one mesh, none of them merged with another. */
function heldTogether(k: ManifoldToplevel, node: GroupNode, fine: boolean): Built {
  const meshes: MeshData[] = [];
  const sources: number[][] = [];
  const runs: Uint16Array[] = [];
  node.children
    .filter((c) => c.type !== 'picture')
    .forEach((child, place) => {
      const entry = builtOf(k, child, fine);
      const own = entry.solid ? meshOf(entry.solid) : null;
      const mesh = own ?? (entry as { open: MeshData }).open;
      const inner = entry.solid ? own && facesOf(own, entry.sources ?? []) : entry.faces;
      const first = sources.length;
      if (child.type !== 'group') sources.push([place]);
      else for (const path of inner?.sources ?? []) sources.push([place, ...path]);
      const none = child.type === 'group' ? NO_SOURCE : first;
      runs.push(Uint16Array.from({ length: mesh.triangles.length / 3 }, (_, t) => (inner && inner.source[t] !== NO_SOURCE ? inner.source[t] + first : none)));
      meshes.push(transformed(mesh, nodeMatrix(child)));
    });
  const open = concatenate(meshes);
  const source = new Uint16Array(open.triangles.length / 3);
  let at = 0;
  for (const run of runs) {
    source.set(run, at);
    at += run.length;
  }
  return { solid: null, open, triangles: source.length, ...(sources.length < NO_SOURCE ? { faces: { source, sources } } : {}) };
}

/** A copy of the faces, which can be handed out of the worker without the cache losing its own. */
const facesCopy = (faces: Faces): Faces => ({ source: faces.source.slice(), sources: faces.sources });

/** An open node's triangles by color, in its built frame: a mixed group's parts in their own, anything else in one. */
function openParts(k: ManifoldToplevel, node: SceneNode, open: MeshData, keep: Keep, fine: boolean): ColoredPart[] {
  if (node.type !== 'group' || !node.mixed) return [{ color: paintOf(node), mesh: open }];
  const byColor = new Map<string, MeshData[]>();
  for (const child of node.children) {
    if (child.type === 'picture') continue;
    const entry = builtOf(k, child, fine);
    const parts = entry.solid ? coloredParts(k, child, keep, fine).map((p) => ({ color: p.color, mesh: meshOf(p.solid) as MeshData })) : openParts(k, child, entry.open, keep, fine);
    for (const { color, mesh } of parts) byColor.set(color, [...(byColor.get(color) ?? []), transformed(mesh, nodeMatrix(child))]);
  }
  return [...byColor].map(([color, meshes]) => ({ color, mesh: concatenate(meshes) }));
}

const solidEntry = (solid: Manifold): Built => ({ solid, triangles: solid.numTri() });

/** The node's built solid in its parent's coordinates. */
function placed(k: ManifoldToplevel, node: SceneNode, keep: Keep, fine: boolean): Manifold {
  const { solid } = builtOf(k, node, fine);
  if (!solid) {
    throw new Error(tr('"{name}" is not a watertight mesh, so nothing can be cut from it or intersected with it.', { name: node.name }));
  }
  // A mirrored (negative determinant) matrix is fine: the kernel turns the triangles back outwards.
  return keep(solid.transform(mat4(nodeMatrix(node))));
}

/**
 * The solid nodes merged (or, with `overlap`, only what all of them share), minus the holes; null if there are no solid nodes.
 * Hidden nodes take part too. With `sources`, every node goes in under an id
 * of its own, which the kernel carries through to the faces of the result; a
 * group keeps the ids of its own parts instead, so that they can be told
 * apart all the way down (whoever colors the faces decides where to stop).
 * `used` holds the ids that have gone into the result so far.
 */
function combine(k: ManifoldToplevel, nodes: SceneNode[], overlap: boolean, keep: Keep, fine: boolean, sources?: Source[], used = new Set<number>()): Manifold | null {
  const solids: Manifold[] = [];
  const holes: Manifold[] = [];
  let place = -1;
  // Pictures lie on the surface; they are neither added nor cut.
  for (const node of nodes) {
    if (node.type === 'picture') continue;
    place++;
    let solid = placed(k, node, keep, fine);
    if (sources) {
      const entry = node.type === 'group' ? builtOf(k, node, fine) : null;
      let inner = entry?.solid ? entry.sources : undefined;
      if (inner && node.type === 'group') {
        if (inner.some((s) => used.has(s.id))) {
          // The same group a second time (copies share one build): its faces would be taken for the
          // first one's, so this one is made again, its parts under ids of their own.
          inner = [];
          const again = node.edges?.length ? keep(finished(k, node, node.edges, fine, { sources: inner, used }).solid!) : groupSolid(k, node, keep, fine, inner, used);
          solid = keep(again.transform(mat4(nodeMatrix(node))));
        }
        for (const s of inner) {
          used.add(s.id);
          sources.push({ id: s.id, path: [place, ...s.path] });
        }
      } else {
        solid = keep(solid.asOriginal());
        used.add(solid.originalID());
        sources.push({ id: solid.originalID(), path: [place] });
      }
    }
    (node.hole ? holes : solids).push(solid);
  }
  if (solids.length === 0) return null;
  const body = solids.length === 1 ? solids[0] : keep(overlap ? k.Manifold.intersection(solids) : k.Manifold.union(solids));
  return holes.length === 0 ? body : keep(k.Manifold.difference([body, ...holes]));
}

/** Whether a group's solid is nothing to keep. Solids that only touch share a face, which the kernel gives as a sheet of no thickness. */
const isNothing = (m: Manifold): boolean => checked(m).isEmpty() || m.volume() < 1e-6;

function groupSolid(k: ManifoldToplevel, node: GroupNode, keep: Keep, fine: boolean, sources?: Source[], used?: Set<number>): Manifold {
  const result = combine(k, node.children, Boolean(node.overlap), keep, fine, sources, used);
  if (!result) throw new Error(tr('This group has nothing left: it only contains holes.'));
  if (isNothing(result)) throw new Error(node.overlap ? tr('This group has nothing left: its objects do not overlap.') : tr('This group has nothing left: its holes remove everything.'));
  return result;
}

/** A parametric part as its generator makes it: standing on the plate, its axis or corner at the origin. */
function partAsBuilt(k: ManifoldToplevel, node: PartNode, keep: Keep, fine: boolean): Manifold {
  // A design saved with an older set of parameters gets the defaults for whatever it lacks.
  const def = getGenerator(node.part);
  const built = def.build(sanitizeParams(def, node.params), fine ? QUALITY.fine : QUALITY.normal);
  const solid = checked(buildSolid(k, built.solid, keep));
  if (solid.isEmpty()) throw new Error(tr('"{name}" came out empty with these settings.', { name: node.name }));
  return solid;
}

/**
 * A part's box in its generator's frame, which says where the generator's
 * origin sits in the box. The part is built for it and kept, so that showing
 * it afterwards does not build it a second time.
 */
export function partBox(node: PartNode): Bounds | null {
  return operation((k) => {
    const entry = builtOf(k, node, false);
    return (entry.solid && entry.box) ?? null;
  });
}

/**
 * A Track part in the pieces that move against each other, for a test drive to show its belt run: null for any
 * other part. The piece that holds still is given like the part itself, centered on the whole part's box, so
 * that it is drawn, picked and outlined in the part's place; the wheels are each about their own axle.
 */
export function trackLooks(node: PartNode): TrackLooks | null {
  // With its edges finished the belt is a body like any other.
  if (node.part !== 'track' || node.edges?.length) return null;
  return operation((k) =>
    scoped((keep) => {
      const whole = builtOf(k, node, false);
      const box = whole.solid && whole.box;
      if (!box) return null;
      const center: [number, number, number] = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
      const def = getGenerator(node.part);
      const pieces = trackPieces(sanitizeParams(def, node.params), QUALITY.normal);
      const piece = (solid: Manifold): PieceMesh & { mesh: MeshData } => {
        const mesh = meshOf(solid);
        const edges = creaseEdges(mesh.positions, mesh.triangles, CREASE_ANGLE, EDGE_LIMIT);
        return { render: creasedNormals(mesh.positions, mesh.triangles, CREASE_ANGLE), ...(edges ? { edges } : {}), mesh };
      };
      // Every solid made on the way is kept by `buildSolid`, and let go when this is over.
      const made = (solid: PartSolid): Manifold => checked(buildSolid(k, solid, keep));
      const wheel = (solid: PartSolid): PieceMesh => {
        const { render, edges } = piece(made(solid));
        return { render, ...(edges ? { edges } : {}) };
      };
      const held = keep(made(pieces.still).translate([-center[0], -center[1], -center[2]]));
      const { render, edges, mesh } = piece(held);
      const still: BuildResult = {
        key: `still:${geomKey(node)}`,
        render,
        bvh: buildBvh(render.positions),
        bounds: toBounds(held.boundingBox()),
        triangles: mesh.triangles.length / 3,
        volume: held.volume(),
        watertight: true,
        ...(edges ? { edges } : {}),
      };
      return { still, sprocket: wheel(pieces.sprocket), road: pieces.road ? wheel(pieces.road) : null, idler: wheel(pieces.idler), center };
    }),
  );
}

function outlineSolid(k: ManifoldToplevel, node: SceneNode, asset: OutlineAsset, thickness = 1): Manifold {
  return scoped((keep) => {
    const parts: CrossSection[] = [];
    for (const shape of asset.shapes) {
      // The binding takes a list that starts with a contour of fewer than three points for a single contour.
      const contours = shape.contours.filter((c) => c.length >= 3);
      if (contours.length > 0) parts.push(keep(new k.CrossSection(contours, shape.evenodd ? 'EvenOdd' : 'NonZero')));
    }
    const section = parts.length === 1 ? parts[0] : keep(k.CrossSection.union(parts));
    if (section.isEmpty()) throw new Error(tr('"{name}" has no filled areas to extrude.', { name: node.name }));
    // 1 mm thick (or as asked), centered like the artwork itself already is.
    return checked(keep(keep(section.extrude(thickness, 0, 0, [1, 1])).translate([0, 0, -thickness / 2])));
  });
}

/**
 * Lettering bent round a cylinder or laid along an arc: the flat letters, as
 * thick as the curve asks in their own scale, cut finely along their length
 * and every point moved by the curve's sums, then centered on the result.
 */
function curvedText(k: ManifoldToplevel, node: TextNode, asset: OutlineAsset, curve: TextCurve): Manifold {
  return scoped((keep) => {
    const thickness = textThickness(node);
    const flat: Vec2 = [node.natural[0], node.natural[1]];
    // The natural box of curved lettering is the curved box; the flat one is the outlines' own.
    let w = 0;
    let h = 0;
    for (const shape of asset.shapes) for (const contour of shape.contours) for (const [x, y] of contour) {
      w = Math.max(w, Math.abs(x));
      h = Math.max(h, Math.abs(y));
    }
    flat[0] = 2 * w;
    flat[1] = 2 * h;
    const warp = textWarp(curve, flat, thickness);
    const straight = keep(outlineSolid(k, node, asset, thickness));
    const fine = keep(straight.refineToLength(curveStep(curve, flat[0], straight.surfaceArea())));
    const bent = keep(
      fine.warp((v) => {
        const [x, y, z] = warp([v[0], v[1], v[2]]);
        v[0] = x;
        v[1] = y;
        v[2] = z;
      }),
    );
    const box = bent.boundingBox();
    return checked(keep(bent.translate([-(box.min[0] + box.max[0]) / 2, -(box.min[1] + box.max[1]) / 2, -(box.min[2] + box.max[2]) / 2])));
  });
}

function meshEntry(k: ManifoldToplevel, node: ImportNode, asset: MeshAsset): Built {
  const data = decodeMesh(asset);
  const count = data.positions.length / 3;
  if (data.triangles.length === 0) throw new Error(tr('"{name}" contains no triangles.', { name: node.name }));
  if (data.triangles.some((v) => v >= count)) throw new Error(tr('The mesh of "{name}" is damaged.', { name: node.name }));
  // NaN or infinite coordinates would get through the kernel and poison every normal around them.
  if (!data.positions.every(Number.isFinite)) throw new Error(tr('The mesh of "{name}" is damaged: some points have no position.', { name: node.name }));
  const solid = meshSolid(k, data.positions, data.triangles, data.uv);
  if (!solid) return { solid: null, open: data, triangles: data.triangles.length / 3 };
  if (solid.volume() >= 0) return solidEntry(solid);
  // Closed, but inside out (the file lists its triangles clockwise): turn every triangle over.
  solid.delete();
  const turned = data.triangles.slice();
  const uv = data.uv?.slice();
  for (let i = 0; i < turned.length; i += 3) {
    turned[i + 1] = data.triangles[i + 2];
    turned[i + 2] = data.triangles[i + 1];
    if (uv && data.uv) {
      uv.set(data.uv.subarray((i + 2) * 2, (i + 3) * 2), (i + 1) * 2);
      uv.set(data.uv.subarray((i + 1) * 2, (i + 2) * 2), (i + 2) * 2);
    }
  }
  const fixed = meshSolid(k, data.positions, turned, uv);
  return fixed ? solidEntry(fixed) : { solid: null, open: data, triangles: data.triangles.length / 3 };
}

/** Properties per vertex of a solid made from a mesh with texture coordinates: xyz and uv. */
const UV_PROPS = 5;

/**
 * A solid from an indexed triangle mesh, or null if the mesh is not
 * watertight. Texture coordinates (per corner) ride along as vertex
 * properties: every corner becomes a vertex of its own, and the kernel joins
 * those at one place into one, so the coordinates survive anything it does.
 */
function meshSolid(k: ManifoldToplevel, positions: Float32Array, triangles: Uint32Array, uv?: Float32Array): Manifold | null {
  let mesh: Mesh;
  if (uv) {
    const props = new Float32Array(triangles.length * UV_PROPS);
    for (let c = 0; c < triangles.length; c++) {
      props.set(positions.subarray(triangles[c] * 3, triangles[c] * 3 + 3), c * UV_PROPS);
      props[c * UV_PROPS + 3] = uv[c * 2];
      props[c * UV_PROPS + 4] = uv[c * 2 + 1];
    }
    mesh = new k.Mesh({ numProp: UV_PROPS, vertProperties: props, triVerts: Uint32Array.from({ length: triangles.length }, (_, i) => i) });
  } else {
    mesh = new k.Mesh({ numProp: 3, vertProperties: positions, triVerts: triangles });
  }
  // Files rarely share vertices between faces; this joins the ones that coincide. (It leaves our arrays alone.)
  mesh.merge();
  // A mesh with open or over-shared edges comes out with an error status (and would leak if the wrapper threw).
  const solid = new (rawManifold(k))(mesh);
  if (solid.status() === 'NoError' && !solid.isEmpty()) return solid;
  solid.delete();
  return null;
}

// ---------------------------------------------------------------------------
// Mesh helpers

const toBounds = (box: { min: ArrayLike<number>; max: ArrayLike<number> }): Bounds => ({
  min: [box.min[0], box.min[1], box.min[2]],
  max: [box.max[0], box.max[1], box.max[2]],
});

function boundsOfPositions(positions: Float32Array): Bounds {
  const b = emptyBounds();
  for (let i = 0; i < positions.length; i += 3) expandBounds(b, [positions[i], positions[i + 1], positions[i + 2]]);
  return b;
}

/** A solid's triangles in runs that share an origin: run `r` is triangles `index[r] / 3` up to `index[r + 1] / 3`. */
interface Runs {
  index: Uint32Array;
  ids: Uint32Array;
}

/** Indexed triangles of a solid, in arrays of their own (safe to transfer out of the worker), with any texture coordinates per corner. */
function meshOf(solid: Manifold): MeshWithUV & { runs: Runs } {
  const raw = solid.getMesh();
  const n = raw.numProp;
  const positions =
    n === 3
      ? raw.vertProperties.slice()
      : Float32Array.from({ length: (raw.vertProperties.length / n) * 3 }, (_, i) => {
          return raw.vertProperties[Math.floor(i / 3) * n + (i % 3)];
        });
  const triangles = raw.triVerts.slice();
  const out: MeshWithUV & { runs: Runs } = { positions, triangles, runs: { index: raw.runIndex.slice(), ids: raw.runOriginalID.slice() } };
  if (n >= UV_PROPS) {
    const uv = new Float32Array(triangles.length * 2);
    for (let c = 0; c < triangles.length; c++) {
      uv[c * 2] = raw.vertProperties[triangles[c] * n + 3];
      uv[c * 2 + 1] = raw.vertProperties[triangles[c] * n + 4];
    }
    out.uv = uv;
  }
  return out;
}

/** Which part each triangle came from, given the runs of a group's mesh and the ids its parts went in under. */
function facesOf(mesh: MeshData & { runs: Runs }, sources: Source[]): Faces | undefined {
  if (sources.length === 0 || sources.length >= NO_SOURCE) return undefined;
  const byId = new Map(sources.map((s, i) => [s.id, i]));
  const count = mesh.triangles.length / 3;
  const source = new Uint16Array(count).fill(NO_SOURCE);
  const { index, ids } = mesh.runs;
  for (let r = 0; r < ids.length; r++) {
    const i = byId.get(ids[r]);
    if (i === undefined) continue;
    const to = r + 1 < index.length ? index[r + 1] / 3 : count;
    source.fill(i, index[r] / 3, Math.min(to, count));
  }
  return { source, sources: sources.map((s) => s.path) };
}

/** A copy of an open mesh, moved to where its node is. Mirroring turns the triangles over, so they are turned back. */
function transformed(mesh: MeshData, m: Mat): MeshData {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    positions.set(apply(m, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]), i);
  }
  const triangles = mesh.triangles.slice();
  if (determinant(m) < 0) {
    for (let i = 0; i < triangles.length; i += 3) {
      triangles[i + 1] = mesh.triangles[i + 2];
      triangles[i + 2] = mesh.triangles[i + 1];
    }
  }
  return { positions, triangles };
}

function concatenate(parts: MeshData[]): MeshData {
  if (parts.length === 1) return parts[0];
  const positions = new Float32Array(parts.reduce((n, p) => n + p.positions.length, 0));
  const triangles = new Uint32Array(parts.reduce((n, p) => n + p.triangles.length, 0));
  let vertex = 0;
  let index = 0;
  for (const part of parts) {
    positions.set(part.positions, vertex * 3);
    for (let i = 0; i < part.triangles.length; i++) triangles[index++] = part.triangles[i] + vertex;
    vertex += part.positions.length / 3;
  }
  return { positions, triangles };
}

// ---------------------------------------------------------------------------
// Requests

/**
 * More edge lines than this are not drawn: a rough scan creases at every
 * triangle, and that many lines cost more to draw than they tell.
 */
const EDGE_LIMIT = 250_000;

/** Geometry of one node at its built size, centered on the origin (see `builtSize`); `key` is its `geomKey`. */
export function build(key: string, node: SceneNode): BuildResult {
  return operation((k) => {
    const entry = builtOf(k, node, false, key);
    if (!entry.solid) {
      const { positions, triangles, uv } = entry.open;
      const render = creasedNormals(positions, triangles, CREASE_ANGLE);
      if (uv) render.uv = uv.slice();
      const result: BuildResult = {
        key,
        render,
        bvh: buildBvh(render.positions),
        bounds: boundsOfPositions(positions),
        triangles: entry.triangles,
        volume: 0,
        watertight: false,
      };
      const edges = creaseEdges(positions, triangles, CREASE_ANGLE, EDGE_LIMIT);
      if (edges) result.edges = edges;
      if (entry.faces) result.faces = facesCopy(entry.faces);
      return result;
    }
    const mesh = meshOf(entry.solid);
    const render = creasedNormals(mesh.positions, mesh.triangles, CREASE_ANGLE);
    // Only an imported mesh's own coordinates mean anything; a group's are a jumble of its parts'.
    if (mesh.uv && node.type === 'import') render.uv = mesh.uv;
    const result: BuildResult = {
      key,
      render,
      bvh: buildBvh(render.positions),
      bounds: toBounds(entry.solid.boundingBox()),
      triangles: entry.triangles,
      volume: entry.solid.volume(),
      watertight: true,
    };
    // A mesh that carries texture coordinates has its seams as vertices of their own, which are no edges.
    const edges = creaseEdges(mesh.positions, mesh.triangles, CREASE_ANGLE, EDGE_LIMIT, mesh.uv ? samePlace(mesh.positions) : undefined);
    if (edges) result.edges = edges;
    const faces = entry.sources && facesOf(mesh, entry.sources);
    if (faces) result.faces = faces;
    if (entry.outcomes) result.outcomes = entry.outcomes;
    return result;
  });
}

/** A closed mesh with less in it than this part of its hull is a sheet with its back covered, and no body. */
const NO_BODY = 0.002;

/**
 * An imported mesh closed as far as it can be (see `repairMesh`): the mesh, whether the kernel takes it as a
 * solid now, and how many holes are left. `sheet` is a mesh that closing only covers the back of: it is left as it is.
 */
export function repair(key: string, fill: Fill): { mesh: MeshWithUV; closed: boolean; sheet: boolean; left: number } {
  return operation((k) =>
    scoped((keep) => {
      const asset = assets.get(key);
      if (asset?.kind !== 'mesh') throw new Error(tr('The mesh to repair is missing.'));
      const given = decodeMesh(asset);
      const sound = meshSolid(k, given.positions, given.triangles);
      if (sound) {
        keep(sound);
        return { mesh: given, closed: true, sheet: false, left: 0 };
      }
      const { mesh, open } = repairMesh(given, fill);
      if (open.length) return { mesh, closed: false, sheet: false, left: open.length };
      const [hull] = convexHulls(k, keep, mesh, 1, IDENTITY);
      if (!hull || meshProperties(mesh).volume <= NO_BODY * hull.volume()) return { mesh, closed: false, sheet: true, left: 0 };
      const solid = meshSolid(k, mesh.positions, mesh.triangles);
      if (solid) keep(solid);
      return { mesh, closed: Boolean(solid), sheet: false, left: 0 };
    }),
  );
}

/** The holes of an imported mesh that a repair leaves open, with what would fill them, in the object's own frame at its size. */
export function openHoles(node: ImportNode): Hole[] {
  const asset = assets.get(node.asset);
  if (asset?.kind !== 'mesh') return [];
  const scale = node.size.map((s, i) => s / node.natural[i]);
  const flat = (corners: Vec3[]) => Float32Array.from(corners.flatMap((p) => p.map((x, i) => x * scale[i])));
  return repairMesh(decodeMesh(asset)).open.map((rim) => ({ points: flat([...rim, rim[0]]), cap: flat(capOf(rim).flat().map((i) => rim[i])) }));
}

/** The edges an object has, to pick from, as the edges finished in the steps below `step` left it (with none finished, for 0): null for a mesh that is not watertight. In its own frame, at its size; with `room`, those too narrow to finish are marked. */
export function edgeLines(node: SceneNode, step = 0, room = true): EdgeLine[] | null {
  return operation((k) =>
    scoped((keep) => {
      const plain = beforeStep(node, step);
      const { solid } = builtOf(k, plain, false);
      if (!solid) return null;
      const from = builtSize(plain);
      const surface = readEdges(meshOf(keep(solid.scale([node.size[0] / from[0], node.size[1] / from[1], node.size[2] / from[2]]))));
      const lines = linesOf(surface, node.size);
      return room ? withRoom(surface, lines) : lines;
    }),
  );
}

/**
 * The edges finished in an object's last step as they are made: every set with the lines it is on (its own frame, at
 * its size) and the size it has there. Edges that are gone are left out. For the steps before, ask for `beforeStep`.
 */
export function finishedEdges(node: SceneNode): FinishedEdges[] {
  const step = lastStep(node);
  const lines = step < 0 ? null : edgeLines(node, step, false);
  if (!lines || !node.edges) return [];
  const all = operation((k) => {
    const built = builtOf(k, node, false);
    return built.solid ? built.outcomes : undefined;
  });
  const outcomes = all?.filter((_, i) => stepOf(node.edges![i]) === step);
  const edges = node.edges.filter((s) => stepOf(s) === step);
  // An edge in two sets goes by the later one (see `edgeTools`).
  const last = new Map<number, number>();
  edges.forEach((set, i) => linesAt(lines, set.spots, node.size).forEach((line) => last.set(line, i)));
  return edges.map((set, i) => ({
    style: set.style,
    size: Math.min(set.size, outcomes?.[i]?.largest ?? 0),
    own: (outcomes?.[i]?.own ?? 0) > 0,
    lines: [...last].filter(([line, of]) => line >= 0 && of === i && !outcomes?.[i]?.sharp.includes(line)).map(([line]) => lines[line].points),
  }));
}

/** The box round a node in its parent's coordinates. */
function boxOf(k: ManifoldToplevel, node: SceneNode, keep: Keep): Bounds {
  const entry = builtOf(k, node, false);
  return entry.solid ? toBounds(placed(k, node, keep, false).boundingBox()) : boundsOfPositions(transformed(entry.open, nodeMatrix(node)).positions);
}

/**
 * Bounds of what the nodes would make as a group (solids merged, or their
 * overlap alone, and holes cut away), in the nodes' own coordinates. Null if nothing would be left. Hidden
 * nodes count: a group takes them in and shows them (see `makeGroup`).
 */
export function measure(nodes: SceneNode[], overlap = false): Bounds | null {
  return operation((k) =>
    scoped((keep) => {
      const parts = nodes.filter((n) => n.type !== 'picture');
      if (!overlap && !parts.some((n) => n.hole)) {
        // Nothing is cut away, so the boxes of the parts say it all; no need to merge them.
        const bounds = unionBounds(parts.map((n) => boxOf(k, n, keep)));
        return isEmptyBounds(bounds) ? null : bounds;
      }
      const result = combine(k, parts, overlap, keep, false);
      if (!result || isNothing(result)) return null;
      return toBounds(result.boundingBox());
    }),
  );
}

/**
 * Everything that is neither a hole nor hidden, merged into one mesh. An
 * imported mesh that is not watertight cannot be merged; its triangles are
 * passed through unchanged, with a warning.
 */
export function exportNodes(nodes: SceneNode[], outline: boolean, fine = false, local = false): ExportResult {
  return exportAt(nodes, outline, fine, local);
}

/**
 * The nodes placed in the design, each as one closed part per color: a
 * painted object is one part; a mixed group is one per color, its holes cut
 * from all of them and the parts kept from overlapping (the first color wins
 * where they would), so that a slicer can give each its own material. Holes,
 * hidden nodes and pictures are left out. An open mesh goes out as it is.
 * With `local` the parts stay in the nodes' own built frames (see `builtSize`).
 */
export function exportColored(nodes: SceneNode[], fine = false, local = false): ColoredExport {
  return operation((k) =>
    scoped((keep): ColoredExport => {
      const warnings: string[] = [];
      const objects: ColoredObject[] = [];
      for (const node of nodes) {
        if (node.hole || node.hidden || node.type === 'picture') continue;
        const entry = builtOf(k, node, fine);
        if (!entry.solid) {
          const placing = local ? IDENTITY : nodeMatrix(node);
          objects.push({ name: node.name, parts: openParts(k, node, entry.open, keep, fine).map((p) => ({ color: p.color, mesh: transformed(p.mesh, placing) })) });
          warnings.push(tr('"{name}" is not watertight and was exported as-is.', { name: node.name }));
          continue;
        }
        const matrix = mat4(nodeMatrix(node));
        const parts: ColoredPart[] = coloredParts(k, node, keep, fine).map((p) => ({ color: p.color, mesh: meshOf(local ? p.solid : keep(p.solid.transform(matrix))) }));
        if (parts.length) objects.push({ name: node.name, parts });
      }
      if (objects.length === 0) throw new Error(tr('There is nothing to export.'));
      return { objects, warnings };
    }),
  );
}

/**
 * Volume, area, centroid and inertia of each node as placed in the design, for
 * the robot's links. An open mesh encloses nothing: what its triangles add up
 * to changes with where it stands and can be an inertia no body has, which a
 * simulator refuses. It is measured as the solid stretched tight round it (its
 * convex hull), which is a real body near its size; `watertight` says that it
 * is an estimate.
 */
export function massProperties(nodes: SceneNode[]): LinkProperties[] {
  return operation((k) => scoped((keep) => nodes.map((node) => propertiesOf(k, node, keep, false))));
}

function propertiesOf(k: ManifoldToplevel, node: SceneNode, keep: Keep, fine: boolean): LinkProperties {
  const entry = builtOf(k, node, fine);
  if (entry.solid) {
    const mesh = meshOf(placed(k, node, keep, fine));
    return { id: node.id, ...meshProperties(mesh), watertight: true, triangles: mesh.triangles.length / 3 };
  }
  return { id: node.id, ...meshProperties(concatenate(bodiesOf(k, node, keep, fine))), watertight: false, triangles: entry.triangles };
}

/** What a node is measured as, in its parent's coordinates: itself, or its hull where it is open; a group that holds an open mesh, part by part. */
function bodiesOf(k: ManifoldToplevel, node: SceneNode, keep: Keep, fine: boolean): MeshData[] {
  const entry = builtOf(k, node, fine);
  if (entry.solid) return [meshOf(placed(k, node, keep, fine))];
  const frame = nodeMatrix(node);
  if (node.type === 'group') return node.children.filter((c) => c.type !== 'picture').flatMap((c) => bodiesOf(k, c, keep, fine).map((m) => transformed(m, frame)));
  const mesh = transformed(entry.open, frame);
  // Fewer than four corners, or all in one plane, have no hull: then the triangles are all there is.
  const hulls = convexHulls(k, keep, mesh, 1, frame);
  return hulls.length ? hulls.map(meshOf) : [mesh];
}

/**
 * What each node collides as, placed in the design, where that is a mesh of its own: its convex hull, or the
 * shape itself. Null for a box, a cylinder or a sphere, which need no mesh, and for a link that collides with nothing.
 */
export function collisionMeshes(nodes: SceneNode[], collisions: Record<string, CollisionKind>, pieces: Record<string, number> = {}): (MeshData | null)[] {
  return operation((k) => scoped((keep) => nodes.map((node) => collisionOf(k, node, keep, false, collisions[node.id] ?? 'hull', pieces[node.id] ?? 1).collision)));
}

/** A link's collision mesh, and the convex pieces of it where they are several (see `LinkGeometry`). */
function collisionOf(k: ManifoldToplevel, node: SceneNode, keep: Keep, fine: boolean, kind: CollisionKind, pieces: number): Pick<LinkGeometry, 'collision' | 'hulls'> {
  if (kind === 'mesh') {
    const entry = builtOf(k, node, fine);
    return { collision: entry.solid ? meshOf(placed(k, node, keep, fine)) : transformed(entry.open, nodeMatrix(node)) };
  }
  if (kind !== 'hull') return { collision: null };
  const hulls = hullsOf(k, node, keep, fine, pieces).map(meshOf);
  return hulls.length > 1 ? { collision: concatenate(hulls), hulls } : { collision: hulls[0] ?? null };
}

/**
 * Each node as a robot link, placed in the design: its visual parts by color,
 * the collision shape asked for (convex hulls, the shape itself, or nothing
 * for a box or none) and its mass properties. `pieces` is how many convex
 * pieces each part of a link may be split into, one where it is not named.
 */
export function robotGeometry(nodes: SceneNode[], collisions: Record<string, CollisionKind>, fine: boolean, pieces: Record<string, number> = {}): LinkGeometry[] {
  return operation((k) =>
    scoped((keep) =>
      nodes.map((node): LinkGeometry => {
        const entry = builtOf(k, node, fine);
        const collision = collisionOf(k, node, keep, fine, collisions[node.id] ?? 'hull', pieces[node.id] ?? 1);
        if (!entry.solid) {
          const mesh = transformed(entry.open, nodeMatrix(node));
          const visual = openParts(k, node, entry.open, keep, fine).map((p) => ({ color: p.color, mesh: transformed(p.mesh, nodeMatrix(node)) }));
          return { id: node.id, visual, ...collision, bounds: boundsOfPositions(mesh.positions), props: propertiesOf(k, node, keep, fine) };
        }
        const matrix = mat4(nodeMatrix(node));
        const visual = coloredParts(k, node, keep, fine).map((p) => ({ color: p.color, mesh: meshOf(keep(p.solid.transform(matrix))) }));
        const solid = placed(k, node, keep, fine);
        return { id: node.id, visual, ...collision, bounds: toBounds(solid.boundingBox()), props: propertiesOf(k, node, keep, fine) };
      }),
    ),
  );
}

/** More convex pieces than this for one link, and it collides as one hull round all of them. */
const MAX_HULLS = 64;

/**
 * The convex pieces a node collides as when it collides as its hull, placed in the design. A group gives one
 * for each of its parts, down through the groups in it, so that the space between them stays open; a part its
 * group's holes cut in two gives one for each half. With `pieces` above one, each part is split into as many
 * at most (see `splitConvex`). A piece inside another is left out. Anything else, and a group of more pieces
 * than `MAX_HULLS`, gives the hull round it; a mesh with no volume to wrap gives none. The pieces of a split
 * node are kept (see `splits`).
 */
function hullsOf(k: ManifoldToplevel, node: SceneNode, keep: Keep, fine: boolean, pieces: number): Manifold[] {
  if (pieces <= 1) return wrappedOf(k, node, keep, fine, 1);
  const key = `${fine ? 'fine:' : ''}${pieces}:${geomKey(node)}`;
  const frame = nodeMatrix(node);
  let own = splits.get(key);
  if (own) {
    splits.delete(key);
  } else {
    const back = invert(frame);
    own = wrappedOf(k, node, keep, fine, pieces).map((h) => {
      const { positions } = meshOf(h);
      return Array.from({ length: positions.length / 3 }, (_, i): Corner => apply(back, [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]));
    });
  }
  splits.set(key, own);
  for (const oldest of splits.keys()) {
    if (splits.size <= MAX_SPLITS) break;
    splits.delete(oldest);
  }
  // Kept or new, the pieces are made from their corners, so that a second asking gives what the first did.
  return own.map((points) => keep(k.Manifold.hull(points.map((p) => apply(frame, p))))).filter((h) => !h.isEmpty());
}

/** The pieces of `hullsOf`, worked out now. */
function wrappedOf(k: ManifoldToplevel, node: SceneNode, keep: Keep, fine: boolean, pieces: number): Manifold[] {
  const entry = builtOf(k, node, fine);
  const frame = nodeMatrix(node);
  if (!entry.solid) {
    const whole = (): Manifold[] => convexHulls(k, keep, transformed(entry.open, frame), pieces, frame);
    if (node.type !== 'group') return whole();
    // Each part on its own, as in a group that is solid.
    const hulls = node.children.filter((c) => c.type !== 'picture').flatMap((c) => wrappedOf(k, c, keep, fine, pieces).map((h) => keep(h.transform(mat4(frame)))));
    return hulls.length === 0 || hulls.length > MAX_HULLS ? whole() : withoutInner(hulls, keep);
  }
  const solid = placed(k, node, keep, fine);
  const split = (part: Part, into: number): Manifold[] => (into > 1 ? convexHulls(k, keep, meshOf(part.solid), into, part.frame) : [keep(part.solid.hull())]);
  const whole = (): Manifold[] => split({ solid, frame }, pieces);
  if (node.type !== 'group') return whole();
  const parts = partsOf(k, node, keep, fine);
  if (parts === null || parts.length > MAX_HULLS) return whole();
  const wrapped = (into: number): Manifold[] => parts.flatMap((p) => split(p, into)).filter((h) => !h.isEmpty() && h.volume() > 0);
  let hulls = wrapped(pieces);
  if (hulls.length > MAX_HULLS && pieces > 1) hulls = wrapped(1);
  return hulls.length === 0 || hulls.length > MAX_HULLS ? whole() : withoutInner(hulls, keep);
}

/** The hulls less those that lie inside another. */
function withoutInner(hulls: Manifold[], keep: Keep): Manifold[] {
  // The largest first, so that what lies inside another is found against it.
  const sized = hulls.map((h) => ({ h, box: toBounds(h.boundingBox()), volume: h.volume() })).sort((a, b) => b.volume - a.volume);
  const kept: typeof sized = [];
  for (const piece of sized) {
    const inside = kept.some((other) => within(piece.box, other.box) && keep(piece.h.subtract(other.h)).volume() <= 1e-6 * piece.volume);
    if (!inside) kept.push(piece);
  }
  return kept.map((p) => p.h);
}

/**
 * A hull round each of the pieces a mesh is split into, `pieces` of them at most; none round corners that enclose
 * nothing. `frame` is where the mesh's own axes lie, which the cuts go across: a part is cut the same however it is turned.
 */
function convexHulls(k: ManifoldToplevel, keep: Keep, mesh: MeshData, pieces: number, frame: Mat): Manifold[] {
  const volumeOf = (points: Corner[]): number => {
    if (points.length < 4) return 0;
    const hull = k.Manifold.hull(points);
    const volume = hull.volume();
    hull.delete();
    return volume;
  };
  let sets: Corner[][];
  if (pieces > 1) {
    const own = transformed(mesh, invert(frame));
    sets = splitConvex(own, Math.min(pieces, MAX_HULLS), volumeOf).map((points) => points.map((p) => apply(frame, p)));
  } else {
    const points: Corner[] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) points.push([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
    sets = [points];
  }
  return sets
    .filter((points) => points.length >= 4)
    .map((points) => keep(k.Manifold.hull(points)))
    .filter((h) => !h.isEmpty());
}

const within = (a: Bounds, b: Bounds): boolean => a.min.every((v, i) => v >= b.min[i] - 1e-6) && a.max.every((v, i) => v <= b.max[i] + 1e-6);

/** A solid piece of a link, and where the axes of the object it is a piece of lie. */
interface Part {
  solid: Manifold;
  frame: Mat;
}

/**
 * The separate solid pieces of a node in its parent's coordinates: a group's parts with its holes cut from them,
 * each piece a cut leaves on its own. Null where a part is not solid, or there are too many to be worth it.
 */
function partsOf(k: ManifoldToplevel, node: SceneNode, keep: Keep, fine: boolean): Part[] | null {
  const frame = nodeMatrix(node);
  if (node.type !== 'group') {
    const { solid } = builtOf(k, node, fine);
    return solid ? [{ solid: keep(solid.transform(mat4(frame))), frame }] : null;
  }
  if (node.edges?.length) {
    // The parts as they are with the edges sharp, less what finishing them took away.
    const plain = partsOf(k, withoutEdges(node), keep, fine);
    const whole = placed(k, node, keep, fine);
    const cut = plain?.flatMap((p) => keep(p.solid.intersect(whole)).decompose().map((solid) => ({ solid: keep(solid), frame: p.frame })));
    return !cut || cut.length > MAX_HULLS ? null : cut;
  }
  if (node.overlap) {
    // What its solids share is one solid, or the separate pieces it falls into.
    const pieces = placed(k, node, keep, fine).decompose().map((solid) => ({ solid: keep(solid), frame }));
    return pieces.length > MAX_HULLS ? null : pieces;
  }
  const holes: Manifold[] = [];
  let parts: Part[] = [];
  for (const child of node.children) {
    if (child.type === 'picture') continue;
    if (child.hole) {
      holes.push(placed(k, child, keep, fine));
      continue;
    }
    const inner = partsOf(k, child, keep, fine);
    if (inner === null) return null;
    parts.push(...inner);
    if (parts.length > MAX_HULLS) return null;
  }
  if (holes.length) {
    const cutter = holes.length === 1 ? holes[0] : keep(k.Manifold.union(holes));
    const cut: Part[] = [];
    for (const part of parts) {
      const left = keep(part.solid.subtract(cutter));
      if (left.isEmpty()) continue;
      for (const piece of left.decompose()) cut.push({ solid: keep(piece), frame: part.frame });
      if (cut.length > MAX_HULLS) return null;
    }
    parts = cut;
  }
  const matrix = mat4(frame);
  return parts.map((p) => ({ solid: keep(p.solid.transform(matrix)), frame: multiply(frame, p.frame) }));
}

/** A node's solid in its built frame, split by color (see `exportColored`); the solids are the cache's own or kept. */
function coloredParts(k: ManifoldToplevel, node: SceneNode, keep: Keep, fine: boolean): { color: string; solid: Manifold }[] {
  // All of an overlap lies in every one of its solids, so all of it is the first one's color.
  if (node.type !== 'group' || !node.mixed || node.overlap) {
    const { solid } = builtOf(k, node, fine);
    if (!solid) throw new Error(tr('"{name}" is not a watertight mesh, so nothing can be cut from it or intersected with it.', { name: node.name }));
    return [{ color: paintOf(node), solid }];
  }
  if (node.edges?.length) {
    const { solid: whole } = builtOf(k, node, fine);
    if (!whole) return [];
    const plain = withoutEdges(node);
    const from = builtSize(plain);
    const parts = coloredParts(k, plain, keep, fine)
      .map(({ color, solid }) => ({ color, solid: keep(keep(solid.scale([node.size[0] / from[0], node.size[1] / from[1], node.size[2] / from[2]])).intersect(whole)) }))
      .filter((p) => !p.solid.isEmpty());
    // What was added in the inside edges is none of theirs: it goes with the first.
    const added = keep(k.Manifold.difference([whole, ...parts.map((p) => p.solid)]));
    if (parts.length && !isNothing(added)) parts[0].solid = keep(parts[0].solid.add(added));
    return parts;
  }
  // In the order their colors first appear: the first solid's color wins where parts overlap.
  const regions = new Map<string, Manifold[]>();
  const holes: Manifold[] = [];
  for (const child of node.children) {
    if (child.type === 'picture') continue;
    if (child.hole) {
      holes.push(placed(k, child, keep, fine));
      continue;
    }
    const matrix = mat4(nodeMatrix(child));
    for (const part of coloredParts(k, child, keep, fine)) {
      const list = regions.get(part.color) ?? [];
      list.push(keep(part.solid.transform(matrix)));
      regions.set(part.color, list);
    }
  }
  const out: { color: string; solid: Manifold }[] = [];
  let taken: Manifold | null = null;
  for (const [color, solids] of regions) {
    let solid = solids.length === 1 ? solids[0] : keep(k.Manifold.union(solids));
    if (holes.length) solid = keep(k.Manifold.difference([solid, ...holes]));
    if (taken) solid = keep(k.Manifold.difference([solid, taken]));
    if (checked(solid).isEmpty()) continue;
    out.push({ color, solid });
    taken = taken ? keep(k.Manifold.union([taken, solid])) : solid;
  }
  return out;
}

/** With `local`, the nodes' geometry is left in their own built frames (see `builtSize`) instead of being placed. */
function exportAt(nodes: SceneNode[], outline: boolean, fine: boolean, local: boolean): ExportResult {
  return operation((k) =>
    scoped((keep): ExportResult => {
      const warnings: string[] = [];
      const solids: Manifold[] = [];
      const parts: MeshData[] = [];
      // The parts of a group exported on its own, in place, can keep their colors; an imported mesh its coordinates.
      let sources: Source[] | undefined;
      let uv: Float32Array | undefined;
      let faces: Faces | undefined;
      for (const node of nodes) {
        // A picture on its own is a sheet with nothing solid about it; the pictures on an object go out with the object's skin.
        if (node.hole || node.hidden || (node.type === 'picture' && !local)) continue;
        const entry = builtOf(k, node, fine);
        if (entry.solid) {
          solids.push(local ? entry.solid : keep(entry.solid.transform(mat4(nodeMatrix(node)))));
          sources = local && nodes.length === 1 && entry.solid ? entry.sources : undefined;
          continue;
        }
        // A copy even when left in place: the worker hands the result's arrays over to the main thread,
        // which would strip the cache's own.
        parts.push(local ? { positions: entry.open.positions.slice(), triangles: entry.open.triangles.slice() } : transformed(entry.open, nodeMatrix(node)));
        if (local && nodes.length === 1) {
          if (entry.open.uv) uv = entry.open.uv.slice();
          if (entry.faces) faces = facesCopy(entry.faces);
        }
        warnings.push(
          outline
            ? tr('"{name}" is not watertight: it was exported as-is and is missing from the outline.', { name: node.name })
            : tr('"{name}" is not watertight and was exported as-is.', { name: node.name }),
        );
      }
      if (solids.length + parts.length === 0) throw new Error(tr('There is nothing to export.'));

      const boxes = parts.map((p) => boundsOfPositions(p.positions));
      let volume = 0;
      let contours: Polygon[] = [];
      if (solids.length > 0) {
        const merged = checked(solids.length === 1 ? solids[0] : keep(k.Manifold.union(solids)));
        const mesh = meshOf(merged);
        parts.unshift(mesh);
        if (sources) faces = facesOf(mesh, sources);
        if (local && nodes.length === 1 && nodes[0].type === 'import' && mesh.uv) uv = mesh.uv;
        boxes.push(toBounds(merged.boundingBox()));
        volume = merged.volume();
        if (outline) {
          contours = keep(merged.project())
            .toPolygons()
            .map((contour) => contour.map((p): [number, number] => [p[0], p[1]]));
        }
      }
      const result: ExportResult = { mesh: concatenate(parts), bounds: unionBounds(boxes), volume, warnings };
      if (outline) result.outline = contours;
      if (faces) result.faces = faces;
      if (uv) result.uv = uv;
      return result;
    }),
  );
}
