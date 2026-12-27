// What the phone's viewer does (see src/viewing.ts): the projects on the Drive and on the phone as one
// list, a design or a model opened to look at, and objects hidden or scaled for as long as it is open.
// A project is only ever read: the copy kept on the phone is replaced by a newer one from the Drive, and
// nothing the viewer does to a design is written, here or there.
import { APP_NAME } from '../../appInfo';
import { asError } from '../../errors';
import { tr } from '../../i18n';
import { emptyDoc, isUntitled, NewerVersion, parseDoc, parseDocWithout } from '../../model/file';
import { scaledScene } from '../../model/scale';
import type { Scaling } from '../../model/scale';
import type { Doc } from '../../model/types';
import * as platform from '../../platform';
import type { PickedFile } from '../../platform';
import type { RemoteFile } from '../../sync/engine';
import { fetchPreview, fetchProject, forgetProject, initSync, linkAccount, unlinkAccount } from '../../sync/sync';
import { geometry } from '../geometry';
import { openProjectStore, projectStore } from '../projects';
import type { ProjectInfo } from '../projects';
import { fail, getState, notify, set } from './core';
import { importModel, receiveFiles } from './importing';
import { adopt, baseName, listProjects } from './project';

/** A project as the phone lists it: kept here, on the Drive, or both. */
export interface PhoneProject {
  /** The same for the copy here and the one on the Drive. */
  id: string;
  name: string;
  modified: number;
  thumb: string | null;
  /** The copy kept on this phone, to be had with no connection. */
  key: string | null;
  /** The file on the Drive, where the copy here is missing or older. */
  fetch: RemoteFile | null;
}

/** The projects here and those on the Drive as one list, the last saved first. */
export function joinProjects(here: ProjectInfo[], there: RemoteFile[]): PhoneProject[] {
  const remotes = new Map<string, RemoteFile>();
  for (const file of there) if (file.projectId && !remotes.has(file.projectId)) remotes.set(file.projectId, file);
  const out: PhoneProject[] = here.map((info) => {
    const file = info.id ? remotes.get(info.id) : undefined;
    if (info.id) remotes.delete(info.id);
    const newer = file !== undefined && (file.revision === null || file.revision !== info.revision);
    return { id: info.id ?? info.key, name: newer ? stem(file.name) : info.name, modified: newer ? file.modified : info.modified, thumb: info.thumb, key: info.key, fetch: newer ? file : null };
  });
  for (const [id, file] of remotes) out.push({ id, name: stem(file.name), modified: file.modified, thumb: null, key: null, fetch: file });
  return out.sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
}

const stem = (fileName: string): string => baseName(fileName);

/** Opens the place projects are kept in, looks at the Drive, and opens what the app was started with. */
export async function startViewer(): Promise<void> {
  try {
    const { fixed, defaultDir } = await openProjectStore(null);
    set({ storage: { location: projectStore().location, fixed, defaultDir } });
    const nothing = (): void => {};
    void initSync({ device: getState().prefs.device, readOnly: true, flush: async () => {}, changed: nothing, partsChanged: nothing, notice: (text) => notify(text, 'error') });
    const opened = await platform.startupFiles();
    if (opened.length) await viewFiles(await Promise.all(opened.map((p) => platform.readPath(p))));
  } catch (e) {
    fail(e);
  }
}

export const listPhoneProjects = async (there: RemoteFile[]): Promise<PhoneProject[]> => joinProjects(await listProjects(), there);

/** The previews of the projects on the Drive, by the save each is of: a list drawn again asks for none twice. */
const previews = new Map<string, Promise<string | null>>();
/** How many previews are fetched at once. */
const AT_ONCE = 4;
let fetching = 0;
const waiting: (() => void)[] = [];

/** The preview of a project that is not here, or is older here; null when there is none to be had. */
export function previewOf(file: RemoteFile): Promise<string | null> {
  const save = `${file.id} ${file.revision ?? file.modified}`;
  const known = previews.get(save);
  if (known) return known;
  const asked = (async () => {
    if (fetching >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
    else fetching++;
    try {
      return await fetchPreview(file);
    } catch {
      // A card without its preview is still a card; asked for again the next time the list is drawn.
      previews.delete(save);
      return null;
    } finally {
      // The place goes to the next in line, or is free again.
      const next = waiting.shift();
      if (next) next();
      else fetching--;
    }
  })();
  previews.set(save, asked);
  return asked;
}

/** Which opening was asked for last: one that took longer to come down does not take the screen from it. */
let asked = 0;

/** Opens a project to look at, fetching it from the Drive first when what is here is missing or older. */
export async function viewProject(item: PhoneProject): Promise<void> {
  const mine = ++asked;
  try {
    const store = projectStore();
    let key = item.key;
    if (item.fetch) {
      try {
        const text = await fetchProject(item.fetch);
        if (key) await store.keep?.(key, true);
        key = await store.write(key, item.name, text);
      } catch (e) {
        if (!key) throw e;
        if (mine === asked) notify(tr('Showing the copy on this phone. {reason}', { reason: asError(e).message }));
      }
    }
    const text = await store.read(key!);
    if (mine === asked) show(read(text), key);
  } catch (e) {
    if (mine === asked) fail(e);
  }
}

/** A design's text as it can be shown here: one from a newer version without what this one does not know, since nothing is written back. */
function read(text: string): Doc {
  try {
    return parseDoc(text);
  } catch (e) {
    if (!(e instanceof NewerVersion)) throw e;
    const { doc, left } = parseDocWithout(text);
    if (left) notify(tr('Saved by a newer version of {app}: some of it is not shown. Update the app to see it all.', { app: APP_NAME }));
    return doc;
  }
}

function show(doc: Doc, key: string | null): void {
  adopt(doc, key);
  set({ browsing: false, measuring: null });
}

/** A design file from outside, shown as it is and not kept. */
export function viewDesign(file: PickedFile): void {
  const doc = read(new TextDecoder().decode(file.bytes));
  show(isUntitled(doc.name) ? { ...doc, name: baseName(file.name) } : doc, null);
}

/** Files from outside, on a plate of their own. With nothing in them to show, what was open stays. */
export async function viewFiles(files: PickedFile[]): Promise<void> {
  asked++;
  await onEmptyPlate(baseName(files[0]?.name ?? ''), () => receiveFiles(files));
}

export async function pickToView(): Promise<void> {
  asked++;
  await onEmptyPlate('', importModel);
}

async function onEmptyPlate(name: string, bring: () => Promise<void>): Promise<void> {
  const { doc, projectKey, scaling, browsing } = getState();
  const plate = { ...emptyDoc(), ...(name ? { name } : {}) };
  adopt(plate, null);
  await bring();
  const now = getState();
  if (now.doc.scene.length === 0) {
    if (now.doc.id !== plate.id) return;
    adopt(doc, projectKey);
    return set({ scaling, browsing });
  }
  if (now.doc.id !== plate.id) return;
  // A model picked by hand names the plate it stands on.
  const named = isUntitled(now.doc.name) ? { ...now.doc, name: now.doc.scene[0].name } : now.doc;
  // Framed again: the plate was framed while there was nothing on it.
  set({ doc: named, selection: [], browsing: false, measuring: null, epoch: now.epoch + 1 });
}

/** Takes the copy of a project off this phone; the one on the Drive stays. */
export async function removeFromPhone(item: PhoneProject, onDrive: boolean): Promise<boolean> {
  if (!item.key) return false;
  const text = onDrive ? tr('Remove "{name}" from this phone? It stays in your Google Drive.', { name: item.name }) : tr('Remove "{name}" from this phone? It is not in your Google Drive, and this cannot be undone.', { name: item.name });
  if (!(await platform.confirm(text, { title: APP_NAME, okLabel: tr('Remove'), cancelLabel: tr('Keep') }))) return false;
  try {
    // Forgotten by sync first: a project synced before and gone from here would otherwise read as deleted.
    await forgetProject(item.id);
    await projectStore().remove(item.key);
    if (getState().projectKey === item.key) adopt(emptyDoc(), null);
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

export async function linkDriveToView(): Promise<void> {
  try {
    await linkAccount();
  } catch (e) {
    fail(e);
  }
}

export async function unlinkDriveFromViewer(): Promise<void> {
  const go = await platform.confirm(tr('Unlink Google Drive? The projects you opened stay on this phone.'), { title: APP_NAME, okLabel: tr('Unlink'), cancelLabel: tr('Keep linked') });
  if (!go) return;
  await unlinkAccount().catch(fail);
}

// --- looking at a design ----------------------------------------------------------

/** Takes the selected objects out of the view until `showAll`. */
export function hideSelected(): void {
  const { doc, selection } = getState();
  if (selection.length) set({ doc: { ...doc, scene: doc.scene.map((n) => (selection.includes(n.id) ? { ...n, hidden: true } : n)) }, selection: [] });
}

export const hasUnseen = (): boolean => getState().doc.scene.some((n) => n.hidden || n.ghost);

/** Brings every hidden and ghosted object back. */
export function showAll(): void {
  const { doc } = getState();
  set({ doc: { ...doc, scene: doc.scene.map((n) => (n.hidden || n.ghost ? { ...n, hidden: undefined, ghost: undefined } : n)) } });
}

const MIN_SCALE = 0.001;
const MAX_SCALE = 1000;

/** Scales one object, or with null the whole design, to `factor` times what was opened. */
export function setScale(id: string | null, factor: number): void {
  if (!(factor > 0)) return;
  const k = Math.min(MAX_SCALE, Math.max(MIN_SCALE, factor));
  const { doc, scaling } = getState();
  const from: Scaling = scaling ?? { base: doc.scene, whole: 1, each: {} };
  const next: Scaling = id === null ? { ...from, whole: k } : { ...from, each: { ...from.each, [id]: k } };
  // What was hidden or ghosted since stays so.
  const now = new Map(doc.scene.map((n) => [n.id, n]));
  const scene = scaledScene(next, (n) => geometry.bounds(n)).map((n) => ({ ...n, hidden: now.get(n.id)?.hidden, ghost: now.get(n.id)?.ghost }));
  set({ doc: { ...doc, scene }, scaling: next });
}
