// The harder requests: parts the library has, things that must fit something the request does not give the size of,
// and objects that are easily made wrong in a way one only sees by looking.
import { rotation } from '../../src/model/math';
import type { SceneNode } from '../../src/model/types';
import type { Bench } from '../../src/ai/bench';
import { near, noLooseHoles, plate, size, solids, through } from './cases';
import type { Case, Check, Outcome } from './cases';
import { report } from '../../src/ai/review';

const parts = (b: Bench): Extract<SceneNode, { type: 'part' }>[] => {
  const all = (nodes: SceneNode[]): SceneNode[] => nodes.flatMap((n) => [n, ...(n.type === 'group' ? all(n.children) : [])]);
  return all(b.scene).filter((n) => n.type === 'part');
};
const uses = (b: Bench, ...ids: string[]): Check => ['made with the part of the library', parts(b).some((p) => ids.includes(p.part))];
const asks = (o: Outcome): Check => ['asks for the size first', o.asked.length > 0];
const asksNothing = (o: Outcome): Check => ['does not ask needlessly', o.asked.length === 0];
const whole = (b: Bench): Check => ['one object, in one piece', solids(b).length === 1 && !report(b).some((f) => f.includes('separate bodies'))];
const standing = (b: Bench): Check => ['on the plate', b.scene.length > 0 && near(b.extent().min[2], 0)];
/** The stretches of material met along a line, as [from, to] on its axis. */
const along = (b: Bench, axis: 0 | 1 | 2, x: number, y: number, z: number, step = 0.5): [number, number][] => {
  const box = b.extent();
  const out: [number, number][] = [];
  let open = false;
  for (let v = box.min[axis] + step / 2; v < box.max[axis]; v += step) {
    const p: [number, number, number] = [x, y, z];
    p[axis] = v;
    const solid = b.solidAt(p);
    if (solid && !open) out.push([v, v]);
    if (solid) out[out.length - 1][1] = v;
    open = solid;
  }
  return out;
};

export const HARD: Case[] = [
  {
    id: 'pulley', hard: true,
    prompt: 'I need a 20 tooth pulley for a 6 mm wide GT2 belt, on a 5 mm motor shaft.',
    check: (o) => {
      const p = parts(o.bench).find((x) => x.part === 'gt2-pulley')?.params;
      return [uses(o.bench, 'gt2-pulley'), ['20 teeth, 6 mm belt, 5 mm bore', p !== undefined && p.teeth === 20 && p.beltWidth === 6 && p.boreDiameter === 5 && p.boreType !== 'none' && p.profile === '2'], asksNothing(o)];
    },
  },
  {
    id: 'gear-pair', hard: true,
    prompt: 'Make two meshing spur gears, module 2, with 15 and 30 teeth, 6 mm thick, lying side by side the way they would run.',
    check: ({ bench: b }) => {
      const g = parts(b).filter((x) => x.part === 'spur').sort((p, q) => Number(p.params.teeth) - Number(q.params.teeth));
      const apart = g.length === 2 ? Math.hypot(g[0].pos[0] - g[1].pos[0], g[0].pos[1] - g[1].pos[1]) : 0;
      return [uses(b, 'spur'), ['15 and 30 teeth, module 2, 6 mm', g.length === 2 && g[0].params.teeth === 15 && g[1].params.teeth === 30 && g.every((x) => x.params.module === 2 && x.params.faceWidth === 6)], ['45 mm between the shafts', near(apart, 45, 0.6)], ['at the same height', g.length === 2 && near(g[0].pos[2], g[1].pos[2])]];
    },
  },
  {
    id: 'bearing', hard: true,
    prompt: 'Make a 40 × 40 × 12 mm block with a seat for a 608 bearing in the top, and a way through for the shaft.',
    check: ({ bench: b }) => [
      uses(b, 'bearing-seat'),
      ['40 × 40 × 12', b.scene.length > 0 && size(b.extent()).every((s, i) => near(s, [40, 40, 12][i]))],
      ['a 22 mm seat open at the top', [[10.8, 0], [-10.8, 0], [0, 10.8]].every(([x, y]) => !b.solidAt([x, y, 11.8]) && !b.solidAt([x, y, 5.5])) && b.solidAt([11.6, 0, 11])],
      ['7 mm deep, on a ledge', b.solidAt([10, 0, 4.5])],
      ['open all the way for the shaft', through(b, 0, 0, 0, 12) && !b.solidAt([4, 0, 2])],
      noLooseHoles(b),
    ],
  },
  {
    id: 'motor-plate', hard: true,
    prompt: 'Turn this plate into a mount for a NEMA 17 motor.',
    setup: async (b) => [await plate(b, [70, 60, 5])],
    check: ({ bench: b }) => {
      // The pattern may stand anywhere on the plate that suits: it is looked for.
      let found = false;
      for (let x = -14; x <= 14 && !found; x += 1) for (let y = -9; y <= 9 && !found; y += 1) found = [[-1, -1], [1, -1], [1, 1], [-1, 1]].every(([i, j]) => through(b, x + 15.5 * i, y + 15.5 * j, 0, 5) && b.solidAt([x + 18.5 * i, y + 15.5 * j, 2.5])) && through(b, x, y, 0, 5) && !b.solidAt([x + 10.8, y, 4.9]);
      return [uses(b, 'stepper-mount'), ['four screw holes on a 31 mm square round an opening', found], ['still one plate of 70 × 60', solids(b).length === 1 && near(size(b.extent())[0], 70) && near(size(b.extent())[1], 60)], noLooseHoles(b)];
    },
  },
  {
    id: 'fan-panel', hard: true,
    prompt: 'Cut an opening for an 80 mm fan in the middle of this panel, with its screw holes and a honeycomb guard.',
    setup: async (b) => [await plate(b, [120, 120, 3])],
    check: ({ bench: b }) => {
      const cut = 120 * 120 * 3 - b.volume();
      // The guard may be cut in the panel or be a plate over the opening: what counts is what is seen through it.
      const e = b.extent();
      const closed = (x: number, y: number): boolean => along(b, 2, x, y, 0).length > 0 && e.max[2] > 0;
      const line = Array.from({ length: 140 }, (_, i) => -35 + i / 2);
      const changes = [line.map((v) => closed(v, 0.3)), line.map((v) => closed(0.3, v))].reduce((n, row) => n + row.filter((v, i) => i > 0 && v !== row[i - 1]).length, 0);
      return [uses(b, 'fan'), ['screw holes 71.5 mm apart', [-1, 1].every((i) => [-1, 1].every((j) => through(b, 35.75 * i, 35.75 * j, 0, 3)))], ['a guard over the opening', changes >= 14 && cut > 1500], ['one panel, or a panel and its guard', solids(b).length <= 2], noLooseHoles(b)];
    },
  },
  {
    id: 'phone-holder', hard: true,
    prompt: 'Make me a phone holder for my desk.',
    answer: 'It is 77 mm wide, 160 mm tall and 10 mm thick with its case on.',
    check: (o) => {
      const b = o.bench;
      if (!b.scene.length) return [asks(o), ['there is a holder', false]];
      const e = b.extent();
      const mid = (e.min[0] + e.max[0]) / 2;
      // Seen from the side: what a line from the front to the back meets, from low to high.
      const rows = Array.from({ length: 200 }, (_, i) => e.min[2] + 1 + i).filter((z) => z < e.max[2] - 1).map((z) => ({ z, met: along(b, 1, mid + 12, 0, z) }));
      const slot = rows.filter((r) => r.met.length >= 2).map((r) => ({ z: r.z, gap: r.met[1][0] - r.met[0][1], back: r.met[1][0] }));
      // At the middle of its height: a slot that leans ends in a slant.
      const gap = slot.length ? slot.map((r) => r.gap).sort((p, q) => p - q)[slot.length >> 1] : 0;
      const above = rows.filter((r) => r.met.length && slot.length && r.z > slot[slot.length - 1].z);
      const face = [...slot.map((r) => ({ z: r.z, y: r.back })), ...above.map((r) => ({ z: r.z, y: r.met[0][0] }))];
      const tilt = face.length > 20 ? (Math.atan2(face[face.length - 2].y - face[1].y, face[face.length - 2].z - face[1].z) * 180) / Math.PI : 0;
      return [
        asks(o), whole(b), standing(b),
        ['a lip with room for 10 mm behind it', slot.length >= 3 && gap >= 9.9 && gap < 30],
        ['does not lean forward', tilt > -1 && tilt < 40],
        ['the back holds it well up', e.max[2] > 55],
        ['deep enough to stand', size(e)[1] >= 40 && size(e)[0] >= 50],
        noLooseHoles(b),
      ];
    },
  },
  {
    id: 'knob', hard: true,
    prompt: 'Make a knob that pushes onto the shaft of my potentiometer.',
    answer: 'The shaft is round, 6 mm across and 12 mm long.',
    check: (o) => {
      const b = o.bench;
      if (!b.scene.length) return [asks(o), ['there is a knob', false]];
      const e = b.extent();
      const c = [(e.min[0] + e.max[0]) / 2, (e.min[1] + e.max[1]) / 2];
      const wall = (z: number): number => along(b, 0, 0, c[1], z, 0.1).filter((s) => s[0] > c[0])[0]?.[0] ?? 0;
      const up = !b.solidAt([c[0], c[1], e.min[2] + 1]);
      const inside = (d: number): number => (up ? e.min[2] + d : e.max[2] - d);
      const r = wall(inside(6)) - c[0];
      return [asks(o), whole(b), ['a 6 mm bore with a little play', r >= 2.9 && r <= 3.35], ['12 mm of shaft goes in', !b.solidAt([c[0], c[1], inside(10)])], ['closed at the other end', b.solidAt([c[0], c[1], up ? e.max[2] - 0.6 : e.min[2] + 0.6])], ['large enough to turn', size(e)[0] >= 12 && size(e)[0] <= 60], noLooseHoles(b)];
    },
  },
  {
    id: 'pen-cup', hard: true,
    prompt: 'Make a pen cup for my desk.',
    check: (o) => {
      const b = o.bench;
      if (!b.scene.length) return [asksNothing(o), ['there is a cup', false]];
      const e = b.extent();
      const c = [(e.min[0] + e.max[0]) / 2, (e.min[1] + e.max[1]) / 2];
      const hollow = [0.2, 0.5, 0.97].every((t) => !b.solidAt([c[0] + 3, c[1] + 2, e.min[2] + (e.max[2] - e.min[2]) * t]));
      return [asksNothing(o), whole(b), standing(b), ['hollow and open at the top, with a floor', hollow && b.solidAt([c[0] + 3, c[1] + 2, e.min[2] + 0.5])], ['a size for pens', size(e)[2] >= 70 && size(e)[2] <= 140 && size(e)[0] >= 50 && size(e)[0] <= 130], noLooseHoles(b)];
    },
  },
  {
    id: 'shelf-bracket', hard: true,
    prompt: 'Make a shelf bracket: a wall plate 80 mm high and an arm reaching 70 mm forward from its top, both 25 mm wide and 5 mm thick, with a triangular rib between them and two M4 screw holes in the wall plate.',
    check: ({ bench: b }) => {
      if (!b.scene.length) return [['there is a bracket', false]];
      const e = b.extent();
      // It may reach along either axis, either way, and lie on any side: the wall plate is where the two screw holes go through.
      const [dx, dy, dz] = size(e);
      const sorted = [dx, dy, dz].map(Math.round).sort((p, q) => p - q);
      const holes = parts(b).filter((p) => p.part === 'screw-hole').length;
      return [
        whole(b), standing(b),
        ['80 high, reaching 70 or 75, 25 wide', near(sorted[0], 25, 1) && near(sorted[1], 72.5, 3.5) && near(sorted[2], 80, 1)],
        ['two M4 holes of the library', holes === 2],
        // Two plates, a rib that fills at most their corner, less the holes.
        ['a rib between plates that stay 5 mm thick', b.volume() > 18200 && b.volume() < 32000],
        ['every screw hole opens on both sides', screwsClear(b)],
        noLooseHoles(b),
      ];
    },
  },
  {
    id: 'box-lid', hard: true,
    prompt: 'Make a box 80 × 60 × 30 mm outside with 2 mm walls, and a lid beside it that plugs into it.',
    check: ({ bench: b }) => {
      const s = solids(b).map((n) => ({ n, e: b.boundsOf(n) })).sort((p, q) => size(q.e)[2] - size(p.e)[2]);
      const [body, lid] = s;
      if (!body || !lid) return [['a box and a lid', false]];
      const c = (e: typeof body.e, i: 0 | 1): number => (e.min[i] + e.max[i]) / 2;
      const mid = (e: typeof body.e, z: number): [number, number][] => along(b, 0, 0, c(e, 1), z, 0.1).filter((r) => r[1] > e.min[0] && r[0] < e.max[0]);
      // How wide the lid is at each height: its plate covers the box, its plug goes in with a little play.
      const wide = [0.15, 0.3, 0.5, 0.7, 0.85].map((t) => mid(lid.e, lid.e.min[2] + (lid.e.max[2] - lid.e.min[2]) * t)).filter((r) => r.length).map((r) => r[r.length - 1][1] - r[0][0]);
      const plug = Math.min(...wide);
      return [
        ['a box and a lid', s.length === 2],
        ['80 × 60 × 30 outside', size(body.e).every((v, i) => near(v, [80, 60, 30][i], 0.2))],
        ['hollow, with 2 mm walls', !b.solidAt([c(body.e, 0), c(body.e, 1), 15]) && !b.solidAt([c(body.e, 0), c(body.e, 1), 29.8]) && b.solidAt([body.e.min[0] + 1, c(body.e, 1), 15]) && !b.solidAt([body.e.min[0] + 2.6, c(body.e, 1), 15])],
        ['the plug fits, with a little play', plug < 76 && plug > 74.4],
        ['the lid covers the box', near(size(lid.e)[0], 80, 1.5)],
        ['both on the plate, apart', s.every((x) => near(x.e.min[2], 0)) && (body.e.max[0] < lid.e.min[0] || lid.e.max[0] < body.e.min[0] || body.e.max[1] < lid.e.min[1] || lid.e.max[1] < body.e.min[1])],
        noLooseHoles(b),
      ];
    },
  },
  {
    id: 'mug', hard: true,
    prompt: 'Make a mug 80 mm across and 95 mm tall, with a handle.',
    check: ({ bench: b }) => {
      if (!b.scene.length) return [['there is a mug', false]];
      const e = b.extent();
      const [dx, dy, dz] = size(e);
      // The handle sticks out one way: the cup is the other end.
      const axis = dx >= dy ? 0 : 1;
      const far = [e.min[axis], e.max[axis]];
      const other = (e.min[1 - axis] + e.max[1 - axis]) / 2;
      const line = (z: number): [number, number][] => (axis === 0 ? along(b, 0, 0, other, z) : along(b, 1, other, 0, z));
      const rows = [0.25, 0.4, 0.5, 0.6, 0.75].map((t) => line(e.min[2] + dz * t));
      // At its middle: wall, inside, wall, finger room, handle.
      const middle = rows[2];
      const gaps = middle.slice(1).map((r, i) => r[0] - middle[i][1]);
      const inside = Math.max(...gaps, 0);
      const k = gaps.indexOf(inside);
      const center = middle.length > 1 ? (middle[k][1] + middle[k + 1][0]) / 2 : 0;
      const clear = rows.every((r) => !r.some((s) => s[1] > center - 30 && s[0] < center + 30));
      return [
        whole(b), standing(b),
        ['80 across and 95 tall', near(dz, 95, 0.3) && near(Math.min(dx, dy), 80, 0.3)],
        ['a handle outside it', far[1] - far[0] > 95 && far[1] - far[0] < 140],
        ['room for fingers', gaps.filter((_, i) => i !== k).some((g) => g >= 14)],
        ['the handle does not reach inside', inside >= 66 && clear],
        ['a floor', [0, 1, 2, 3].some((z) => line(e.min[2] + z + 0.5).some((s) => s[0] < center && s[1] > center))],
        noLooseHoles(b),
      ];
    },
  },
];

/** Nothing stands in the way of a screw: the whole of each screw hole's axis is open, a little past it too. */
function screwsClear(b: Bench): boolean {
  const walk = (nodes: SceneNode[]): boolean =>
    nodes.every((g) => {
      if (g.type !== 'group') return true;
      const members = b.membersOf(g);
      return members.every((n) => {
        if (n.type === 'group') return walk([n]);
        if (n.type !== 'part' || n.part !== 'screw-hole') return true;
        const box = b.boundsOf(n);
        // It is made along z.
        const m = rotation(n.rot);
        const way = [m[6], m[7], m[8]].map(Math.abs);
        const axis = way.indexOf(Math.max(...way)) as 0 | 1 | 2;
        const all = b.extent();
        // From outside the object on one side to the far side of the plate it goes through, then free again on one side at least.
        const c = [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2);
        const met = along(b, axis, c[0], c[1], c[2]);
        return met.length === 0 && all.max[axis] - all.min[axis] > 0;
      });
    });
  return walk(b.scene);
}
