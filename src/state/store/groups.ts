// Grouping and ungrouping, and editing inside a group: its layers taken
// apart to reach one part and put back together afterwards.
import { apply, boundsCenter, boundsSize, contentMatrix, contentScale, edgesInNode, edgesInParent, originOf, sub, withOrigin } from '../../model/math';
import { dissolve, frameAlong, holeGroup, layerMembers, makeGroup, nodeAt, solidsOf, ungroup, uniqueName } from '../../model/ops';
import type { GroupOver } from '../../model/ops';
import type { GroupNode, Scene, SceneNode } from '../../model/types';
import { tr } from '../../i18n';
import { withUngrouped } from '../../robot/model';
import { geometry } from '../geometry';
import { abortAlignPreview, commit, endWork, fail, getState, notify, replaceState, set, startWork } from './core';
import { selectedNodes } from './editing';

/** Measure and build a group of the given members (their hole flags as they are to be inside it); null if nothing solid would be left. */
export async function buildGroup(members: SceneNode[], hole: boolean, name: string, over: GroupOver = {}): Promise<GroupNode | null> {
  const worker = await geometry.prepare(members, getState().doc.assets);
  const bounds = await worker.measure(members, over.overlap);
  return bounds ? makeGroup(members, bounds, name, { ...over, hole }) : null;
}

/** Group the selection; with `overlap`, into what its solids share. */
export async function groupSelected(overlap = false): Promise<void> {
  abortAlignPreview();
  const nodes = selectedNodes();
  if (nodes.length < 2) return;
  if (nodes.some((n) => n.locked)) return notify(tr('Unlock the selected objects before grouping them.'), 'error');
  startWork(tr('Grouping…'));
  try {
    const { members, hole } = holeGroup(nodes);
    if (overlap && solidsOf(members).length < 2) return notify(tr('Select at least two solids to intersect.'), 'error');
    const group = await buildGroup(members, hole, uniqueName(getState().doc.scene, overlap ? tr('Intersection') : tr('Group')), overlap ? { overlap } : {});
    if (!group) return notify(nothingLeft(overlap), 'error');
    // The scene may have moved on while the worker was measuring.
    const ids = new Set(nodes.map((n) => n.id));
    if (!nodes.every((n) => getState().doc.scene.includes(n))) return;
    commit([...getState().doc.scene.filter((n) => !ids.has(n.id)), group], { selection: [group.id] });
  } catch (e) {
    fail(e);
  } finally {
    endWork();
  }
}

const nothingLeft = (overlap: boolean): string => (overlap ? tr('Nothing would be left: the objects do not overlap.') : tr('Nothing would be left: the holes remove everything.'));

/** Have a group merge its solids, or keep only what they share. What it holds stays where it is in the design. */
export async function setOverlap(id: string, overlap: boolean): Promise<void> {
  abortAlignPreview();
  const group = getState().doc.scene.find((n) => n.id === id);
  if (group?.type !== 'group' || group.locked || Boolean(group.overlap) === overlap) return;
  startWork(tr('Grouping…'));
  try {
    const worker = await geometry.prepare(group.children, getState().doc.assets);
    const bounds = await worker.measure(group.children, overlap);
    if (!getState().doc.scene.includes(group)) return;
    if (!bounds) return notify(nothingLeft(overlap), 'error');
    // The group's box is now another one: its center moves there, and its scale, turn and mirroring stay.
    const center = boundsCenter(bounds);
    const natural = boundsSize(bounds);
    const scale = contentScale(group);
    const next: GroupNode = {
      ...group,
      pos: apply(contentMatrix(group), center),
      natural,
      size: [natural[0] * Math.abs(scale[0]), natural[1] * Math.abs(scale[1]), natural[2] * Math.abs(scale[2])],
      children: group.children.map((c) => ({ ...c, pos: sub(c.pos, center) })),
    };
    if (group.edges) next.edges = edgesInNode(next, edgesInParent(group, group.edges));
    const origin = originOf(group);
    if (origin) next.origin = withOrigin(next, origin).origin;
    if (overlap) next.overlap = true;
    else delete next.overlap;
    commit(getState().doc.scene.map((n) => (n === group ? next : n)));
  } catch (e) {
    fail(e);
  } finally {
    endWork();
  }
}

export function ungroupSelected(): void {
  abortAlignPreview();
  const groups = selectedNodes().filter((n) => n.type === 'group' && !n.locked);
  if (groups.length === 0) return;
  const selection = getState().selection.filter((id) => !groups.some((g) => g.id === id));
  const scene: Scene = [];
  // A part comes out under a name of its own: those of a copied group are called what the first one's are.
  const named = getState().doc.scene.filter((n) => !groups.includes(n));
  const parts: { before: SceneNode; after: SceneNode }[] = [];
  for (const node of getState().doc.scene) {
    if (node.type !== 'group' || !groups.includes(node)) {
      scene.push(node);
      continue;
    }
    for (const [i, child] of ungroup(node).entries()) {
      parts.push({ before: node.children[i], after: child });
      // A hole group hands its role down (not to a picture, which is neither); otherwise children keep their own.
      const freed = { ...child, name: uniqueName(named, child.name), ...(node.hole && child.type !== 'picture' ? { hole: true } : {}) };
      named.push(freed);
      scene.push(freed);
      selection.push(freed.id);
    }
  }
  commit(scene, { selection, robot: (robot) => withUngrouped(robot, parts) });
}

// --- editing inside a group --------------------------------------------------------

export function setHighlight(path: string[] | null): void {
  const matrix = path ? frameAlong(getState().doc.scene, path) : null;
  const node = path ? nodeAt(getState().doc.scene, path) : null;
  const highlight = matrix && node ? { matrix, size: node.size } : null;
  if (highlight || getState().highlight) set({ highlight });
}

/**
 * Take the groups along `path` apart so that the part at its end can be
 * changed, remembering how to put them back together (see `finishEditing`).
 */
export function editInside(path: string[]): void {
  if (getState().editing || path.length < 2) return;
  abortAlignPreview();
  const root = getState().doc.scene.find((n) => n.id === path[0]);
  if (root?.type !== 'group') return;
  if (root.locked) return notify(tr('Unlock the object before editing inside it.'), 'error');
  const { scene, layers } = dissolve(getState().doc.scene, path);
  const target = path[path.length - 1];
  replaceState({ ...getState(), editing: { root: root.id, layers, before: getState().doc.scene }, highlight: null, aligning: null, measuring: null, edging: null, repairing: null });
  commit(scene, { selection: scene.some((n) => n.id === target) ? [target] : [] });
}

/** Put the layers back together, innermost first, around whatever is left of their contents. */
export async function finishEditing(): Promise<void> {
  const session = getState().editing;
  if (!session) return;
  startWork(tr('Regrouping…'));
  try {
    let scene = getState().doc.scene;
    const began = scene;
    let outermost: string | null = null;
    for (const layer of [...session.layers].reverse()) {
      // Undo may have put a layer back already; what was deleted meanwhile is simply left out.
      if (scene.some((n) => n.id === layer.id)) {
        outermost = layer.id;
        continue;
      }
      const found = scene.filter((n) => layer.children.includes(n.id));
      if (found.length === 0) continue;
      // A dissolved hole group showed its parts as holes; each takes its own flag back inside it.
      const { members, hole } = layerMembers(layer, found);
      const group = await buildGroup(members, hole, layer.name, layer);
      if (!group) {
        notify(tr('"{name}" could not be put back together: nothing solid is left in it.', { name: layer.name }), 'error');
        continue;
      }
      const at = scene.indexOf(found[0]);
      scene = [...scene.filter((n) => !found.includes(n)).slice(0, at), group, ...scene.filter((n) => !found.includes(n)).slice(at)];
      outermost = group.id;
    }
    // The design moved on while the worker was measuring (another project opened, a sync taken in): what was put
    // together belongs to the design as it was, and is left.
    if (getState().doc.scene !== began || getState().editing !== session) return;
    replaceState({ ...getState(), editing: null });
    commit(scene, { selection: outermost ? [outermost] : [] });
  } catch (e) {
    fail(e);
  } finally {
    endWork();
  }
}

/** Back to how things were before `editInside`. */
export function cancelEditing(): void {
  const session = getState().editing;
  if (!session) return;
  replaceState({ ...getState(), editing: null });
  commit(session.before, { selection: [session.root] });
}
