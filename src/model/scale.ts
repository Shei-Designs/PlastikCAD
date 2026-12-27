// Objects made larger or smaller as a whole, as the phone's viewer does before an export: every length of
// an object by the same factor, the ones a resize in the editor leaves alone (the radius of a corner, a
// rounded edge) as well, so that what comes out has the very same shape.
import { clampParams, shapeDef } from '../geometry/shapes';
import { unionBounds } from './math';
import type { Bounds } from './math';
import type { Scene, SceneNode, Vec3 } from './types';

/** How the design on show is scaled: from the objects as they were opened, all together and each on its own. */
export interface Scaling {
  base: Scene;
  whole: number;
  each: Readonly<Record<string, number>>;
}

const times = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k];

/** An object `k` times as large about its own center. */
export function scaledNode(node: SceneNode, k: number): SceneNode {
  if (k === 1) return node;
  const size = times(node.size, k);
  const next = { ...node, size };
  if (node.edges) next.edges = node.edges.map((set) => ({ ...set, size: set.size * k }));
  if (node.texture) next.texture = { ...node.texture, scale: node.texture.scale * k };
  if (next.type !== 'shape') return next;
  const params = { ...next.params };
  for (const p of shapeDef(next.shape).params) if (p.unit === 'mm') params[p.key] = (params[p.key] ?? p.default) * k;
  return { ...next, params: clampParams({ shape: next.shape, params, size }) };
}

/** The factor an object is at, by its own scale and the design's. */
export const factorOf = (scaling: Scaling | null, id: string): number => (scaling ? scaling.whole * (scaling.each[id] ?? 1) : 1);

/**
 * The objects at the scale asked for. The design grows from the middle of its foot, so that it keeps its
 * place on the plate and its objects their places in it; an object scaled on its own grows from the
 * middle of its own foot.
 */
export function scaledScene({ base, whole, each }: Scaling, boundsOf: (node: SceneNode) => Bounds): Scene {
  if (base.length === 0) return base;
  const box = unionBounds(base.map(boundsOf));
  const foot: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.min[2]];
  return base.map((node) => {
    const pos = node.pos.map((v, i) => foot[i] + (v - foot[i]) * whole) as Vec3;
    const placed: SceneNode = { ...scaledNode(node, whole), pos };
    const own = each[node.id] ?? 1;
    if (own === 1) return whole === 1 ? node : placed;
    const grown = scaledNode(placed, own);
    const lift = boundsOf(placed).min[2] - boundsOf(grown).min[2];
    return { ...grown, pos: [pos[0], pos[1], pos[2] + lift] };
  });
}
