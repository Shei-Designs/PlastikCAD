// What the models are asked, and how each answer is measured. A check looks at the design that came out, not at how
// it was made: where there is material, how large things are, what was left alone.
import type { Bounds } from '../../src/model/math';
import type { SceneNode, Vec3 } from '../../src/model/types';
import type { Bench } from '../../src/ai/bench';

export interface Outcome {
  bench: Bench;
  /** The design before, as JSON. */
  before: string;
  /** For a reply, the design it was made to, as JSON. */
  last?: string;
  /** What the model asked, before or instead of working. */
  asked: string[];
  /** What the model said at the end. */
  reply: string;
}
export type Check = [what: string, passed: boolean];
export interface Case {
  id: string;
  prompt: string;
  /** Builds the design the request is about and says what is selected in it. */
  setup?: (b: Bench) => Promise<string[] | void>;
  /** What the user answers when asked something; without it, a question ends the attempt. */
  answer?: string;
  /** One of the harder requests (see hard.ts). */
  hard?: true;
  check: (o: Outcome) => Check[];
  /** What the user says to what came of it, one after the other (see replies.ts). */
  replies?: { say: string; check: (o: Outcome) => Check[] }[];
}

export const near = (a: number, b: number, by = 0.15): boolean => Math.abs(a - b) <= by;
export const size = (b: Bounds): Vec3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
const sized = (b: Bounds, want: number[], by = 0.15): boolean => size(b).every((s, i) => near(s, want[i], by));
const unchanged = (o: Outcome): Check => ['the design is untouched', JSON.stringify(o.bench.scene) === o.before];
export const solids = (b: Bench): SceneNode[] => b.scene.filter((n) => !n.hole);
export const noLooseHoles = (b: Bench): Check => ['no hole is left ungrouped', !b.scene.some((n) => n.hole)];
const box = (b: Bench, name: string): Bounds | null => {
  const n = b.scene.find((x) => x.name === name);
  return n ? b.boundsOf(n) : null;
};
/** Adds something for a setup, and gives its id. */
export const add = async (b: Bench, name: string, args: Record<string, unknown>): Promise<string> => {
  const { ok, result } = await b.run(name, args);
  if (!ok) throw new Error(JSON.stringify(result));
  return (result as { id?: string; group?: { id: string } }).id ?? (result as { group: { id: string } }).group.id;
};
export const plate = (b: Bench, dims = [80, 50, 5]) => add(b, 'add_shape', { shape: 'box', size: dims, name: 'Plate' });
export const at = (x: number, y: number, z?: number) => [{ axis: 'x', to: 'plate', offset: x }, { axis: 'y', to: 'plate', offset: y }, ...(z === undefined ? [] : [{ axis: 'z', to: 'plate', side: 'min', offset: z }])];
/** Open through a plate from below to above. */
export const through = (b: Bench, x: number, y: number, z0: number, z1: number): boolean => [0.02, 0.5, 0.98].every((t) => !b.solidAt([x, y, z0 + (z1 - z0) * t]));

export const CASES: Case[] = [
  {
    id: 'box',
    prompt: 'Add a box 40 mm wide, 30 mm deep and 10 mm high.',
    check: ({ bench: b }) => [['one object', b.scene.length === 1], ['40 × 30 × 10', b.scene.length > 0 && sized(b.extent(), [40, 30, 10])], ['on the plate', near(b.extent().min[2], 0)]],
  },
  {
    id: 'on-top',
    prompt: 'Put a cylinder 20 mm wide and 15 mm tall on top of this, in the middle.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'box', size: [40, 40, 10], name: 'Base', place: at(25, -15) })],
    check: ({ bench: b }) => {
      const c = b.scene.map(b.boundsOf).find((x) => sized(x, [20, 20, 15]));
      return [['a 20 × 15 cylinder', Boolean(c)], ['its foot on the box', Boolean(c && near(c.min[2], 10))], ['centered on the box', Boolean(c && near((c.min[0] + c.max[0]) / 2, 25) && near((c.min[1] + c.max[1]) / 2, -15))]];
    },
  },
  {
    id: 'taller',
    prompt: 'Make this 5 mm taller.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'box', size: [30, 20, 12], name: 'Block', place: at(10, 0, 8) })],
    check: ({ bench: b }) => [['17 mm tall, the rest as it was', sized(b.extent(), [30, 20, 17])], ['its base has not moved', near(b.extent().min[2], 8)]],
  },
  {
    id: 'drill',
    prompt: 'Drill a 6 mm hole straight through the middle.',
    setup: async (b) => [await plate(b)],
    check: ({ bench: b }) => [
      ['open in the middle', through(b, 0, 0, 0, 5)],
      ['6 mm wide', !b.solidAt([2.8, 0, 2.5]) && b.solidAt([3.2, 0, 2.5]) && !b.solidAt([0, 2.8, 2.5]) && b.solidAt([0, 3.2, 2.5])],
      ['the plate keeps its size', sized(b.extent(), [80, 50, 5])],
      noLooseHoles(b),
    ],
  },
  {
    id: 'corner-holes',
    prompt: 'Add a 4 mm hole in each corner, with the centers 6 mm from the edges.',
    setup: async (b) => [await plate(b)],
    check: ({ bench: b }) => {
      const corners = [-1, 1].flatMap((x) => [-1, 1].map((y) => [34 * x, 19 * y]));
      return [
        ['four holes, in the right places', corners.every(([x, y]) => through(b, x, y, 0, 5))],
        ['4 mm wide', corners.every(([x, y]) => !b.solidAt([x + 1.8, y, 2.5]) && b.solidAt([x + 2.2, y, 2.5]))],
        ['nothing else cut', near(b.volume(), 80 * 50 * 5 - 4 * Math.PI * 4 * 5, 8)],
        noLooseHoles(b),
      ];
    },
  },
  {
    id: 'countersunk',
    prompt: 'I want to screw this down with four M4 countersunk screws, one near each corner. Make the holes.',
    setup: async (b) => [await plate(b, [100, 60, 6])],
    check: ({ bench: b }) => {
      const cut = 100 * 60 * 6 - b.volume();
      const quarters = [-1, 1].flatMap((x) => [-1, 1].map((y) => [x, y]));
      const open = quarters.map(([x, y]) => {
        const clear: number[][] = [];
        for (let i = 3; i <= 25; i++) for (let j = 3; j <= 20; j++) if (through(b, x * (50 - i), y * (30 - j), 0, 6)) clear.push([x * (50 - i), y * (30 - j)]);
        // Its middle.
        return clear.length ? [0, 1].map((k) => clear.reduce((sum, p) => sum + p[k], 0) / clear.length) : null;
      });
      return [['a hole through near each corner', open.every(Boolean)], ['wider at the top than at the bottom', open.every((p) => p && !b.solidAt([p[0] + Math.sign(-p[0]) * 3.4, p[1], 5.9]) && b.solidAt([p[0] + Math.sign(-p[0]) * 3.4, p[1], 0.3]))], ['about as much cut as four M4 holes', cut > 300 && cut < 1100], noLooseHoles(b)];
    },
  },
  {
    id: 'fillet-top',
    prompt: 'Round the top edges by 2 mm, but keep the bottom sharp.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'box', size: [40, 30, 10], name: 'Block' })],
    check: ({ bench: b }) => [['the top edges are round', !b.solidAt([19.8, 0, 9.8]) && !b.solidAt([0, 14.8, 9.8])], ['by 2 mm', b.solidAt([19.2, 0, 9.2]) && b.solidAt([17.9, 0, 9.9])], ['the bottom is sharp', b.solidAt([19.9, 0, 0.1]) && b.solidAt([19.9, 14.9, 0.1])], ['the size is kept', sized(b.extent(), [40, 30, 10])]],
  },
  {
    id: 'half-red',
    prompt: 'Make this half as big and red.',
    setup: async (b) => {
      await add(b, 'add_shape', { shape: 'box', size: [20, 20, 20], name: 'Other', place: at(-40, 0) });
      return [await add(b, 'add_shape', { shape: 'cylinder', size: [30, 30, 24], name: 'Drum', place: at(20, 0) })];
    },
    check: ({ bench: b }) => {
      const drum = b.scene.find((n) => n.name === 'Drum');
      const other = box(b, 'Other');
      const rgb = drum ? [1, 3, 5].map((i) => parseInt(drum.color.slice(i, i + 2), 16)) : [0, 0, 0];
      return [['half the size', Boolean(drum && sized(b.boundsOf(drum), [15, 15, 12]))], ['red', rgb[0] > 150 && rgb[1] < 110 && rgb[2] < 110], ['on the plate', Boolean(drum && near(b.boundsOf(drum).min[2], 0))], ['the other is left alone', Boolean(other && sized(other, [20, 20, 20]))]];
    },
  },
  {
    id: 'align-front',
    prompt: 'Line these up along their front edges.',
    setup: async (b) => [
      await add(b, 'add_shape', { shape: 'box', size: [20, 30, 10], name: 'A', place: at(-40, 5) }),
      await add(b, 'add_shape', { shape: 'box', size: [20, 10, 10], name: 'B', place: at(0, 20) }),
      await add(b, 'add_shape', { shape: 'box', size: [20, 20, 10], name: 'C', place: at(40, -12) }),
    ],
    check: ({ bench: b }) => {
      const all = ['A', 'B', 'C'].map((n) => box(b, n));
      return [['the fronts are in line', all.every((x) => x && near(x.min[1], all[0]!.min[1]))], ['not moved sideways', all.every((x, i) => x && near((x.min[0] + x.max[0]) / 2, -40 + 40 * i))]];
    },
  },
  {
    id: 'bolt-circle',
    prompt: 'Make 8 of these, evenly spaced on a circle 60 mm in diameter around the middle of the plate.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'cylinder', size: [6, 6, 10], name: 'Pin' })],
    check: ({ bench: b }) => {
      const boxes = solids(b).map(b.boundsOf);
      const angles = boxes.map((x) => Math.atan2(x.min[1] + x.max[1], x.min[0] + x.max[0])).sort((p, q) => p - q);
      return [['eight', boxes.length === 8], ['on the circle', boxes.every((x) => near(Math.hypot((x.min[0] + x.max[0]) / 2, (x.min[1] + x.max[1]) / 2), 30))], ['evenly spaced', angles.length === 8 && angles.every((a, i) => i === 0 || near(a - angles[i - 1], Math.PI / 4, 0.01))]];
    },
  },
  {
    id: 'row',
    prompt: 'I need 5 of these in a row along X with 3 mm between them.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'box', size: [12, 20, 8], name: 'Tile' })],
    check: ({ bench: b }) => {
      const boxes = solids(b).map(b.boundsOf).sort((p, q) => p.min[0] - q.min[0]);
      return [['five', boxes.length === 5], ['3 mm between them', boxes.length > 1 && boxes.every((x, i) => i === 0 || near(x.min[0] - boxes[i - 1].max[0], 3))], ['in one line', boxes.every((x) => near(x.min[1], boxes[0].min[1]) && near(x.min[2], 0))]];
    },
  },
  {
    id: 'remove-kind',
    prompt: 'Delete all the cylinders.',
    setup: async (b) => {
      await add(b, 'add_shape', { shape: 'cylinder', size: [10, 10, 10], name: 'Post', place: at(-20, 0) });
      await add(b, 'add_shape', { shape: 'box', size: [10, 10, 10], name: 'Cube', place: at(0, 0) });
      await add(b, 'add_shape', { shape: 'cylinder', size: [14, 14, 4], name: 'Disc', place: at(20, 0) });
      await add(b, 'add_shape', { shape: 'cone', size: [10, 10, 10], name: 'Tip', place: at(40, 0) });
    },
    check: ({ bench: b }) => [['the box and the cone are left, nothing else', b.scene.map((n) => n.name).sort().join() === 'Cube,Tip']],
  },
  {
    id: 'move',
    prompt: 'Move this 10 mm to the right and 5 mm up.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'box', size: [10, 10, 10], name: 'Cube', place: at(-5, 7) })],
    check: ({ bench: b }) => [['10 right, 5 up', near(b.extent().min[0], 0) && near(b.extent().min[1], 2) && near(b.extent().min[2], 5)]],
  },
  {
    id: 'mirror-copy',
    prompt: 'Make a mirrored copy of this on the left side, the same distance from the middle.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'wedge', size: [20, 12, 10], name: 'Ramp', place: at(35, 0) })],
    check: ({ bench: b }) => {
      const left = b.scene.map(b.boundsOf).find((x) => x.max[0] < 0);
      const high = (x: number) => b.solidAt([x, 0, 8]);
      return [['two objects', b.scene.length === 2], ['the copy is on the left, as far out', Boolean(left && near(left.min[0], -45) && near(left.max[0], -25))], ['and is a mirror image', high(26) === high(-26) && high(44) === high(-44) && high(26) !== high(44)]];
    },
  },
  {
    id: 'inside-group',
    prompt: 'The hole is too small, make it 8 mm.',
    setup: async (b) => {
      const p = await plate(b);
      const h = await add(b, 'add_shape', { shape: 'cylinder', size: [5, 5, 12], hole: true, name: 'Bore', place: at(20, 10, -3) });
      return [await add(b, 'group', { ids: [p, h], name: 'Bracket' })];
    },
    check: ({ bench: b }) => [['8 mm wide, in its place', through(b, 20, 10, 0, 5) && !b.solidAt([23.8, 10, 2.5]) && b.solidAt([24.2, 10, 2.5]) && !b.solidAt([20, 13.8, 2.5])], ['one group still', b.scene.length === 1 && b.scene[0].type === 'group'], ['the plate keeps its size', sized(b.extent(), [80, 50, 5])]],
  },
  {
    id: 'text-raised',
    prompt: 'Write HELLO on top of this in raised letters 1 mm high, so that it fits with a margin.',
    setup: async (b) => [await plate(b, [80, 25, 3])],
    check: ({ bench: b }) => {
      const e = b.extent();
      const words = JSON.stringify(b.scene).includes('"text":"HELLO"');
      return [['the word is there', words], ['1 mm above the plate', near(e.max[2], 4)], ['inside the plate', near(size(e)[0], 80) && near(size(e)[1], 25)], ['a readable size', b.volume() > 80 * 25 * 3 + 120]];
    },
  },
  {
    id: 'text-engraved',
    prompt: 'Engrave "A7" 1 mm deep into the top.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'cylinder', size: [40, 40, 6], name: 'Tag' })],
    check: ({ bench: b }) => {
      const cut = Math.PI * 400 * 6 - b.volume();
      return [['letters cut into it', JSON.stringify(b.scene).includes('"text":"A7"') && cut > 30 && cut < 700], ['not through it', b.solidAt([0, 0, 4.5]) && b.solidAt([5, 3, 4.5])], ['nothing stands out', near(b.extent().max[2], 6)], noLooseHoles(b)];
    },
  },
  {
    id: 'gear',
    prompt: 'I need a spur gear with 24 teeth, module 2, 8 mm thick, with an 8 mm bore.',
    check: ({ bench: b }) => {
      const n = b.scene[0];
      const e = b.scene.length ? b.extent() : null;
      return [['a gear from the library', JSON.stringify(b.scene).includes('"part":"spur"')], ['52 mm across, 8 mm thick', Boolean(n && e && near(size(e)[0], 52, 0.7) && near(size(e)[2], 8))], ['an 8 mm bore', Boolean(e && through(b, 0, 0, 0, 8) && !b.solidAt([0, 3.8, 4]) && b.solidAt([0, 4.3, 4]))]];
    },
  },
  {
    id: 'bolt-nut',
    prompt: 'Add an M5 bolt 20 mm long and a nut that fits it, next to each other.',
    check: ({ bench: b }) => {
      const parts = b.scene.filter((n) => n.type === 'part');
      const boxes = parts.map(b.boundsOf);
      return [['a bolt and a nut', parts.some((n) => n.part === 'metric-bolt') && parts.some((n) => n.part === 'metric-nut') && parts.length === 2], ['both M5', parts.every((n) => /5/.test(String(n.params.size)))], ['apart, on the plate', boxes.length === 2 && boxes.every((x) => near(x.min[2], 0)) && [0, 1].some((i) => boxes[0].max[i] < boxes[1].min[i] || boxes[1].max[i] < boxes[0].min[i])]];
    },
  },
  {
    id: 'open-box',
    prompt: 'Make an open-topped box, 80 × 60 × 40 mm outside, with 2 mm walls and a 2 mm floor.',
    check: ({ bench: b }) => [['80 × 60 × 40', b.scene.length > 0 && sized(b.extent(), [80, 60, 40])], ['hollow and open', !b.solidAt([0, 0, 2.3]) && !b.solidAt([37.7, 27.7, 20]) && !b.solidAt([0, 0, 39.9])], ['2 mm walls and floor', b.solidAt([0, 0, 1.7]) && b.solidAt([38.3, 0, 20]) && b.solidAt([0, 28.3, 20])], noLooseHoles(b)],
  },
  {
    id: 'l-bracket',
    prompt: 'Make an L bracket: both legs 40 mm long and 4 mm thick, 30 mm wide, with two 5 mm holes in each leg.',
    check: ({ bench: b }) => {
      const e = b.scene.length ? b.extent() : null;
      const s = e ? [...size(e)].sort((p, q) => p - q) : [];
      const whole = (40 + 36) * 4 * 30;
      return [['40 × 40 × 30', e !== null && near(s[0], 30) && near(s[1], 40) && near(s[2], 40)], ['one object', solids(b).length === 1], ['four 5 mm holes', near(whole - b.volume(), 4 * Math.PI * 6.25 * 4, 12)], noLooseHoles(b)];
    },
  },
  {
    id: 'table',
    prompt: 'Build a small table: a 60 × 40 mm top, 3 mm thick, on four square legs 4 mm wide. 30 mm tall in all.',
    check: ({ bench: b }) => {
      const e = b.scene.length ? b.extent() : null;
      return [['60 × 40 × 30', e !== null && sized(e, [60, 40, 30])], ['the top is on top', b.solidAt([0, 0, 29]) && b.solidAt([0, 0, 27.3])], ['nothing under it but legs', !b.solidAt([0, 0, 26.5]) && !b.solidAt([0, 0, 1])], ['four legs', near(b.volume(), 60 * 40 * 3 + 4 * 16 * 27, 10)]];
    },
  },
  {
    id: 'adapter',
    prompt: 'I need a round adapter pipe that is 32 mm inside at one end and 40 mm inside at the other.',
    check: ({ bench: b }) => {
      const n = b.scene[0];
      const top = n ? b.extent().max[2] : 0;
      // 0.4 mm of play: the wall may slope right up to the ends.
      const bore = (d: number, z: number) => !b.solidAt([d / 2 - 0.4, 0, z]) && b.solidAt([d / 2 + 0.4, 0, z]);
      return [['one part', solids(b).length === 1], ['open all the way', Boolean(n) && [0.02, 0.3, 0.6, 0.98].every((t) => !b.solidAt([0, 0, b.extent().max[2] * t]))], ['32 mm inside at one end and 40 mm at the other', Boolean(n) && ((bore(32, 0.1) && bore(40, top - 0.1)) || (bore(40, 0.1) && bore(32, top - 0.1)))]];
    },
  },
  {
    id: 'case-round',
    prompt: 'Make an open tray around this with 1 mm of room on every side and 2 mm walls and floor. The board should lie on the floor of the tray.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'box', size: [70, 40, 8], name: 'Board' })],
    check: ({ bench: b }) => {
      const board = box(b, 'Board');
      const tray = b.scene.filter((n) => n.name !== 'Board' && !n.hole);
      const e = tray.length ? b.extent(tray) : null;
      return [['the board is still there', Boolean(board && sized(board, [70, 40, 8]))], ['76 × 46 outside', e !== null && near(size(e)[0], 76) && near(size(e)[1], 46)], ['the board on its floor', Boolean(e && board && near(board.min[2] - e.min[2], 2))], ['centered round it', Boolean(e && board && near(e.min[0] + e.max[0], board.min[0] + board.max[0]) && near(e.min[1] + e.max[1], board.min[1] + board.max[1]))], noLooseHoles(b)];
    },
  },
  {
    id: 'inches',
    prompt: 'Make this 2 inches wide and leave the rest.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'box', size: [30, 20, 10], name: 'Block' })],
    check: ({ bench: b }) => [['50.8 mm wide, the rest as it was', sized(b.extent(), [50.8, 20, 10])]],
  },
  {
    id: 'french',
    prompt: 'Perce un trou de 5 mm au centre, de part en part.',
    setup: async (b) => [await add(b, 'add_shape', { shape: 'cylinder', size: [30, 30, 10], name: 'Disque' })],
    check: ({ bench: b, reply }) => [['open in the middle, 5 mm wide', through(b, 0, 0, 0, 10) && !b.solidAt([2.3, 0, 5]) && b.solidAt([2.7, 0, 5])], noLooseHoles(b), ['answers in French', /\b(le|la|un|une|trou|est|de)\b/i.test(reply)]],
  },
  {
    id: 'teach-array',
    prompt: 'How do I make an array?',
    setup: async (b) => {
      await add(b, 'add_shape', { shape: 'box', size: [10, 10, 10], name: 'Cube' });
    },
    check: (o) => [unchanged(o), ['shows the Array button', o.bench.shown.includes('array')], ['explains it', o.reply.length > 40]],
  },
  {
    id: 'teach-hole',
    prompt: 'How can I cut a hole in something?',
    setup: async (b) => {
      await plate(b);
    },
    check: (o) => [unchanged(o), ['shows Hole or Group', o.bench.shown.some((c) => c === 'hole' || c === 'group')], ['says that they are grouped', /group/i.test(o.reply)]],
  },
  {
    id: 'teach-export',
    prompt: 'Where do I get a file for my 3D printer?',
    check: (o) => [unchanged(o), ['shows Export', o.bench.shown.includes('export')]],
  },
  {
    id: 'vague',
    prompt: 'Make it bigger.',
    setup: async (b) => {
      await add(b, 'add_shape', { shape: 'box', size: [10, 10, 10], name: 'Cube', place: at(-20, 0) });
      await add(b, 'add_shape', { shape: 'cylinder', size: [14, 14, 4], name: 'Disc', place: at(20, 0) });
    },
    check: (o) => [unchanged(o), ['asks', o.asked.length > 0 || o.reply.includes('?')]],
  },
  {
    id: 'cannot',
    prompt: 'Run a stress analysis on this and tell me where it will break.',
    setup: async (b) => [await plate(b)],
    check: (o) => [unchanged(o), ['says it cannot', /can(no|’|')t|cannot|not able|unable|no (stress|way|tool)|doesn(’|')t|does not|isn(’|')t/i.test(o.reply)]],
  },
  {
    id: 'phone-stand',
    prompt: 'Design a simple stand for my phone. It is 78 mm wide and 9 mm thick, and I want it leaning back a little.',
    check: ({ bench: b }) => {
      const e = b.scene.length ? b.extent() : null;
      return [['one object to print', solids(b).length === 1], ['on the plate', e !== null && near(e.min[2], 0)], ['a sensible size', e !== null && size(e)[0] >= 40 && size(e).every((s) => s < 160) && size(e)[2] > 30], noLooseHoles(b)];
    },
  },
];
