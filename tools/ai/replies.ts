// Requests followed by replies to what came of them (AI_SET=replies): each reply carries on from the preview, as in the app.
import { add, at, near, noLooseHoles, size, solids, through } from './cases';
import type { Case, Outcome } from './cases';

const tall = (o: Outcome): number => size(o.bench.extent())[2];
const isBlue = (o: Outcome): boolean => solids(o.bench).every((n) => parseInt(n.color.slice(5, 7), 16) > parseInt(n.color.slice(1, 3), 16) + 40);
const CORNERS = [[-24, -14], [24, -14], [-24, 14], [24, 14]];
/** Whether the plate is where the corners say, `h` thick and open at each of them. */
const plateOf = (o: Outcome, h: number): [string, boolean][] => {
  const { min, max } = o.bench.extent();
  const [x, y] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
  return [[`60 × 40 × ${h}`, near(max[0] - min[0], 60) && near(max[1] - min[1], 40) && near(tall(o), h)], ['a hole through each corner', CORNERS.every(([dx, dy]) => through(o.bench, x + dx, y + dy, min[2], max[2]))], noLooseHoles(o.bench)];
};

export const REPLIES: Case[] = [
  {
    id: 'thicker',
    prompt: 'A plate 60 mm wide, 40 mm deep and 5 mm thick, with a 5 mm hole through each corner, 6 mm in from both edges.',
    check: (o) => plateOf(o, 5),
    replies: [
      { say: 'Make it 3 mm thicker.', check: (o) => plateOf(o, 8) },
      {
        say: 'And a 10 mm hole through the middle.',
        check: (o) => {
          const { min, max } = o.bench.extent();
          const [x, y] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
          return [...plateOf(o, 8), ['a hole through the middle', through(o.bench, x, y, min[2], max[2])], ['10 mm wide', !o.bench.solidAt([x + 4.7, y, min[2] + 4]) && o.bench.solidAt([x + 5.3, y, min[2] + 4])]];
        },
      },
    ],
  },
  {
    // What it was before is in the conversation alone.
    id: 'go-back',
    prompt: 'A red box 40 mm wide, 30 mm deep and 12 mm high.',
    check: (o) => [['12 mm high', near(tall(o), 12)]],
    replies: [
      { say: 'Blue instead, and twice as high.', check: (o) => [['24 mm high', near(tall(o), 24)], ['blue', isBlue(o)]] },
      { say: 'No, the height was better before. Keep the color.', check: (o) => [['12 mm high again', near(tall(o), 12)], ['still blue', isBlue(o)], ['one object', o.bench.scene.length === 1]] },
    ],
  },
  {
    id: 'wider-hole',
    prompt: 'Drill a 4 mm hole down through the middle of this.',
    setup: async (b) => {
      for (let i = 0; i < 12; i++) await add(b, 'add_shape', { shape: 'box', size: [15, 15, 15], name: `Spacer ${i + 1}`, place: at(i * 20 - 110, 80) });
      return [await add(b, 'add_shape', { shape: 'box', size: [30, 20, 12], name: 'Bracket', place: at(10, -20) })];
    },
    check: (o) => [['drilled through', through(o.bench, 10, -20, 0, 12)]],
    replies: [
      {
        say: 'That is too tight, make it 6 mm.',
        check: (o) => {
          const now = o.bench.scene.map((n) => JSON.stringify(n));
          return [['drilled through', through(o.bench, 10, -20, 0, 12)], ['6 mm wide', !o.bench.solidAt([12.7, -20, 6]) && o.bench.solidAt([13.3, -20, 6])], ['the other objects are as they were', (JSON.parse(o.before) as { name: string }[]).filter((n) => n.name !== 'Bracket').every((n) => now.includes(JSON.stringify(n)))], noLooseHoles(o.bench)];
        },
      },
    ],
  },
  {
    id: 'asks-about-it',
    prompt: 'A round cup 60 mm wide and 80 mm tall, open at the top, with walls 3 mm thick and a bottom 4 mm thick.',
    check: (o) => [['80 mm tall', near(tall(o), 80)]],
    replies: [{ say: 'How much water does it hold, roughly?', check: (o) => [['the design is as it was', JSON.stringify(o.bench.scene) === o.last], ['about 174 ml', /\b1[67]\d(?:[.,]\d+)?\s*(?:ml|milli|cm|cubic cent)/i.test(o.reply) || /0[.,]17\d?\s*(?:l\b|lit)/i.test(o.reply)]] }],
  },
];
