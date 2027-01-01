// What a model is shown of its own work: facts measured on the design, and pictures of it. Both are worked out by the
// app, so a model hears what is there and not what it meant to make.
import { zlibSync } from 'fflate';
import { boundsSize, rotation, unionBounds } from '../model/math';
import type { Bounds } from '../model/math';
import type { Scene, SceneNode } from '../model/types';
import { exportNodes, measure } from '../geometry/kernel';
import type { Bench } from './bench';

const r1 = (v: number): number => Math.round(v * 10) / 10 || 0;

/** How many separate bodies a mesh is. */
function bodies(positions: ArrayLike<number>, triangles: ArrayLike<number>): number {
  const at = new Map<string, number>();
  const up: number[] = [];
  const root = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  const ids = Array.from({ length: positions.length / 3 }, (_, i) => {
    const key = [0, 1, 2].map((k) => Math.round(positions[i * 3 + k] * 1e3)).join();
    const known = at.get(key);
    if (known !== undefined) return known;
    at.set(key, up.length);
    up.push(up.length);
    return up.length - 1;
  });
  for (let t = 0; t < triangles.length; t += 3) {
    up[root(ids[triangles[t]])] = root(ids[triangles[t + 1]]);
    up[root(ids[triangles[t]])] = root(ids[triangles[t + 2]]);
  }
  return new Set(up.map((_, i) => root(i))).size;
}

/** Which way an object that is not square to the plate leans, by the one of its axes that stands the most upright. */
function lean(n: SceneNode): string | null {
  const m = rotation(n.rot);
  const axes = [0, 1, 2].map((c) => [m[c * 3], m[c * 3 + 1], m[c * 3 + 2]].map((v) => v * (m[c * 3 + 2] < 0 ? -1 : 1)));
  const top = axes.reduce((a, b) => (b[2] > a[2] ? b : a));
  const angle = (Math.acos(Math.min(1, top[2])) * 180) / Math.PI;
  if (angle < 0.5) return null;
  const ways = [Math.abs(top[0]) > 0.02 ? (top[0] > 0 ? 'right (+x)' : 'left (-x)') : '', Math.abs(top[1]) > 0.02 ? (top[1] > 0 ? 'back (+y)' : 'front (-y)') : ''].filter(Boolean);
  return `leans ${r1(angle)}° from upright, its top towards the ${ways.join(' and ')}`;
}

/** Whether two boxes touch or overlap. */
const near = (a: Bounds, b: Bounds): boolean => [0, 1, 2].every((i) => a.min[i] <= b.max[i] + 1e-3 && b.min[i] <= a.max[i] + 1e-3);

/** Two objects that run into each other, by their ids, and how much of the smaller one's box the overlap takes up. */
export interface Clash {
  pair: [string, string];
  share: number;
}

/** The objects that run into each other. Those with no inside to measure are passed over. */
export function clashes(b: Bench, scene: Scene): Clash[] {
  const volume = (box: Bounds): number => boundsSize(box).reduce((v, s) => v * s, 1);
  const solids = scene.filter((n) => !n.hole && n.type !== 'picture' && !b.isOpen(n)).map((node) => ({ node, box: b.boundsOf(node) }));
  const out: Clash[] = [];
  for (const [i, a] of solids.entries()) {
    for (const o of solids.slice(i + 1)) {
      if (!near(a.box, o.box)) continue;
      const shared = measure([a.node, o.node], true);
      if (shared && Math.min(...boundsSize(shared)) > 0.02) out.push({ pair: [a.node.id, o.node.id], share: volume(shared) / Math.min(volume(a.box), volume(o.box)) });
    }
  }
  return out;
}

/** Begins the stand-in for the name of an object that is no part of the request, whose own name is not the model's to know. */
const OUTSIDE = '\u0000';

/**
 * The facts, one line each. With `changed`, only what has to do with those objects, and which of the others have come to
 * hang in the air.
 */
export function report(b: Bench, changed?: Set<string>): string[] {
  const out: string[] = [];
  const told = (n: SceneNode): boolean => !changed || changed.has(n.id);
  const solids = b.scene.filter((n) => !n.hole);
  const boxes = new Map(solids.map((n) => [n, b.boundsOf(n)]));
  const open = new Set(solids.filter((n) => b.isOpen(n)));
  // A picture has no body to run into, and is looked at on its own alone.
  const bodied = solids.filter((n) => n.type !== 'picture');
  const LOWER = 0.05;
  /** Whether `n`, let down a little, meets `o`. Where one has no inside to measure, their boxes have to do. */
  const restsOn = (n: SceneNode, o: SceneNode): boolean => {
    const box = boxes.get(n)!;
    if (o === n || !near({ min: [box.min[0], box.min[1], box.min[2] - LOWER], max: box.max }, boxes.get(o)!)) return false;
    return open.has(n) || open.has(o) || measure([{ ...n, pos: [n.pos[0], n.pos[1], n.pos[2] - LOWER] }, o], true) !== null;
  };
  const tell = (nodes: Scene, depth: number): void => {
    for (const n of nodes) {
      const leaning = depth || told(n) ? lean(n) : null;
      if (leaning) out.push(`"${n.name}" ${leaning}.`);
      if (n.type === 'group' && depth < 3 && (depth || told(n))) tell(n.children, depth + 1);
    }
  };
  for (const n of solids) {
    const box = boxes.get(n)!;
    if (n.type !== 'picture' && box.min[2] > 0.05 && !bodied.some((o) => restsOn(n, o))) out.push(`"${n.name}" hangs ${r1(box.min[2])} mm above the plate with nothing under it.`);
    if (!told(n)) continue;
    out.push(`"${n.name}" is ${boundsSize(box).map(r1).join(' × ')} mm, from z = ${r1(box.min[2])} to ${r1(box.max[2])}.`);
    const { mesh } = exportNodes([n], false);
    const count = bodies(mesh.positions, mesh.triangles);
    if (count > 1 && n.type !== 'text') out.push(`"${n.name}" is ${count} separate bodies that do not touch.`);
    if (box.min[2] < -0.01) out.push(`"${n.name}" goes ${r1(-box.min[2])} mm below the plate.`);
    if (open.has(n)) out.push(`"${n.name}" is an open mesh, not watertight: nothing can be cut from it, and what runs into it cannot be measured, so go by the picture.`);
    for (const other of bodied) {
      // Each pair once: from the first of the two that is told about.
      if (other === n || n.type === 'picture' || open.has(n) || open.has(other) || (told(other) && solids.indexOf(other) < solids.indexOf(n)) || !near(box, boxes.get(other)!)) continue;
      const shared = measure([n, other], true);
      if (shared && Math.min(...boundsSize(shared)) > 0.02) out.push(`"${n.name}" and "${other.name}" run into each other.`);
    }
    if (n.type !== 'group' || n.overlap || open.has(n)) continue;
    const members = b.membersOf(n);
    const own = members.filter((c) => !c.hole && c.type !== 'picture');
    const all = b.extent(own);
    for (const hole of members.filter((c) => c.hole)) {
      const solid = { ...hole, hole: false };
      if (!own.some((s) => measure([solid, s], true))) {
        out.push(`The hole "${hole.name}" cuts nothing: it does not meet the solid.`);
        continue;
      }
      const h = b.boundsOf(hole);
      const sides = (['left', 'front', 'bottom'] as const).flatMap((low, i) => [...(h.min[i] < all.min[i] - 1e-3 ? [low] : []), ...(h.max[i] > all.max[i] + 1e-3 ? [(['right', 'back', 'top'] as const)[i]] : [])]);
      const deep = (side: string): number => {
        const i = ['left', 'front', 'bottom', 'right', 'back', 'top'].indexOf(side);
        return i < 3 ? h.max[i] - all.min[i] : all.max[i - 3] - h.min[i - 3];
      };
      // A seat or a recess has a depth of its own, which is less where the part stands out of the surface.
      const past = (open: string[]): string =>
        open.map((side) => {
          const i = ['left', 'front', 'bottom', 'right', 'back', 'top'].indexOf(side);
          return `; its own ${side} end is ${r1(i < 3 ? all.min[i] - h.min[i] : h.max[i - 3] - all.max[i - 3])} mm outside the surface there`;
        }).join('');
      out.push(`The hole "${hole.name}" ${sides.length ? `comes out of the ${sides.join(', ')} of the object` : 'comes out of no outer side of the object'}${sides.length === 1 ? ` and is ${r1(deep(sides[0]))} mm deep from there` : ''}${hole.type === 'part' ? past(sides) : ''}.`);
    }
  }
  // The boxes of an open mesh meet long before it does: no word on those.
  const touches = (n: SceneNode, o: SceneNode): boolean => (told(n) || told(o)) && !open.has(n) && !open.has(o) && !(o.type === 'part' && n.type === 'part') && restsOn(n, o);
  const touching = bodied.filter((n) => !n.name.startsWith(OUTSIDE) && bodied.some((o) => !o.name.startsWith(OUTSIDE) && touches(n, o)));
  if (touching.length > 1) out.push(`${touching.map((n) => `"${n.name}"`).join(', ')} touch but are separate objects: if they are one thing, group them.`);
  for (const n of b.scene.filter((x) => x.hole && told(x))) out.push(`The hole "${n.name}" is in no group, so it cuts nothing.`);
  tell(b.scene, 0);
  return out;
}

/** The most facts a model is given: past this the ones that matter are lost among the rest. */
const MOST_FACTS = 60;
const isSize = (fact: string): boolean => / mm, from z = /.test(fact);

/**
 * What there is to say of the design as it was changed: of what is new or different, and what came of it for the rest.
 * `around` is what stands there and is no part of the request.
 */
export function review(made: Bench, had: Bench, around: Scene = []): string[] {
  const outside = around.map((n, i) => ({ ...n, name: `${OUTSIDE}${i}` }));
  const [now, before] = [made, had].map((b) => {
    if (!outside.length) return b;
    const whole = Object.create(b) as Bench;
    whole.scene = [...b.scene, ...outside];
    return whole;
  });
  const was = new Map(before.scene.map((n) => [n.id, JSON.stringify(n)]));
  const changed = new Set(now.scene.filter((n) => was.get(n.id) !== JSON.stringify(n)).map((n) => n.id));
  const gone = before.scene.filter((n) => !now.scene.some((x) => x.id === n.id)).map((n) => n.id);
  const old = new Set(before.scene.length ? report(before, new Set([...changed, ...gone])) : []);
  /** The object outside that a fact is a clash with. Grouped or not, what ran into it before is nothing new. */
  const clash = (f: string): string | undefined => (f.endsWith('run into each other.') ? /\u0000\d+/.exec(f)?.[0] : undefined);
  const clashes = new Set([...old].map(clash).filter(Boolean));
  const wasSo = (f: string): boolean => old.has(f) || clashes.has(clash(f));
  const others = new Set(now.scene.filter((n) => !changed.has(n.id)).map((n) => `"${n.name}" hangs`));
  const facts = report(now, changed)
    // What an object that was left alone did before is nothing new.
    .filter((f) => !old.has(f) || !others.has(f.slice(0, f.indexOf(' hangs') + 6)))
    .map((f) => (wasSo(f) ? `${f} (It was so before the request: leave it.)` : f))
    .map((f) => f.replace(/"\u0000\d+"/g, 'an object outside the request').replace(/^an /, 'An '))
    .filter((f, i, all) => all.indexOf(f) === i);
  // Too many: the faults come first, then the sizes.
  const kept = facts.length > MOST_FACTS ? [...facts.filter((f) => !isSize(f)), ...facts.filter(isSize)].slice(0, MOST_FACTS) : facts;
  if (facts.length > kept.length) kept.push(`${facts.length - kept.length} more findings are left out: look at single objects with look.`);
  const same = made.scene.length - changed.size;
  if (same) kept.push(`${same} other ${same === 1 ? 'object is' : 'objects are'} as before the request.`);
  return kept;
}

// --- where it changed --------------------------------------------------------

/** What a design is made of, out of its groups and where it stands. */
function pieces(b: Bench, nodes: Scene, into = new Map<string, { node: SceneNode; same: string }>()): Map<string, { node: SceneNode; same: string }> {
  const round = (_: string, v: unknown): unknown => (typeof v === 'number' ? Math.round(v * 1e3) / 1e3 : v);
  for (const n of nodes) {
    if (n.type === 'group') {
      // Of a group itself only the finish of its edges is its own.
      into.set(n.id, { node: n, same: JSON.stringify(n.edges ?? [], round) });
      pieces(b, b.membersOf(n), into);
    } else into.set(n.id, { node: n, same: JSON.stringify(n, round) });
  }
  return into;
}

const across = (b: Bounds): number => Math.hypot(...boundsSize(b));

/** The box round what a request changed, where that is small beside the whole; null where a look at the whole will do. */
export function spotOf(now: Bench, before: Bench): Bounds | null {
  const solids = now.scene.filter((n) => !n.hole);
  if (!solids.length || !before.scene.length) return null;
  const [is, was] = [pieces(now, now.scene), pieces(before, before.scene)];
  const differs = (a: typeof is, b: typeof is): SceneNode[] => [...a].filter(([id, p]) => (b.has(id) ? b.get(id)!.same !== p.same : p.node.type !== 'group')).map(([, p]) => p.node);
  const boxes = [...differs(is, was).map(now.boundsOf), ...differs(was, is).map(before.boundsOf)];
  if (!boxes.length) return null;
  const spot = unionBounds(boxes);
  return across(spot) < 0.35 * across(now.extent()) ? spot : null;
}

// --- pictures ----------------------------------------------------------------

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function png(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(data.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    let c = 0xffffffff;
    for (const byte of out.subarray(4, 8 + data.length)) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
    view.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
    return out;
  };
  const size = new Uint8Array(13);
  const view = new DataView(size.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  size.set([8, 2, 0, 0, 0], 8);
  const rows = new Uint8Array(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) rows.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk('IHDR', size), chunk('IDAT', zlibSync(rows)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The design in one picture: six views of it (`VIEWS`), or with a `spot` three of it and six of that place (`CLOSE`).
 * `alone` leaves out the views of the whole. Close up, only what reaches into the place is drawn.
 */
export function picture(b: Bench, spot: Bounds | null = null, alone = false, side = 320): Uint8Array | null {
  const solids = b.scene.filter((n) => !n.hole);
  if (!solids.length) return null;
  const s = Math.SQRT1_2;
  // For each view: right, up, and towards the eye.
  const turn = (az: number, el: number): number[][] => {
    const [ca, sa, ce, se] = [Math.cos(az), Math.sin(az), Math.cos(el), Math.sin(el)];
    return [[-sa, ca, 0], [-se * ca, -se * sa, ce], [ce * ca, ce * sa, se]];
  };
  const [corner, front, right, above] = [turn(-Math.PI / 3.2, Math.PI / 6), turn(-Math.PI / 2, 0), turn(0, 0), turn(-Math.PI / 2, Math.PI / 2)];
  const around = (box: Bounds, room: number) => ({ c: [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2), reach: Math.max(0.5, (across(box) / 2) * room) });
  const meshes = solids.map((n) => ({ box: b.boundsOf(n), color: [1, 3, 5].map((i) => parseInt((n.type === 'group' && n.mixed ? '#5fb3ae' : n.color).slice(i, i + 2), 16)), mesh: exportNodes([n], false).mesh }));
  const six = (at: { c: number[]; reach: number }, drawn: typeof meshes) => [corner, front, right, above, front, right].map((view, i) => ({ view, cut: i > 3, ...at, drawn }));
  const whole = around(b.extent(), 1);
  const close = spot && around(spot, 1.5);
  const panels = [
    ...(close && alone ? [] : close ? [corner, front, above].map((view) => ({ view, cut: false, ...whole, drawn: meshes })) : six(whole, meshes)),
    ...(close ? six(close, meshes.filter((m) => [0, 1, 2].every((i) => m.box.min[i] <= close.c[i] + close.reach && m.box.max[i] >= close.c[i] - close.reach))) : []),
  ];
  const rows = panels.length / 3;
  const rgb = new Uint8Array(side * side * panels.length * 3).fill(246);
  panels.forEach(({ view, cut, c, reach, drawn }, v) => {
    const scale = (side / 2 - 12) / reach;
    const [ox, oy] = [(v % 3) * side, Math.floor(v / 3) * side];
    const depth = new Float32Array(side * side).fill(-Infinity);
    for (const { mesh, color } of drawn) {
      const p = mesh.positions;
      const q = new Float32Array(p.length);
      for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) q[i + k] = view[k][0] * (p[i] - c[0]) + view[k][1] * (p[i + 1] - c[1]) + view[k][2] * (p[i + 2] - c[2]);
      for (let t = 0; t < mesh.triangles.length; t += 3) {
        const [a, d, e] = [0, 1, 2].map((k) => mesh.triangles[t + k] * 3);
        const [x0, y0, x1, y1, x2, y2] = [a, d, e].flatMap((i) => [side / 2 + q[i] * scale, side / 2 - q[i + 1] * scale]);
        const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
        // Cut open, the inside of a surface is seen where the cut goes through material.
        if (area === 0 || (area > 0 && !cut)) continue;
        const u = [q[d] - q[a], q[d + 1] - q[a + 1], q[d + 2] - q[a + 2]];
        const w = [q[e] - q[a], q[e + 1] - q[a + 1], q[e + 2] - q[a + 2]];
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        const light = 0.42 + 0.58 * Math.max(0, (n[0] * -0.35 + n[1] * 0.55 + n[2] * s) / (Math.hypot(...n) || 1));
        for (let y = Math.max(0, Math.floor(Math.min(y0, y1, y2))); y <= Math.min(side - 1, Math.ceil(Math.max(y0, y1, y2))); y++) {
          for (let x = Math.max(0, Math.floor(Math.min(x0, x1, x2))); x <= Math.min(side - 1, Math.ceil(Math.max(x0, x1, x2))); x++) {
            const l1 = ((x - x0) * (y2 - y0) - (x2 - x0) * (y - y0)) / area;
            const l2 = ((x1 - x0) * (y - y0) - (x - x0) * (y1 - y0)) / area;
            if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue;
            const z = q[a + 2] + l1 * u[2] + l2 * w[2];
            if (z <= depth[y * side + x] || (cut && z > 1e-3)) continue;
            depth[y * side + x] = z;
            const at = ((y + oy) * side * 3 + x + ox) * 3;
            for (let k = 0; k < 3; k++) rgb[at + k] = area > 0 ? [214, 72, 60][k] : color[k] * light;
          }
        }
      }
    }
    // A line wherever the depth jumps or bends: two level faces at different heights look the same without.
    const bend = (i: number, by: number): boolean => {
      const [l, m, r] = [depth[i - by], depth[i], depth[i + by]];
      return m > -Infinity && (l === -Infinity || r === -Infinity || Math.abs(l + r - 2 * m) > reach * 0.012);
    };
    for (let y = 1; y < side - 1; y++) for (let x = 1; x < side - 1; x++) if (bend(y * side + x, 1) || bend(y * side + x, side)) rgb.fill(40, ((y + oy) * side * 3 + x + ox) * 3, ((y + oy) * side * 3 + x + ox) * 3 + 3);
  });
  const line = (x: number, y: number): void => void rgb.fill(190, (y * side * 3 + x) * 3, (y * side * 3 + x) * 3 + 3);
  for (let y = 0; y < side * rows; y++) for (const x of [side, side * 2]) line(x, y);
  for (let row = 1; row < rows; row++) for (let x = 0; x < side * 3; x++) line(x, row * side);
  return png(side * 3, side * rows, rgb);
}
