// Edge mode: rounding and chamfering the edges of one object. What is chosen
// is kept on the object as sets of edges finished alike (see `EdgeSet`); each
// change to them is an edit like any other, so that it shows at once and can
// be undone. A new set is picked from the object as it is, with the edges finished
// so far; one made before is changed on what it was picked from (see `EdgeSet.step`).
import { linesAt } from '../../geometry/edges';
import type { EdgeLine } from '../../geometry/edges';
import { geomKey } from '../../model/geomKey';
import { beforeStep, lastStep, stepOf } from '../../model/math';
import type { EdgeSet, SceneNode } from '../../model/types';
import { geometry } from '../geometry';
import { abortAlignPreview, commit, fail, getState, notify, set } from './core';
import { tr } from '../../i18n';

type Finish = Required<Pick<EdgeSet, 'style' | 'size' | 'smooth'>>;
/** What the next new set starts with: what the last one was given. */
let last: Finish | null = null;
/** 2 mm, or a sixteenth of an inch. */
const firstSize = (): number => (getState().prefs.units === 'in' ? 1.5875 : 2);

const nodeOf = (id: string): SceneNode | undefined => getState().doc.scene.find((n) => n.id === id);
/** What decides where the edges are that a step is picked from: the object's shape as the steps before left it, and its size. */
const linesKey = (node: SceneNode, step: number): string => `${geomKey(beforeStep(node, step))}|${node.size.join('x')}`;

/** Offers the edges of an object to pick: for the set numbered `index`, those it was picked from; for a new one, those the object has now. */
export function startEdging(id: string, index: number | null = null): void {
  abortAlignPreview();
  const node = nodeOf(id);
  if (!node || node.type === 'picture' || node.locked) return;
  const own = index === null ? undefined : node.edges?.[index];
  set({
    edging: { node: id, set: own ? index : null, step: own ? stepOf(own) : lastStep(node) + 1, style: own?.style ?? last?.style ?? 'round', size: own?.size ?? last?.size ?? firstSize(), smooth: own ? own.smooth === true : last?.smooth ?? true, key: '', lines: null },
    aligning: null,
    measuring: null,
    placing: null,
    selection: [id],
  });
  void findEdges();
}

export function stopEdging(): void {
  if (getState().edging) set({ edging: null });
}

/** Finds the edges of the object as it is now, where that is not what they were found for; called whenever the design changes. */
export async function findEdges(): Promise<void> {
  const { edging } = getState();
  if (!edging) return;
  const node = nodeOf(edging.node);
  if (!node || node.locked) return stopEdging();
  // Undo may have taken the set away that was being changed.
  const there = edging.set === null ? undefined : node.edges?.[edging.set];
  const own = there && stepOf(there) === edging.step ? there : undefined;
  const index = own ? edging.set : null;
  const next = { ...edging, set: index, style: own?.style ?? edging.style, size: own?.size ?? edging.size, smooth: own ? own.smooth === true : edging.smooth };
  const key = linesKey(node, edging.step);
  if (key === edging.key) {
    if (next.set !== edging.set || next.style !== edging.style || next.size !== edging.size || next.smooth !== edging.smooth) set({ edging: next });
    return;
  }
  set({ edging: { ...next, key, lines: null } });
  let lines: EdgeLine[] | null = null;
  try {
    const worker = await geometry.prepare([node], getState().doc.assets);
    lines = await worker.edgeLines(node, edging.step);
  } catch (e) {
    fail(e);
  }
  // Another object, or this one changed meanwhile, has asked for its own.
  if (getState().edging?.key !== key) return;
  if (!lines) return stopEdging();
  if (lines.every((l) => l.tight)) {
    notify(tr('This object has no edges to fillet or chamfer.'));
    return stopEdging();
  }
  set({ edging: { ...getState().edging!, lines } });
}

/** The numbers of the lines each set of an object is on, the lines being those of `step`: sets of another step are on none. */
export const linesOfSets = (node: SceneNode, lines: EdgeLine[], step: number): number[][] => (node.edges ?? []).map((s) => (stepOf(s) === step ? linesAt(lines, s.spots, node.size) : []));

/** Where in an object's sets a new one of `step` goes: they are in the order they are made. */
const placeFor = (sets: EdgeSet[], step: number): number => sets.filter((s) => stepOf(s) <= step).length;

/** Puts an object's sets in place of the ones it has; ones with no edge left are dropped, and edge mode keeps to the one numbered `index`. */
function change(node: SceneNode, edges: EdgeSet[], index: number | null, merge?: string): void {
  const kept = edges.filter((s) => s.spots.length > 0);
  const next = { ...node, edges: kept };
  if (kept.length === 0) delete (next as SceneNode).edges;
  const { edging } = getState();
  commit(
    getState().doc.scene.map((n) => (n === node ? next : n)),
    { merge },
  );
  if (edging?.node !== node.id) return;
  const own = index === null ? -1 : kept.indexOf(edges[index]);
  set({ edging: { ...edging, set: own < 0 ? null : own } });
}

/** An edge clicked on the plate: it joins the set being changed, out of any other, or leaves it. */
export function pickEdge(line: number): void {
  const { edging } = getState();
  const node = edging && nodeOf(edging.node);
  if (!node || node.locked || !edging.lines?.[line]) return;
  // One with no room is not offered, though one picked before can be let go of.
  const on = linesOfSets(node, edging.lines, edging.step);
  const sets = node.edges ?? [];
  const had = edging.set !== null && on[edging.set].includes(line);
  if (!had && edging.lines[line].tight) return;
  const edges = sets.map((s, i) => (on[i].includes(line) ? { ...s, spots: s.spots.filter((_, k) => on[i][k] !== line) } : s));
  const index = edging.set ?? placeFor(sets, edging.step);
  if (edging.set === null) edges.splice(index, 0, begun(edging));
  if (!had) edges[index] = { ...edges[index], spots: [...edges[index].spots, edging.lines[line].spot] };
  change(node, edges, index);
}

/** The set the first edge picked makes. */
const begun = ({ style, size, smooth, step }: Finish & { step: number }): EdgeSet => ({ style, size, ...(smooth ? { smooth } : {}), ...(step ? { step } : {}), spots: [] });

/** Whether every edge with room for a finish belongs to a set already. */
export function allPicked(node: SceneNode, lines: EdgeLine[], step: number): boolean {
  const taken = new Set(linesOfSets(node, lines, step).flat());
  return lines.every((l, i) => l.tight || taken.has(i));
}

/** Picks every edge with room for a finish that is in no other set for the one being changed; with all of them picked, lets go of the ones it has. */
export function pickAllEdges(): void {
  const { edging } = getState();
  const node = edging && nodeOf(edging.node);
  if (!node || node.locked || !edging.lines) return;
  const { lines, step } = edging;
  const edges = [...(node.edges ?? [])];
  const index = edging.set ?? placeFor(edges, step);
  const taken = new Set(linesOfSets(node, lines, step).flat());
  const more = lines.filter((l, i) => !l.tight && !taken.has(i)).map((l) => l.spot);
  if (more.length === 0 && edging.set === null) return;
  if (edging.set === null) edges.splice(index, 0, begun(edging));
  edges[index] = { ...edges[index], spots: more.length ? [...edges[index].spots, ...more] : [] };
  change(node, edges, index);
}

/** Changes how a set is finished; with none being changed yet, what the next one starts with. */
export function setEdges(id: string, index: number | null, patch: Partial<Finish>): void {
  const { edging } = getState();
  const node = nodeOf(id);
  if (!node || node.locked) return;
  const own = index === null ? edging : node.edges?.[index];
  if (!own) return;
  last = { style: patch.style ?? own.style, size: patch.size ?? own.size, smooth: patch.smooth ?? own.smooth === true };
  if (edging?.node === id) set({ edging: { ...edging, ...last } });
  if (index !== null) change(node, node.edges!.map((s, i) => (i === index ? withSmooth({ ...s, ...patch }) : s)), edging?.set ?? null, `edges:${id}:${index}`);
}

/** A set as it is saved: `smooth` is there or not, never false. */
function withSmooth(set: EdgeSet): EdgeSet {
  const { smooth, ...rest } = set;
  return smooth ? { ...rest, smooth } : rest;
}

/** Makes every edge of an object sharp again: the way out where its finish cannot be made. */
export function sharpen(id: string): void {
  const node = nodeOf(id);
  if (node?.edges && !node.locked) change(node, [], null);
}

/** Makes the edges of a set sharp again. */
export function removeEdges(id: string, index: number): void {
  const node = nodeOf(id);
  if (!node?.edges?.[index] || node.locked) return;
  const { edging } = getState();
  const edges = node.edges.map((s, i) => (i === index ? { ...s, spots: [] } : s));
  change(node, edges, edging?.set ?? null);
}
