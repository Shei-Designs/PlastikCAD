// The conversation from the request to the changed design, with a model that says what it is told to and the real
// commands behind it.
import { beforeAll, expect, it } from 'vitest';
import { initKernel } from '../geometry/kernel';
import { MODELS } from './providers';
import type { Chat, Turn } from './providers';
import { Conversation, MOST_TURNS, converse, joined } from './session';
import type { Said } from './session';
import { work } from './work';

beforeAll(async () => void (await initKernel()));

const usage = { input: 1, cached: 0, written: 0, output: 1 };
const says = (text: string, fault?: string): Turn => ({ text, calls: [], usage, ...(fault ? { fault } : {}) });
const gives = (name: string, args: Record<string, unknown>): Turn => ({ text: '', calls: [{ id: 'c', name, args }], usage });
const box = (name: string): Turn => gives('add_shape', { shape: 'box', size: [20, 20, 20], name });

/** A model that gives `turns` in order, and what it was sent for each. */
function scripted(turns: Turn[]): { chat: Chat; heard: unknown[]; pictures: (string | undefined)[]; cuts: number[] } {
  const cuts: number[] = [];
  const heard: unknown[] = [];
  const pictures: (string | undefined)[] = [];
  const next = (what: unknown, picture?: string): Promise<Turn> => {
    heard.push(what);
    pictures.push(picture);
    return Promise.resolve(turns.length > 1 ? turns.shift()! : turns[0]);
  };
  return { chat: { ask: next, answer: (results) => next(results), mark: () => heard.length, cut: (mark) => void cuts.push(mark) }, heard, pictures, cuts };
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

const start = { scene: [], selection: [] };
/** A conversation that has made a cube 'A', in three answers. */
async function begun(turns: Turn[], history?: Said[]) {
  const s = scripted([box('A'), says('1'), says('A box.'), ...turns]);
  const talk = new Conversation({ ...base, chat: s.chat }, history);
  const { scene } = await talk.say({ ...start, prompt: 'A cube' });
  talk.keep();
  return { ...s, talk, scene };
}

it('carries on from what it made when the user replies, with the whole conversation behind it', async () => {
  const { talk, scene, heard, cuts } = await begun([box('B'), says('2'), says('Two boxes.')]);
  const done = await talk.say({ prompt: 'Another one', scene, selection: [], last: 'preview' });
  expect(done.scene.map((n) => n.name)).toEqual(['A', 'B']);
  expect(heard[3]).toContain('replies: Another one');
  // The design is in the conversation already, and the review holds the result against both things asked.
  expect(heard[3]).not.toContain('The design');
  expect(heard[5]).toContain('"A cube", then "Another one"');
  // Nothing of the first is taken back.
  expect(cuts).toEqual([0, 3]);
});

it('takes back a reply that came to nothing, and carries on from before it', async () => {
  const { talk, scene, cuts } = await begun([box('Lost'), says('', 'max_tokens'), box('B'), says('2'), says('Two.')]);
  const reply = { scene, selection: [], last: 'preview' as const };
  expect((await talk.say({ ...reply, prompt: 'Another' })).fault).toBe('max_tokens');
  expect((await talk.say({ ...reply, prompt: 'Another one' })).scene.map((n) => n.name)).toEqual(['A', 'B']);
  expect(cuts).toEqual([0, 3, 3]);
});

it('tells the model anew how the design stands after one that was stopped halfway', async () => {
  const turns = Array.from({ length: MOST_TURNS }, (_, i) => (i ? gives('look', {}) : box('A')));
  const { chat, heard, cuts } = scripted([...turns, says('Fine.')]);
  const talk = new Conversation({ ...base, chat });
  const { fault, scene } = await talk.say({ ...start, prompt: 'A cube' });
  expect(fault).toBe('turns');
  talk.keep();
  await talk.say({ prompt: 'Go on', scene, selection: [], last: 'preview' });
  expect(cuts).toEqual([0, 0]);
  expect(heard[MOST_TURNS]).toContain('The user asked: A cube');
  expect(heard[MOST_TURNS]).toContain('The design as it stands now');
  expect(heard[MOST_TURNS]).toContain('"A"');
});

it('goes on after the user took what it made, and tells it of the design only when that changed since', async () => {
  const { talk, scene, heard } = await begun([says('Ready.'), says('I see.')]);
  // Taken and selected, as the app does: the same objects, so nothing to tell.
  await talk.say({ prompt: 'Is it done?', scene, selection: [scene[0].id], last: 'accepted' });
  talk.keep();
  expect(heard[3]).toContain('The user accepted what you made');
  expect(heard[3]).not.toContain('stand');
  const moved = [{ ...scene[0], position: [50, 0, 10] as [number, number, number] }];
  await talk.say({ prompt: 'And now', scene: moved, selection: [] });
  expect(heard[4]).toContain('The design as it stands now');
  expect(heard[4]).not.toContain('accepted');
});

it('tells the model that what it made was discarded, and how the design is without it', async () => {
  const { talk, heard } = await begun([box('B'), says('2'), says('B.')]);
  const done = await talk.say({ ...start, prompt: 'A flat one', last: 'discarded' });
  expect(heard[3]).toContain('discarded what you made');
  expect(heard[3]).toContain('The design as it stands now');
  expect(done.scene.map((n) => n.name)).toEqual(['B']);
  // What was asked before is not held against this one.
  expect(heard[5]).not.toContain('A cube');
});

it('goes on from the words alone with another model', async () => {
  const { heard } = await begun([], [{ by: 'user', text: 'A lid' }, { by: 'assistant', text: 'Here is a lid.', outcome: 'discarded' }]);
  expect(heard[0]).toContain('Earlier in this conversation:\nThe user: A lid\nYou: Here is a lid. (The user discarded what you made.)');
});

it('keeps a request to the objects it is about, and tells of the tokens as they come', async () => {
  const { scene } = await converse({ ...base, chat: scripted([box('Other'), box('Mine'), says('ok')]).chat });
  const [other, mine] = scene;
  const told: unknown[] = [];
  const { chat } = scripted([gives('change', { ids: [mine.id], size: [9, 9, 9] }), says('1'), says('1'), gives('remove', { ids: [other.id] }), box('New'), says('2'), says('2')]);
  const talk = new Conversation({ ...base, chat, onUsage: (u) => told.push(u) });
  const first = await talk.say({ prompt: 'Smaller', scene, selection: [mine.id] });
  talk.keep();
  const done = await talk.say({ prompt: 'And a new one', scene: first.scene, selection: [mine.id], last: 'preview' });
  expect(done.commands.map((c) => c.ok)).toEqual([false, true]);
  expect(done.scene[0]).toBe(other);
  expect(done.scene.map((n) => n.name)).toEqual(['Other', 'Mine', 'New']);
  expect(done.scene[1].size).toEqual([9, 9, 9]);
  expect(told).toHaveLength(7);
  expect(talk.size).toBe(2);
});

it('works on the robot in Robot mode, and holds the review against how that was', async () => {
  const { scene } = await converse({ ...base, chat: scripted([box('Body'), box('Arm'), says('ok')]).chat, reviews: false });
  const [body, arm] = scene.map((n) => n.id);
  const join = gives('add_joint', { parent: body, child: arm, type: 'revolute', axis: [0, 1, 0] });
  const { chat, heard } = scripted([join, says('Done.'), says('The arm swings.'), gives('change_joints', { ids: ['?'], upper: 20 }), says('No.')]);
  const talk = new Conversation({ ...base, chat });
  const robot = { root: null, base: 'free' as const, links: [], joints: [], sensors: [], control: true };
  const done = await talk.say({ prompt: 'Hang the arm', scene, selection: [], robot });
  talk.keep();
  expect(heard[0]).toContain('The robot: {"base_link":"none chosen yet"');
  expect(heard[2]).toContain('"Arm joint" (revolute)');
  expect(heard[2]).toContain('does every joint sit on its axle');
  expect(done.scene).toBe(scene);
  expect(done.robot!.joints).toMatchObject([{ parent: body, child: arm }]);
  expect(done.reviews).toHaveLength(1);
  // The reply is told of the robot only where that changed since.
  await talk.say({ prompt: 'Less far', scene, selection: [], robot: done.robot, last: 'preview' });
  expect(heard[3]).not.toContain('The robot');
  expect(heard[3]).toContain('Carry on from the robot as you left it');
});
