// Repairing an imported mesh that is not closed: what has one sensible way to be closed is closed at once, and the
// holes that are left are shown on the plate one by one with what would fill them, to be filled or left. The repaired mesh takes the place of the old
// one in every copy of the object, so that a leg mended once is mended four times. Each step can be undone.
import { plural, tr } from '../../i18n';
import type { ImportNode, SceneNode } from '../../model/types';
import type { Fill, Hole } from '../../geometry/repair';
import type { Repaired } from '../../worker/protocol';
import { geometry } from '../geometry';
import { abortAlignPreview, commit, endWork, fail, getState, notify, replaceState, set, startWork } from './core';

const nodeOf = (id: string): SceneNode | undefined => getState().doc.scene.find((n) => n.id === id);

/** The imported meshes in an object, down through its groups. */
function meshesIn(node: SceneNode): ImportNode[] {
  if (node.type === 'group') return node.children.flatMap(meshesIn);
  return node.type === 'import' && getState().doc.assets[node.asset]?.kind === 'mesh' ? [node] : [];
}

/** The scene with these meshes in place of the ones under their old keys. */
const withMeshes = (scene: SceneNode[], keys: Map<string, string>): SceneNode[] =>
  scene.map((n) => {
    if (n.type === 'group') {
      const children = withMeshes(n.children, keys);
      return children.every((c, i) => c === n.children[i]) ? n : { ...n, children };
    }
    const key = n.type === 'import' ? keys.get(n.asset) : undefined;
    return key ? ({ ...n, asset: key } as SceneNode) : n;
  });

/** Puts repaired meshes in place of what they were, as one step; nothing where they are as they were. */
function put(repaired: Map<string, Repaired>): void {
  const keys = new Map([...repaired].filter(([old, r]) => r.key !== old && !r.sheet).map(([old, r]) => [old, r.key]));
  if (keys.size === 0) return;
  const { doc } = getState();
  const assets = Object.fromEntries([...repaired.values()].filter((r) => !r.sheet).map((r) => [r.key, r.asset]));
  replaceState({ ...getState(), doc: { ...doc, assets: { ...doc.assets, ...assets } } });
  commit(withMeshes(doc.scene, keys));
}

/** Says which objects are closed now. */
const closedNow = (nodes: SceneNode[]): string =>
  nodes.length === 1 ? tr('{name} is a closed mesh now.', { name: nodes[0].name }) : plural(nodes.length, '{n} object is a closed mesh now.', '{n} objects are closed meshes now.');

/** Repairs the meshes of these objects as one step, then shows what holes are left in the first that has any. */
export async function repairObjects(ids: string[]): Promise<void> {
  if (getState().busy) return;
  abortAlignPreview();
  const nodes = ids.flatMap((id) => nodeOf(id) ?? []);
  const meshes = new Set(nodes.flatMap(meshesIn).map((n) => n.asset));
  if (meshes.size === 0) return;
  const { scene } = getState().doc;
  const done = new Map<string, Repaired>();
  startWork(tr('Repairing the mesh…'));
  try {
    const worker = await geometry.prepare(nodes, getState().doc.assets);
    for (const key of meshes) done.set(key, await worker.repair(key, 'safe'));
  } catch (e) {
    return fail(e);
  } finally {
    endWork();
  }
  // What was repaired is no longer what is there.
  if (getState().doc.scene !== scene) return;
  const whole = (n: SceneNode) => meshesIn(n).every((m) => done.get(m.asset)!.closed && !done.get(m.asset)!.sheet);
  const closed = nodes.filter(whole);
  const sheet = nodes.find((n) => meshesIn(n).some((m) => done.get(m.asset)!.sheet));
  // Holes are shown on an object by itself: in a group they are its parts', which are repaired inside it.
  const wide = nodes.filter((n) => meshesIn(n).some((m) => done.get(m.asset)!.left > 0));
  const beyond = nodes.find((n) => !whole(n) && n !== sheet && !wide.includes(n));
  put(done);
  const alone = wide.filter((n) => n.type === 'import').map((n) => n.id);
  if (alone.length) startFilling(alone);
  if (sheet) notify(tr('{name} is a sheet with no inside, so it cannot be made a closed mesh.', { name: sheet.name }), 'error');
  else if (beyond) notify(tr('{name} is too damaged to be closed.', { name: beyond.name }), 'error');
  else if (wide.length && !alone.length) notify(tr('{name} has parts with holes left. Open the group and repair them there.', { name: wide[0].name }));
  // Said of those that are done even while the rest is shown.
  else if (closed.length) notify(alone.length ? `${closedNow(closed)} ${plural(alone.length, '{n} object has a wide hole to decide on.', '{n} objects have wide holes to decide on.')}` : closedNow(closed), 'ok');
}

function startFilling([node, ...rest]: string[]): void {
  set({ repairing: { node, rest, key: '', holes: null, at: 0 }, aligning: null, measuring: null, placing: null, edging: null, selection: [node] });
}

export function stopFilling(): void {
  if (getState().repairing) set({ repairing: null });
}

/** Goes on to the next object that still has holes: a copy of this one was gone through along with it. */
function nextObject(): void {
  const { repairing } = getState();
  if (!repairing) return;
  const assetOf = (id: string) => (nodeOf(id) as ImportNode | undefined)?.asset;
  const next = repairing.rest.filter((id) => assetOf(id) && assetOf(id) !== assetOf(repairing.node));
  if (next.length) startFilling(next);
  else stopFilling();
}

/** Finds the holes left in the object as it stands; called whenever the design changes. */
export async function findHoles(): Promise<void> {
  const { repairing } = getState();
  if (!repairing) return;
  const node = nodeOf(repairing.node);
  if (node?.type !== 'import') return stopFilling();
  const key = `${node.asset}|${node.size.join('x')}`;
  if (key === repairing.key) return;
  set({ repairing: { ...repairing, key, holes: null } });
  let holes: Hole[] = [];
  try {
    const worker = await geometry.prepare([node], getState().doc.assets);
    holes = await worker.openHoles(node);
  } catch (e) {
    fail(e);
  }
  const now = getState().repairing;
  if (now?.key !== key) return;
  // The holes that are left keep their order, so the one after a hole that was filled has its number now.
  if (now.at < holes.length) set({ repairing: { ...now, holes } });
  else nextObject();
}

/** Asks about this hole. */
export function showHole(at: number): void {
  const { repairing } = getState();
  if (repairing?.holes?.[at]) set({ repairing: { ...repairing, at } });
}

/** Leaves the hole asked about as it is, or every one of this object, and goes on. */
export function leaveHole(all = false): void {
  const { repairing, busy } = getState();
  if (busy || !repairing?.holes) return;
  if (!all && repairing.at + 1 < repairing.holes.length) showHole(repairing.at + 1);
  else nextObject();
}

/** Fills the hole asked about, or every one of this object. */
export async function fillHole(all = false): Promise<void> {
  const { repairing, busy } = getState();
  const node = repairing && nodeOf(repairing.node);
  if (busy || !repairing?.holes || node?.type !== 'import') return;
  const fill: Fill = all ? 'all' : [repairing.at];
  const { scene } = getState().doc;
  let repaired: Repaired;
  startWork(tr('Repairing the mesh…'));
  try {
    const worker = await geometry.prepare([node], getState().doc.assets);
    repaired = await worker.repair(node.asset, fill);
  } catch (e) {
    return fail(e);
  } finally {
    endWork();
  }
  if (getState().doc.scene !== scene) return;
  if (repaired.sheet) return notify(tr('{name} is a sheet with no inside, so it cannot be made a closed mesh.', { name: node.name }), 'error');
  const copies = scene.filter((n) => n.type === 'import' && n.asset === node.asset);
  put(new Map([[node.asset, repaired]]));
  if (repaired.closed) notify(closedNow(copies), 'ok');
  else if (!repaired.left) notify(tr('{name} is too damaged to be closed.', { name: node.name }), 'error');
}
