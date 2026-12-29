// Repairing an imported mesh that is not closed: what has one sensible way to be closed is closed at once, and the
// holes that are left are shown on the plate, to be filled at a click. The repaired mesh takes the place of the old
// one in every copy of the object, so that a leg mended once is mended four times. Each step can be undone.
import { plural, tr } from '../../i18n';
import type { ImportNode, SceneNode } from '../../model/types';
import type { Fill } from '../../geometry/repair';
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
  else if (closed.length) notify(closed.length === 1 ? tr('{name} is a closed mesh now.', { name: closed[0].name }) : plural(closed.length, '{n} object is a closed mesh now.', '{n} objects are closed meshes now.'), 'ok');
}

function startFilling([node, ...rest]: string[]): void {
  set({ repairing: { node, rest, key: '', rims: null }, aligning: null, measuring: null, placing: null, edging: null, selection: [node] });
}

export function stopFilling(): void {
  if (getState().repairing) set({ repairing: null });
}

/** Finds the holes left in the object as it stands; called whenever the design changes. */
export async function findRims(): Promise<void> {
  const { repairing } = getState();
  if (!repairing) return;
  const node = nodeOf(repairing.node);
  if (node?.type !== 'import') return stopFilling();
  const key = `${node.asset}|${node.size.join('x')}`;
  if (key === repairing.key) return;
  set({ repairing: { ...repairing, key, rims: null } });
  let rims: Float32Array[] = [];
  try {
    const worker = await geometry.prepare([node], getState().doc.assets);
    rims = await worker.openRims(node);
  } catch (e) {
    fail(e);
  }
  const now = getState().repairing;
  if (now?.key !== key) return;
  if (rims.length) return set({ repairing: { ...now, rims } });
  // The next that still has holes: a copy of this one has been filled along with it.
  const next = now.rest.filter((id) => (nodeOf(id) as ImportNode | undefined)?.asset !== node.asset);
  if (next.length) startFilling(next);
  else stopFilling();
}

/** Fills one of the holes shown, or all of them. */
export async function fillRim(which: number | 'all'): Promise<void> {
  const { repairing, busy } = getState();
  const node = repairing && nodeOf(repairing.node);
  if (busy || !repairing?.rims || node?.type !== 'import') return;
  const fill: Fill = which === 'all' ? 'all' : [which];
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
  put(new Map([[node.asset, repaired]]));
  if (repaired.closed) notify(tr('{name} is a closed mesh now.', { name: node.name }), 'ok');
  else if (!repaired.left) notify(tr('{name} is too damaged to be closed.', { name: node.name }), 'error');
}
