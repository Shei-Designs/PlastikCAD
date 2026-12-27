// The phone's viewer: one list of what is here and on the Drive, designs opened and scaled, and nothing of
// it ever written over a project or sent to the Drive.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDoc, parseDoc, serializeDoc } from '../model/file';
import { boxBounds } from '../model/math';
import { makeShape, newId } from '../model/ops';
import type { Doc, SceneNode } from '../model/types';
import type { RemoteFile } from '../sync/engine';
import { setViewing } from '../viewing';

vi.mock('./geometry', () => ({ geometry: { bounds: (node: SceneNode) => boxBounds(node), ready: async () => {}, forgetAssets: () => {}, cancel: () => {} } }));
vi.mock('../platform', () => ({ confirm: async () => true, startupFiles: async () => [], isAndroid: () => false, isApp: () => false, hasKeychain: () => false }));

/** What the pretend Drive gives for a file; a function so that a test can make it fail. */
let fetched: (file: RemoteFile) => Promise<string>;
let preview: (file: RemoteFile) => Promise<string | null>;
const forgotten: string[] = [];
vi.mock('../sync/sync', () => ({
  initSync: async () => {},
  requestSync: () => {
    throw new Error('the viewer asked for a sync');
  },
  fetchProject: (file: RemoteFile) => fetched(file),
  fetchPreview: (file: RemoteFile) => preview(file),
  forgetProject: async (id: string) => void forgotten.push(id),
}));

const store = await import('./store');
const { joinProjects } = await import('./store/viewing');
const projects = await import('./projects');
let kept: InstanceType<typeof projects.MemoryProjects>;

const design = (id: string, name: string, revision: string): Doc => ({ ...emptyDoc(), id, name, revision, scene: [{ ...makeShape('box'), id: 'a', pos: [0, 0, 10], size: [20, 20, 20] }] });
const file = (doc: Doc, modified = 5): RemoteFile => ({ id: `drive-${doc.id}`, name: `${doc.name}.plastikcad`, projectId: doc.id, revision: doc.revision ?? null, modified });
const listed = (there: RemoteFile[] = []) => store.listPhoneProjects(there);

beforeEach(() => {
  setViewing(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  kept = new projects.MemoryProjects();
  projects.setProjectStore(kept);
  fetched = async () => Promise.reject(new Error('no connection'));
  forgotten.length = 0;
});
afterEach(() => {
  setViewing(false);
  vi.useRealTimers();
});

describe('the list', () => {
  it('has a project once, to be fetched when it is not here or older here', () => {
    const info = (id: string, revision: string) => ({ key: `k-${id}`, id, name: id, revision, modified: 1, size: 1, thumb: null });
    const list = joinProjects([info('same', 'rev00001'), info('old', 'rev00001'), info('own', 'rev00001')], [file(design('same', 'same', 'rev00001')), file(design('old', 'Renamed', 'rev00002'), 9), file(design('new', 'new', 'rev00001'), 7)]);
    expect(list.map((p) => [p.id, p.name, p.key, p.fetch?.id ?? null])).toEqual([
      ['old', 'Renamed', 'k-old', 'drive-old'],
      ['new', 'new', null, 'drive-new'],
      ['own', 'own', 'k-own', null],
      ['same', 'same', 'k-same', null],
    ]);
  });
});

describe('previews', () => {
  it('are fetched once for a save, a few at a time, and again after a failure', async () => {
    const files = Array.from({ length: 10 }, (_, i) => file(design(`shown${i}`, `P${i}`, 'rev00001')));
    const asked: string[] = [];
    let [now, most] = [0, 0];
    preview = async (f) => {
      asked.push(f.id);
      most = Math.max(most, ++now);
      await Promise.resolve();
      now--;
      if (f.id === 'drive-shown3' && asked.length <= 10) throw new Error('no connection');
      return `thumb of ${f.id}`;
    };
    const first = await Promise.all(files.map((f) => store.previewOf(f)));
    expect(first.map((t, i) => (i === 3 ? t === null : t === `thumb of ${files[i].id}`))).toEqual(files.map(() => true));
    expect(most).toBe(4);
    expect(await store.previewOf(files[0])).toBe('thumb of drive-shown0');
    expect(asked).toHaveLength(10);
    expect(await store.previewOf(files[3])).toBe('thumb of drive-shown3');
    // A newer save has a preview of its own.
    await store.previewOf({ ...files[0], revision: 'rev00002' });
    expect(asked).toHaveLength(12);
  });
});

describe('opening', () => {
  it('keeps what it fetched, and opens it with no connection the next time', async () => {
    const doc = design('project1', 'Bracket', 'rev00001');
    fetched = async () => serializeDoc(doc);
    await store.viewProject((await listed([file(doc)]))[0]);
    expect(store.getState()).toMatchObject({ browsing: false, doc: { name: 'Bracket' } });
    expect(kept.records.size).toBe(1);
    fetched = async () => Promise.reject(new Error('fetched again'));
    const [again] = await listed([file(doc)]);
    expect(again.fetch).toBeNull();
    await store.viewProject(again);
    expect(store.getState().notice?.text ?? '').not.toContain('fetched again');
  });

  it('shows the copy here when a newer one cannot be had', async () => {
    const doc = design('project1', 'Bracket', 'rev00001');
    await kept.write(null, doc.name, serializeDoc(doc));
    await store.viewProject((await listed([file({ ...doc, revision: 'rev00002' })]))[0]);
    expect(store.getState().doc.id).toBe('project1');
    expect(store.getState().notice?.text).toBe('Showing the copy on this phone. no connection');
  });

  it('gives the screen to the project asked for last', async () => {
    const [slow, quick] = [design('slow0001', 'Slow', 'rev00001'), design('quick001', 'Quick', 'rev00001')];
    let arrive = (_: string): void => {};
    fetched = (f) => (f.projectId === 'slow0001' ? new Promise((done) => (arrive = done)) : Promise.resolve(serializeDoc(quick)));
    const list = await listed([file(slow), file(quick)]);
    const first = store.viewProject(list.find((p) => p.id === 'slow0001')!);
    await store.viewProject(list.find((p) => p.id === 'quick001')!);
    arrive(serializeDoc(slow));
    await first;
    expect(store.getState().doc.id).toBe('quick001');
  });

  it('shows a design file without keeping it', async () => {
    await store.viewFiles([{ name: 'Lid.plastikcad', path: null, bytes: new TextEncoder().encode(serializeDoc({ ...design('x', 'Lid', 'rev00001') })) }]);
    expect(store.getState()).toMatchObject({ browsing: false, projectKey: null, doc: { name: 'Lid' } });
    expect(kept.records.size).toBe(0);
  });
});

describe('what is done to a design', () => {
  it('is never written, whatever asks for a save', async () => {
    const doc = design('project1', 'Bracket', 'rev00001');
    const key = await kept.write(null, doc.name, serializeDoc(doc));
    const before = await kept.read(key);
    await store.viewProject((await listed())[0]);
    store.setScale('a', 2);
    store.select(['a']);
    store.ghostSelected();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await store.saveProject(true)).toBe(true);
    expect(await kept.read(key)).toBe(before);
    // Opened again, it is as it was saved.
    await store.viewProject((await listed())[0]);
    expect(store.getState()).toMatchObject({ scaling: null, doc: { scene: parseDoc(before).scene } });
  });

  it('scales from what was opened, so that going back is exact', async () => {
    const doc = design('project1', 'Bracket', 'rev00001');
    await kept.write(null, doc.name, serializeDoc(doc));
    await store.viewProject((await listed())[0]);
    const scene = () => store.getState().doc.scene[0];
    for (const k of [0.3, 7, 1 / 3]) store.setScale('a', k);
    store.setScale(null, 2);
    expect(scene().size[0]).toBeCloseTo(40 / 3);
    store.select(['a']);
    store.hideSelected();
    store.setScale('a', 1);
    store.setScale(null, 1);
    expect(scene()).toMatchObject({ size: [20, 20, 20], pos: [0, 0, 10], hidden: true });
    store.showAll();
    expect(store.hasUnseen()).toBe(false);
  });
});

it('removes the copy here, and has sync forget it so that it is not deleted elsewhere', async () => {
  const doc = design('project1', newId(), 'rev00001');
  await kept.write(null, doc.name, serializeDoc(doc));
  const [item] = await listed();
  expect(await store.removeFromPhone(item, true)).toBe(true);
  expect(kept.records.size).toBe(0);
  expect(kept.trash.size).toBe(0);
  expect(forgotten).toEqual(['project1']);
});
