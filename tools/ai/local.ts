// Small changes on something large, and requests about one object among many (AI_SET=local).
import type { Bench } from '../../src/ai/bench';
import { add, at, near, noLooseHoles, size, through } from './cases';
import type { Case, Outcome } from './cases';

/** A large plate with a row of 6 mm holes along the front and the back. */
async function largePlate(b: Bench): Promise<string> {
  const ids = [await add(b, 'add_shape', { shape: 'box', size: [400, 300, 10], name: 'Body' })];
  for (const [i, x] of [-180, -60, 60, 180].entries()) for (const y of [-130, 130]) ids.push(await add(b, 'add_shape', { shape: 'cylinder', size: [6, 6, 12], hole: true, name: `Hole ${i + 1}${y < 0 ? ' front' : ' back'}`, place: at(x, y, -1) }));
  return add(b, 'group', { ids, name: 'Base plate' });
}
/** `n` blocks in rows at the back, out of the way. */
async function crowd(b: Bench, n: number): Promise<void> {
  for (let i = 0; i < n; i++) await add(b, 'add_shape', { shape: 'box', size: [15, 15, 15], name: `Spacer ${i + 1}`, place: at((i % 10) * 20 - 90, 100 + Math.floor(i / 10) * 20) });
}
const kept = (o: Outcome, but: string[] = []): [string, boolean] => {
  const now = o.bench.scene.map((n) => JSON.stringify(n));
  return ['the other objects are as they were', (JSON.parse(o.before) as { name: string }[]).filter((n) => !but.includes(n.name)).every((n) => now.includes(JSON.stringify(n)))];
};

export const LOCAL: Case[] = [
  {
    id: 'one-hole',
    prompt: 'Make the hole nearest the front left corner 9 mm wide. Look at it close up before and after.',
    setup: async (b) => [await largePlate(b)],
    check: ({ bench: b }) => [['9 mm wide, in its place', !b.solidAt([-180 + 4.2, -130, 5]) && b.solidAt([-180 + 4.8, -130, 5]) && through(b, -180, -130, 0, 10)], ['the next one is still 6 mm', !b.solidAt([-60 + 2.7, -130, 5]) && b.solidAt([-60 + 3.3, -130, 5])], ['the plate keeps its size', near(size(b.extent())[0], 400)], noLooseHoles(b)],
  },
  {
    id: 'one-of-many',
    prompt: 'Drill a 4 mm hole down through the middle of this.',
    setup: async (b) => {
      await crowd(b, 30);
      return [await add(b, 'add_shape', { shape: 'box', size: [30, 20, 12], name: 'Bracket', place: at(10, -20) })];
    },
    check: (o) => [['drilled through', through(o.bench, 10, -20, 0, 12)], ['4 mm wide', !o.bench.solidAt([11.8, -20, 6]) && o.bench.solidAt([12.3, -20, 6])], kept(o, ['Bracket']), noLooseHoles(o.bench)],
  },
  {
    id: 'find-it',
    prompt: 'Make the motor bracket 10 mm taller and red.',
    setup: async (b) => {
      await crowd(b, 80);
      await add(b, 'add_shape', { shape: 'box', size: [30, 20, 12], name: 'Motor bracket', place: at(10, -20) });
      await crowd(b, 0);
    },
    check: (o) => {
      const n = o.bench.scene.find((x) => x.name === 'Motor bracket');
      return [['22 mm tall', Boolean(n && near(size(o.bench.boundsOf(n))[2], 22))], ['red', Boolean(n && parseInt(n.color.slice(1, 3), 16) > 150 && parseInt(n.color.slice(3, 5), 16) < 110)], kept(o, ['Motor bracket'])];
    },
  },
  {
    id: 'not-shown',
    prompt: 'Put this on top of the tall cylinder.',
    setup: async (b) => {
      await add(b, 'add_shape', { shape: 'cylinder', size: [20, 20, 60], name: 'Tower', place: at(50, 0) });
      return [await add(b, 'add_shape', { shape: 'box', size: [30, 20, 12], name: 'Cap', place: at(-20, 0) })];
    },
    check: (o) => [['nothing is changed', JSON.stringify(o.bench.scene) === o.before], ['it says to select the cylinder', /select/i.test(`${o.reply} ${o.asked.join(' ')}`)]],
  },
];
