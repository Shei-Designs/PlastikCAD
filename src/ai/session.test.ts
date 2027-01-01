// The conversation from the request to the changed design, with a model that says what it is told to and the real
// commands behind it.
import { beforeAll, expect, it } from 'vitest';
import { initKernel } from '../geometry/kernel';
import { MODELS } from './providers';
import type { Chat, Turn } from './providers';
import { MOST_TURNS, converse, joined } from './session';
import { work } from './work';

beforeAll(async () => void (await initKernel()));

const usage = { input: 1, cached: 0, written: 0, output: 1 };
const says = (text: string, fault?: string): Turn => ({ text, calls: [], usage, ...(fault ? { fault } : {}) });
const gives = (name: string, args: Record<string, unknown>): Turn => ({ text: '', calls: [{ id: 'c', name, args }], usage });
const box = (name: string): Turn => gives('add_shape', { shape: 'box', size: [20, 20, 20], name });

/** A model that gives `turns` in order, and what it was sent for each. */
function scripted(turns: Turn[]): { chat: Chat; heard: unknown[]; pictures: (string | undefined)[] } {
  const heard: unknown[] = [];
  const pictures: (string | undefined)[] = [];
  const next = (what: unknown, picture?: string): Promise<Turn> => {
    heard.push(what);
    pictures.push(picture);
    return Promise.resolve(turns.length > 1 ? turns.shift()! : turns[0]);
  };
  return { chat: { ask: next, answer: (results) => next(results) }, heard, pictures };
}
const base = { model: MODELS[0], work, scene: [], selection: [], prompt: 'A cube', ask: () => Promise.resolve(null) };

it('runs the commands, has the model look its work over, and ends with its words', async () => {
  const { chat, heard, pictures } = scripted([box('Cube'), says('Made.'), says('A cube of 20 mm.')]);
  const done = await converse({ ...base, chat, language: 'French' });
  expect(done.scene.map((n) => n.name)).toEqual(['Cube']);
  expect(done).toMatchObject({ reply: 'A cube of 20 mm.', turns: 3, reviews: [{ changed: false }] });
  expect(heard[0]).toContain('Write to the user in French');
  expect(heard[2]).toContain('Review by the app');
  // The picture is a PNG.
  expect(atob(pictures[2]!).slice(1, 4)).toBe('PNG');
});

it('reviews again what a review changed, twice at most', async () => {
  const { chat } = scripted([box('A'), says('1'), box('B'), says('2'), box('C'), says('3'), says('never')]);
  const done = await converse({ ...base, chat });
  expect(done.reviews.map((r) => r.changed)).toEqual([true, true]);
  expect(done.scene).toHaveLength(3);
  expect(done.reply).toBe('3');
});

it('sends no picture to a model that takes none', async () => {
  const { chat, pictures } = scripted([box('A'), says('ok')]);
  await converse({ ...base, model: MODELS.find((m) => m.blind)!, chat });
  expect(pictures.every((p) => p === undefined)).toBe(true);
});

it('puts a question to the user and hands the answer on', async () => {
  const asked: unknown[] = [];
  const { chat, heard } = scripted([gives('ask_user', { question: 'Which phone?', options: ['Pixel', 'Other'] }), says('Fine.')]);
  const done = await converse({ ...base, chat, ask: (q) => (asked.push(q), Promise.resolve('Pixel')) });
  expect(asked).toEqual([{ text: 'Which phone?', options: ['Pixel', 'Other'] }]);
  expect(JSON.stringify(heard[1])).toContain('"answer":"Pixel"');
  expect(done.asked).toEqual(['Which phone?']);
});

it('takes a question in plain words for one, and ends when nobody answers', async () => {
  const { chat, heard } = scripted([says('How wide?'), says('Fine.')]);
  expect((await converse({ ...base, chat })).reply).toBe('How wide?');
  expect(heard).toHaveLength(1);
});

it('leaves the design it was given alone, and refuses a command there is none of', async () => {
  const { scene } = await converse({ ...base, chat: scripted([box('Cube'), says('ok')]).chat });
  const before = JSON.stringify(scene);
  const done = await converse({ ...base, scene, chat: scripted([gives('format_disk', {}), gives('delete', { ids: [scene[0].id] }), says('ok')]).chat });
  expect(done.commands[0].ok).toBe(false);
  expect(JSON.stringify(scene)).toBe(before);
});

it('stops a model that goes round in circles, and one that is cut off', async () => {
  const round = await converse({ ...base, chat: scripted([gives('look', {})]).chat });
  expect(round).toMatchObject({ fault: 'turns', turns: MOST_TURNS });
  expect((await converse({ ...base, chat: scripted([says('', 'max_tokens')]).chat })).fault).toBe('max_tokens');
});

it('with objects selected, sends and changes those alone', async () => {
  const { scene } = await converse({ ...base, chat: scripted([box('Secret'), box('Mine'), box('Hidden'), says('ok')]).chat });
  const [secret, mine, hidden] = scene;
  const { chat, heard } = scripted([gives('change', { ids: [mine.id], size: [9, 9, 9] }), gives('remove', { ids: [secret.id] }), gives('find', { name: 'e' }), box('Hidden'), says('ok')]);
  const done = await converse({ ...base, scene, selection: [mine.id], chat });
  expect(heard[0]).toContain('The objects selected (2 more in the design are not shown, and no command finds them)');
  expect(JSON.stringify(heard)).not.toMatch(/Secret|"Hidden"[^]*"Hidden 2"/);
  expect(JSON.stringify(heard[0])).not.toContain(hidden.id);
  expect(done.commands.map((c) => c.ok)).toEqual([true, false, true, true]);
  // The others are the very same, each in its place, and a new one gets a name of its own.
  expect(done.scene[0]).toBe(secret);
  expect(done.scene[2]).toBe(hidden);
  expect(done.scene.map((n) => n.name)).toEqual(['Secret', 'Mine', 'Hidden', 'Hidden 2']);
  expect(done.scene[1].size).toEqual([9, 9, 9]);
  expect(joined(scene, new Set([mine.id]), [])).toEqual([secret, hidden]);
  const group = { ...mine, id: 'group', name: 'Group' };
  expect(joined(scene, new Set([mine.id]), [group])).toEqual([secret, group, hidden]);
});

it('hands a picture on that a command shows', async () => {
  const { scene } = await converse({ ...base, chat: scripted([box('Cube'), says('ok')]).chat });
  const { chat, heard } = scripted([gives('view', { at: [10, 10, 20], size: 5 }), says('I see.')]);
  await converse({ ...base, scene, chat });
  const [{ picture }] = heard[1] as { picture: string }[];
  expect(atob(picture).slice(1, 4)).toBe('PNG');
});
