import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { geomKey } from '../model/geomKey';
import { apply, boundsSize, builtSize, lastStep, nodeMatrix } from '../model/math';
import { dissolve, makeGroup, regroup, ungroup } from '../model/ops';
import type { EdgeSet, EdgeSpot, GroupNode, ImportNode, PartNode, SceneNode, ShapeKind, ShapeNode, Vec3 } from '../model/types';
import { getGenerator } from '../parts/generators';
import { defaultParams as partDefaults } from '../parts/generators/types';
import { meshProperties } from '../robot/inertia';
import { wheelParts } from '../robot/wheels';
import { meshAsset } from '../worker/importing';
import { build, clearCache, edgeLines, exportColored, exportNodes, initKernel, measure, partBox, robotGeometry, setAssets } from './kernel';
import { linesAt } from './edges';
import { defaultParams, shapeDef } from './shapes';
import { skinOf } from './skin';

beforeAll(async () => {
  await initKernel();
});
afterAll(() => clearCache());

let nextId = 1;
function shape(kind: ShapeKind, over: Partial<ShapeNode> = {}): ShapeNode {
  const def = shapeDef(kind);
  return { id: `n${nextId++}`, name: def.name, pos: [0, 0, 0], rot: [0, 0, 0], hole: false, color: '#8fa3bf', type: 'shape', shape: kind, params: defaultParams(kind), size: def.defaultSize, ...over };
}
const box = (size: Vec3, over: Partial<ShapeNode> = {}) => shape('box', { size, ...over });
const rod = (size: Vec3, over: Partial<ShapeNode> = {}) => shape('cylinder', { size, params: { ...defaultParams('cylinder'), sides: 96 }, ...over });
const group = (children: SceneNode[], over: Partial<GroupNode> = {}): GroupNode => ({ ...makeGroup(children, measure(children, over.overlap)!, 'Group', { overlap: over.overlap }), ...over });
const make = (node: SceneNode) => build(geomKey(node), node);
/** Volume at the object's own size: most are built at another and drawn scaled. */
const volume = (node: SceneNode) => {
  const built = builtSize(node);
  return make(node).volume * node.size.reduce((v, s, i) => (v * s) / built[i], 1);
};

/** The edges of an object on which every point passes `on`, in its own frame. */
const spots = (node: SceneNode, on: (p: Vec3) => boolean): EdgeSpot[] =>
  edgeLines(node)!
    .filter(({ points }) => Array.from({ length: points.length / 3 }, (_, i) => [...points.subarray(i * 3, i * 3 + 3)] as Vec3).every(on))
    .map((l) => l.spot);
const finish = <T extends SceneNode>(node: T, on: (p: Vec3) => boolean, size: number, style: EdgeSet['style'] = 'round'): T => {
  const found = spots(node, on);
  expect(found.length).toBeGreaterThan(0);
  return { ...node, edges: [...(node.edges ?? []), { style, size, spots: found }] };
};
/** A part as its settings have it at first. */
function part(id: string): PartNode {
  const node: PartNode = { id: `n${nextId++}`, name: id, pos: [0, 0, 0], rot: [0, 0, 0], hole: false, color: '#8fa3bf', type: 'part', part: id, params: partDefaults(getGenerator(id)!), natural: [1, 1, 1], size: [1, 1, 1] };
  const size = boundsSize(partBox(node)!);
  return { ...node, natural: size, size };
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;

/** Area between a square corner and the quarter circle that rounds it. */
const corner = (r: number) => r * r * (1 - Math.PI / 4);
/** Volume of that section turned round an axis `radius` from the corner (Pappus); its middle is 0.2234 r in from it. */
const ring = (radius: number, r: number, way: 1 | -1) => 2 * Math.PI * (radius + way * 0.22339 * r) * corner(r);

describe('the edges of an object', () => {
  it('are one for each side of a box, and one for the whole of a rim or a rounded outline', () => {
    expect(edgeLines(box([20, 30, 10]))).toHaveLength(12);
    expect(edgeLines(rod([20, 20, 30]))).toHaveLength(2);
    expect(edgeLines(box([20, 30, 10], { params: { radius: 0 } }))).toHaveLength(12);
    const slot = group([rod([10, 10, 5], { pos: [-10, 0, 0] }), rod([10, 10, 5], { pos: [10, 0, 0] }), box([20, 10, 5])]);
    expect(edgeLines(slot)).toHaveLength(2);
    expect(edgeLines(shape('sphere'))).toHaveLength(0);
  });
});

describe('finished edges', () => {
  it('round an edge of a box to a radius, and cut one straight', () => {
    const b = box([20, 30, 10]);
    const at = (p: Vec3) => near(p[0], 10) && near(p[2], 5);
    expect(make(finish(b, at, 3)).volume).toBeCloseTo(6000 - 30 * corner(3), 0);
    expect(make(finish(b, at, 3, 'chamfer')).volume).toBeCloseTo(6000 - 30 * 4.5, 2);
    expect(make(finish(b, at, 3)).watertight).toBe(true);
  });

  it('round the rim of a cylinder and of a hole, and fill the foot of a boss', () => {
    const r = rod([20, 20, 30]);
    const within = (got: number, want: number) => expect(Math.abs(got / want - 1)).toBeLessThan(0.02);
    within(volume(r) - make(finish(r, (p) => near(p[2], 15), 3)).volume, ring(10, 3, -1));
    const plate = group([box([40, 40, 10]), rod([12, 12, 20], { hole: true })]);
    const inRim = (p: Vec3) => near(p[2], 5) && Math.hypot(p[0], p[1]) < 7;
    within(make(plate).volume - make(finish(plate, inRim, 2)).volume, ring(6, 2, 1));
    const boss = group([box([40, 40, 10]), rod([12, 12, 20], { pos: [0, 0, 10] })]);
    const foot = (p: Vec3) => near(p[2], -2.5) && Math.hypot(p[0], p[1]) < 7;
    within(make(finish(boss, foot, 2)).volume - make(boss).volume, ring(6, 2, 1));
  });

  it('leave a face that ends an edge as it was: a slant, a plate it stands on, a round wall', () => {
    // A bar cut off at 45 degrees: the round goes all the way to the slant.
    const slant = group([box([20, 20, 40]), box([60, 60, 40], { rot: [0, 45, 0], pos: [0, 0, 40], hole: true })]);
    const upright = (p: Vec3) => near(p[0], -10) && near(p[1], 10);
    const cut = make(finish(slant, upright, 3));
    expect(edgeCount(finish(slant, upright, 3))).toBeLessThan(200);
    expect(cut.volume).toBeLessThan(make(slant).volume);
    // An upright edge standing on a plate: the plate keeps its top.
    const block = group([box([40, 40, 10]), box([20, 20, 20], { pos: [0, 0, 15] })]);
    const standing = (p: Vec3) => near(p[0], 10) && near(p[1], 10);
    expect(make(finish(block, standing, 3)).volume).toBeCloseTo(make(block).volume - 20 * corner(3), 0);
    // A rib running into a round post: what is taken is the rib's alone.
    const rib = group([rod([20, 20, 20]), box([40, 6, 10], { pos: [20, 0, 0] })]);
    const top = (p: Vec3) => near(p[2], 5) && near(p[1], 3);
    const length = make(rib).bounds.max[0] - make(rib).bounds.min[0] - 10 - Math.sqrt(100 - 9);
    const taken = make(rib).volume - make(finish(rib, top, 2)).volume;
    expect(taken).toBeGreaterThan(length * corner(2) * 0.99);
    expect(taken).toBeLessThan(length * corner(2) * 1.03);
  });

  it('follow a curved face: the foot of a dome rolls the ball up its side', () => {
    const dome = shape('dome', { size: [40, 40, 20], params: { sides: 128 } });
    const done = make(finish(dome, (p) => near(p[2], -10), 3));
    // The ball inside the dome, on the floor and against the wall: its middle is 17 mm from the dome's, 3 mm up.
    const out = Math.sqrt(17 ** 2 - 3 ** 2);
    const lowest = Math.max(...points(done.render.positions).filter((p) => p[2] < -9.99).map((p) => Math.hypot(p[0], p[1])));
    expect(lowest).toBeCloseTo(out, 1);
    expect(done.volume).toBeLessThan(volume(dome));
  });

  it('leave the faces beside them whole: no line is drawn down a wall or across a top', () => {
    // How much line is drawn in all: circles round, and nothing besides.
    const circle = (r: number) => 2 * Math.PI * r;
    const drawn = (node: SceneNode, want: number) => expect(Math.abs(lineLength(node) / want - 1)).toBeLessThan(0.01);
    const r = rod([20, 20, 30]);
    const top = (p: Vec3) => near(p[2], 15);
    drawn(finish(r, top, 2), circle(10));
    drawn(finish(r, top, 2, 'chamfer'), 2 * circle(10) + circle(8));
    const oval = { ...finish(r, top, 2, 'chamfer'), size: [40, 20, 30] as Vec3 };
    // Two ovals of 40 by 20 and one of 36 by 16, by Ramanujan's formula.
    const ellipse = (a: number, b: number) => Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
    drawn(oval, 2 * ellipse(20, 10) + ellipse(18, 8));
    const boss = group([box([60, 40, 12]), rod([20, 20, 40], { pos: [0, 0, 14] })]);
    const post = (p: Vec3) => Math.hypot(p[0], p[1]) < 10.1;
    const plate = 4 * (60 + 40 + 12);
    drawn(finish(boss, post, 2), plate);
    drawn(finish(boss, post, 2, 'chamfer'), plate + 2 * circle(10) + circle(8) + circle(12));
  });

  it('stay the size they are and on their edge when the object is resized, and move with it', () => {
    const b = finish(box([20, 30, 10]), (p) => near(p[0], 10) && near(p[2], 5), 3);
    const larger = { ...b, size: [50, 30, 25] as Vec3 };
    expect(make(larger).volume).toBeCloseTo(50 * 30 * 25 - 30 * corner(3), 0);
    expect(make(larger).outcomes).toMatchObject([{ missing: 0, largest: 24.99 }]);
    expect(geomKey({ ...b, pos: [5, 5, 5], rot: [0, 0, 30] })).toBe(geomKey(b));
    expect(geomKey(larger)).not.toBe(geomKey(b));
  });

  it('find a rim again after its number of sides was changed, and say when an edge is gone', () => {
    const r = finish(rod([20, 20, 30]), (p) => near(p[2], 15), 3);
    expect(make({ ...r, params: { ...r.params, sides: 24 } }).outcomes![0].missing).toBe(0);
    const b = finish(box([20, 30, 10], { params: { radius: 0 } }), (p) => near(p[0], 10) && near(p[1], 15), 1);
    const rounded = make({ ...b, params: { radius: 4 } });
    expect(rounded.outcomes).toMatchObject([{ missing: 1, largest: 0 }]);
    expect(rounded.volume).toBeCloseTo(make({ ...b, edges: undefined, params: { radius: 4 } }).volume, 3);
  });

  it('are held to the largest size that fits, by the faces beside them and by edges finished alike', () => {
    const b = box([20, 30, 10]);
    const one = make(finish(b, (p) => near(p[0], 10) && near(p[2], 5), 50));
    expect(one.outcomes![0].largest).toBeCloseTo(10, 1);
    const both = make(finish(b, (p) => near(p[2], 5) && near(Math.abs(p[1]), 15), 50, 'chamfer'));
    expect(both.outcomes![0].largest).toBeCloseTo(10, 1);
    const rim = make(finish(rod([20, 20, 30]), (p) => near(p[2], 15), 50));
    expect(rim.outcomes![0].largest).toBeCloseTo(10, 1);
    for (const r of [one, both, rim]) expect(r.watertight).toBe(true);
  });

  it('meet at a corner, and take in every edge of a box at once', () => {
    const all = make(finish(box([20, 20, 20]), () => true, 3));
    expect(all.outcomes).toMatchObject([{ missing: 0, largest: 9.99 }]);
    // Between a box rounded with balls in its corners and one with nothing but its edges cut off square.
    expect(all.volume).toBeLessThan(8000 - 12 * 14 * corner(3));
    expect(all.volume).toBeGreaterThan(8000 - 12 * 20 * corner(3));
  });

  it('work on parts, each edge to the size it says it can have', () => {
    // A thread has faces too thin to follow, and a belt's teeth end on a slant: an edge there has room for less than its faces are wide.
    for (const id of ['inch-bolt', 'belt-section', 'spur']) {
      const node = part(id);
      const plain = make(node).volume;
      const lines = edgeLines(node)!;
      for (let i = 0; i < lines.length; i += Math.ceil(lines.length / 18)) {
        const built = make({ ...node, edges: [{ style: 'round', size: i % 2 ? 1 : 0.5, spots: [lines[i].spot] }] });
        expect(built.watertight).toBe(true);
        const [{ missing, largest }] = built.outcomes!;
        expect(missing).toBe(0);
        if (largest > 0.05) expect(built.volume, `${id} ${i}`).not.toBe(plain);
      }
    }
  });

  it('work on fine detail', () => {
    const b = finish(rod([20, 20, 30]), (p) => near(p[2], 15), 3);
    const [plain, fine] = [exportNodes([b], false), exportNodes([b], false, true)];
    expect(fine.mesh.triangles.length).toBeGreaterThan(plain.mesh.triangles.length * 1.5);
    expect(fine.volume).toBeCloseTo(plain.volume, -1);
  });

  it('keep the colors of a mixed group, on the plate and by color in an export', () => {
    const red = box([40, 40, 10], { color: '#ff0000' });
    const blue = rod([12, 12, 20], { pos: [0, 0, 10], color: '#0000ff' });
    const g = finish(finish(group([red, blue], { mixed: true }), (p) => near(p[2], 12.5), 2), (p) => near(p[2], -2.5) && Math.hypot(p[0], p[1]) < 7, 2);
    const { faces } = make(g);
    expect([...faces!.source].every((x) => x < faces!.sources.length)).toBe(true);
    const parts = exportColored([g]).objects[0].parts;
    expect(parts.map((p) => p.color).sort()).toEqual(['#0000ff', '#ff0000']);
    expect(parts.reduce((v, p) => v + meshProperties(p.mesh).volume, 0)).toBeCloseTo(make(g).volume, 1);
  });

  it('keep their size and place through a group taken apart and put back, and grow with one ungrouped at a larger size', () => {
    const boss = () => group([box([60, 40, 12]), rod([20, 20, 40], { pos: [0, 0, 14] })], { pos: [7, -3, 20], rot: [0, 0, 30] });
    const foot = (p: Vec3) => Math.hypot(p[0], p[1]) < 10.1 && p[2] < 0;
    const inner = finish(boss(), foot, 3);
    // Taken apart to edit inside, and put back as it was.
    const apart = dissolve([inner], [inner.id, inner.children[1].id]);
    const [back] = regroup(apart.scene, apart.layers, (n) => measure([n])!) as GroupNode[];
    expect(back.edges![0].size).toBe(3);
    expect(make(back).outcomes).toMatchObject([{ missing: 0 }]);
    expect(volume(back)).toBeCloseTo(volume(inner), 1);
    // A group round it at twice the size, ungrouped: what was 3 mm is 6 mm, as it was drawn.
    const outer = group([inner, box([5, 5, 5], { pos: [80, 0, 0] })]);
    const twice = { ...outer, size: outer.size.map((v) => v * 2) as Vec3 };
    const freed = ungroup(twice)[0];
    expect(freed.edges![0].size).toBe(6);
    expect(volume(freed)).toBeCloseTo(8 * volume(inner), 0);
    // Stretched one way only, the group with the edges is drawn from its parts where they are, and the edges stay 3 mm.
    const parts = ungroup({ ...inner, size: [inner.size[0] * 2, inner.size[1], inner.size[2]] });
    expect(parts[0].size[0]).toBeCloseTo(120, 6);
  });

  it('leave a picture on a group where it was, and a wheel a wheel of its size', () => {
    const picture: SceneNode = { id: 'pic', name: 'Picture', type: 'picture', asset: 'a', mapping: 'flat', angle: 0, pos: [0, 0, 6], rot: [0, 0, 0], natural: [10, 10, 1], size: [10, 10, 1], hole: false, color: '#ffffff' };
    const plain = { ...group([box([60, 40, 12])]) };
    plain.children = [...plain.children, picture];
    const wide = { ...plain, size: [120, 40, 12] as Vec3 };
    const cut = finish(wide, (p) => near(p[2], 6), 2);
    const place = (n: SceneNode, at: Vec3) => {
      const skin = skinOf(n) as Extract<ReturnType<typeof skinOf>, { kind: 'stickers' }>;
      return apply(nodeMatrix(n), apply(skin.stickers[0].matrix, at));
    };
    for (const at of [[0, 0, 0], [5, 5, 0], [-5, 2, 0]] as Vec3[]) place(cut, at).forEach((v, i) => expect(v).toBeCloseTo(place(wide, at)[i], 6));

    const wheel = part('wheel');
    const big = { ...wheel, size: wheel.size.map((v) => v * 1.5) as Vec3 };
    const rounded = { ...big, edges: [{ style: 'round' as const, size: 0.5, spots: [edgeLines(big)![0].spot] }] };
    expect(wheelParts(rounded)[0].to).toEqual(wheelParts(big)[0].to);
  });

  it('go into a group, scaled with it, and into what a robot collides as', () => {
    const b = finish(box([20, 20, 20]), (p) => near(p[2], 10), 3);
    const g = group([b, box([20, 20, 20], { pos: [40, 0, 0] })]);
    expect(make(g).volume).toBeCloseTo(make(b).volume + 8000, 1);
    const own = finish(g, (p) => near(p[2], -10) && p[0] > 5, 4, 'chamfer');
    const [link] = robotGeometry([own], {}, false);
    expect(link.hulls).toHaveLength(2);
    expect(Math.min(...link.hulls!.map((m) => meshProperties(m).volume))).toBeLessThan(8000);
  });
});

describe('smooth corners', () => {
  const smooth = <T extends SceneNode>(node: T, on: (p: Vec3) => boolean, size: number): T => {
    const n = finish(node, on, size);
    return { ...n, edges: n.edges!.map((e) => ({ ...e, smooth: true })) };
  };
  const all = () => true;
  const outcome = (node: SceneNode) => make(node).outcomes![0];
  /** How many pieces the mesh of an object is in. */
  const pieces = (node: SceneNode): number => {
    const { positions, triangles } = exportNodes([node], false).mesh;
    const parent = Array.from({ length: positions.length / 3 }, (_, i) => i);
    const root = (i: number): number => {
      while (parent[i] !== i) i = parent[i];
      return i;
    };
    for (let t = 0; t < triangles.length; t += 3) for (const k of [1, 2]) parent[root(triangles[t + k])] = root(triangles[t]);
    return new Set([...triangles].map(root)).size;
  };

  it('are balls where every edge of a corner is rounded: a box comes out as one rounded all over', () => {
    const [a, b, c, r] = [20, 30, 10, 3];
    const [x, y, z] = [a - 2 * r, b - 2 * r, c - 2 * r];
    const want = x * y * z + 2 * r * (x * y + y * z + z * x) + Math.PI * r * r * (x + y + z) + (4 / 3) * Math.PI * r ** 3;
    const n = smooth(box([a, b, c]), all, r);
    expect(Math.abs(make(n).volume / want - 1)).toBeLessThan(0.001);
    expect(lineLength(n)).toBe(0);
    expect(outcome(n)).toMatchObject({ largest: 4.99, creased: 0 });
    // At most a cube is a ball.
    expect(Math.abs(make(smooth(box([20, 20, 20]), all, 50)).volume / ((4 / 3) * Math.PI * 1000) - 1)).toBeLessThan(0.005);
  });

  it('leave no crease on any shape with flat faces, whatever its proportions', () => {
    for (const size of [[20, 20, 20], [40, 20, 20], [60, 11, 25]] as Vec3[])
      for (const kind of ['wedge', 'roof', 'pyramid', 'prism'] as ShapeKind[])
        for (const sides of kind === 'pyramid' || kind === 'prism' ? (size[0] < 60 ? [3, 4, 5] : [3, 4]) : [0])
          for (const r of [0.4, 60]) {
            const n = smooth(shape(kind, { size, params: { ...defaultParams(kind), ...(sides ? { sides } : {}) } }), all, r);
            const what = `${kind} ${size.join('x')} ${sides} ${r}`;
            expect(make(n).watertight, what).toBe(true);
            expect(outcome(n).creased, what).toBe(0);
            expect(lineLength(n), what).toBe(0);
            expect(pieces(n), what).toBe(1);
          }
  }, 60_000);

  it('take the crease off two edges that meet at a sharp one, which stays sharp up to them', () => {
    const b = box([20, 30, 10]);
    const top = (p: Vec3) => near(p[2], 5);
    const [creased, round] = [finish(b, top, 3), smooth(b, top, 3)];
    expect(make(round).volume).toBeLessThan(make(creased).volume);
    // The bottom and the four uprights, up to where the round starts; no line across the corners.
    expect(lineLength(round)).toBeCloseTo(2 * (20 + 30) + 4 * 7, 1);
    expect(lineLength(creased)).toBeGreaterThan(lineLength(round) + 10);
  });

  it('carry the foot of a block and the rim of a pocket round their corners, sharp or rounded', () => {
    const block = group([box([40, 40, 10]), box([20, 20, 20], { pos: [0, 0, 15] })]);
    const inside = (p: Vec3) => Math.abs(p[0]) < 11 && Math.abs(p[1]) < 11;
    const foot = (p: Vec3) => near(p[2], -5) && inside(p);
    const [c, middle] = [corner(3), 0.22339 * 3];
    // Straight along the four sides and, by Pappus, once round the sharp upright edges.
    const turned = 80 * c + 2 * Math.PI * middle * c;
    expect(Math.abs((make(smooth(block, foot, 3)).volume - make(block).volume) / turned - 1)).toBeLessThan(0.01);
    const pocket = group([box([40, 40, 20]), box([20, 20, 20], { pos: [0, 0, 10], hole: true })]);
    const rim = (p: Vec3) => near(p[2], 10) && inside(p);
    expect(Math.abs((make(pocket).volume - make(smooth(pocket, rim, 3)).volume) / turned - 1)).toBeLessThan(0.01);
    for (const n of [smooth(block, all, 2), smooth(pocket, all, 2)]) {
      expect(outcome(n).creased).toBe(0);
      expect(lineLength(n)).toBe(0);
    }
  });

  it('keep the crease at a corner with a curved face, and say so', () => {
    const n = smooth(shape('roundroof'), all, 50);
    expect(outcome(n).creased).toBe(4);
    expect(make(n).watertight).toBe(true);
  });

  it('leave edges with next to no room sharp when others of the set have some', () => {
    const node = part('inch-bolt');
    const n = { ...node, edges: [{ style: 'round' as const, size: 0.3, smooth: true, spots: spots(node, all) }] };
    const { sharp, largest } = outcome(n);
    expect(sharp.length).toBeGreaterThan(0);
    expect(largest).toBeGreaterThanOrEqual(0.1);
    expect(make(n).volume).not.toBe(make(node).volume);
  });

  /** A plate as an imported mesh. */
  const plate = (size: Vec3): ImportNode => {
    const [x, y, z] = size.map((v) => v / 2);
    const at: Vec3[] = [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]];
    const triangles = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
    const { key, asset } = meshAsset({ positions: Float32Array.from(at.flat()), triangles: Uint32Array.from(triangles) });
    setAssets({ [key]: asset });
    return { id: `n${nextId++}`, name: 'plate', pos: [0, 0, 0], rot: [0, 0, 0], hole: false, color: '#8fa3bf', type: 'import', asset: key, natural: size, size };
  };

  it('have the size asked for where it fits on an imported mesh, and stay sharp where not', () => {
    // The edges round its two faces have a side of 1 mm between them; the four uprights have faces of 20 and 40.
    const node = plate([40, 20, 1]);
    const n = { ...node, edges: [{ style: 'round' as const, size: 2, spots: spots(node, all) }] };
    expect(outcome(n)).toMatchObject({ each: true, missing: 0 });
    expect(outcome(n).sharp).toHaveLength(8);
    expect(make(n).volume).toBeCloseTo(800 - (4 - Math.PI) * 4, 1);
    // In a group with it, too; one of this app's own is held to what fits all its edges.
    const both = group([node, shape('box', { size: [5, 5, 5], pos: [0, 0, 2] })]);
    expect(outcome({ ...both, edges: [{ style: 'round', size: 2, spots: spots(both, all) }] }).each).toBe(true);
    const own = shape('box', { size: [40, 20, 1] });
    expect(outcome({ ...own, edges: [{ style: 'round', size: 2, spots: spots(own, all) }] })).toMatchObject({ sharp: [], largest: 0.49 });
    // Asked for more than any has room for, they have what the roomiest has.
    expect(outcome({ ...n, edges: [{ ...n.edges[0], size: 50 }] }).largest).toBeLessThan(11);
  });

  /** The object with the edges it has now, those on which every point passes `on`, finished in a step of their own. */
  const again = <T extends SceneNode>(node: T, on: (p: Vec3) => boolean, size: number, style: EdgeSet['style'] = 'chamfer'): T => {
    const step = lastStep(node) + 1;
    const found = edgeLines(node, step)!.filter(({ points: p }) => points(p).every(on)).map((l) => l.spot);
    expect(found.length).toBeGreaterThan(0);
    return { ...node, edges: [...(node.edges ?? []), { style, size, step, spots: found }] };
  };
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;

  it('made by a chamfer are finished in turn, in a step of their own', () => {
    const cube = box([20, 20, 20]);
    const once = again(cube, ([x, , z]) => near(x, 10) && near(z, 10), 4);
    expect(once.edges![0].step).toBe(0);
    expect(volume(once)).toBeCloseTo(8000 - 8 * 20, 2);
    // The edge between the top and the slope, folded by 45 degrees: a triangle with two sides of 1 mm.
    const twice = again(once, ([x, , z]) => near(x, 6) && near(z, 10), 1);
    expect(make(twice).outcomes).toHaveLength(2);
    expect(make(twice)).toMatchObject({ watertight: true, outcomes: [{ missing: 0 }, { missing: 0, sharp: [] }] });
    expect(volume(twice)).toBeCloseTo(8000 - 8 * 20 - (Math.SQRT1_2 / 2) * 20, 2);
    // A third on that, rounded, at the other side of the slope.
    const thrice = again(twice, ([x, , z]) => near(x, 10) && near(z, 6), 0.5, 'round');
    expect(make(thrice).watertight).toBe(true);
    expect(volume(thrice)).toBeLessThan(volume(twice));
    // The first step is still picked from the sharp cube.
    expect(edgeLines(thrice, 0)).toHaveLength(12);
  });

  it('round a rim that a chamfer made have all the room its faces have', () => {
    // The cut leaves points in the straight sides of the rim, a hair from its corners.
    const once = finish(rod([20, 20, 20]), ([, , z]) => Math.abs(z) > 9.9, 3, 'chamfer');
    const twice = again(once, () => true, 1);
    expect(edgeLines(once, 1)!.map((l) => l.points.length)).toEqual(Array(4).fill(97 * 3));
    // Half the slope each, as the edges at both sides of it are finished.
    expect(make(twice).outcomes![1]).toMatchObject({ missing: 0, sharp: [] });
    expect(make(twice).outcomes![1].largest).toBeCloseTo(Math.hypot(3, 3) / 2, 1);
    expect(make(twice).watertight).toBe(true);
  });

  it('made by a chamfer are found again when it changes a little, and told of when it goes', () => {
    const once = again(box([20, 20, 20]), ([x, , z]) => near(x, 10) && near(z, 10), 4);
    const twice = again(once, ([x, , z]) => near(x, 6) && near(z, 10), 0.5);
    const [first, second] = twice.edges!;
    expect(make({ ...twice, edges: [{ ...first, size: 4.5 }, second] }).outcomes![1]).toMatchObject({ missing: 0, sharp: [] });
    expect(make({ ...twice, edges: [second] }).outcomes![0]).toMatchObject({ missing: 1 });
    // Whatever order the sets are in, each is told of in its place.
    expect(make({ ...twice, edges: [second, first] }).outcomes!.map((o) => o.largest)).toEqual(make(twice).outcomes!.map((o) => o.largest).reverse());
  });

  it('are finished in turn on a group, which keeps the colors of its parts, twice over in another group', () => {
    const pair = group([box([20, 20, 10], { pos: [0, 0, -5] }), box([20, 20, 10], { pos: [0, 0, 5], color: '#ff0000' })]);
    const once = again(pair, ([x, , z]) => near(x, 10) && near(z, 10), 4);
    const twice = again({ ...once, mixed: true }, ([x, , z]) => near(x, 6) && near(z, 10), 1);
    expect(make(twice).watertight).toBe(true);
    const parts = exportColored([twice]).objects.flatMap((o) => o.parts);
    expect(parts).toHaveLength(2);
    const both = group([twice, { ...twice, id: 'other', pos: [40, 0, 0] }], { mixed: true });
    expect(volume(both)).toBeCloseTo(2 * volume(twice), 1);
  });

  it('have fewer facets where they are small, and are as round for it', () => {
    const cube = box([20, 20, 20]);
    const triangles = (size: number) => make(finish(cube, all, size)).triangles;
    expect(triangles(0.2)).toBeLessThan(triangles(3) / 2);
    // Twelve edges, less what they share at the corners: nowhere is the round off by more than a few thousandths of a millimeter.
    const cut = 8000 - volume(finish(cube, all, 0.2));
    expect(cut).toBeGreaterThan((1 - Math.PI / 4) * 0.04 * 12 * 19);
    expect(cut).toBeLessThan((1 - Math.PI / 4) * 0.04 * 12 * 20 * 1.1);
  });

  it('are found again by the spots that name them, at another size too', () => {
    const cube = box([20, 20, 20]);
    const lines = edgeLines(cube)!;
    const named = lines.map((l) => l.spot);
    expect(linesAt(lines, named, cube.size)).toEqual(lines.map((_, i) => i));
    // The same list is not looked for twice; one that names nothing is searched for by where it is, or gone.
    expect(linesAt(lines, named, cube.size)).toBe(linesAt(lines, named, cube.size));
    const near = { at: named[3].at.map((v) => v + 0.001) as Vec3, out: named[3].out };
    expect(linesAt(lines, [near, { at: [0, 0, 0], out: [1, 0, 0] }], cube.size)).toEqual([3, -1]);
  });

  it('are marked where there is next to no room for them, unless none has any', () => {
    expect(edgeLines(plate([40, 20, 1]))!.some((l) => l.tight)).toBe(false);
    expect(edgeLines(plate([40, 20, 0.08]))!.filter((l) => l.tight)).toHaveLength(8);
    expect(edgeLines(plate([0.08, 0.08, 0.08]))!.some((l) => l.tight)).toBe(false);
  });

  it('keep the crease at a corner with next to no room, instead of holding every edge to it', () => {
    // A hipped roof, steep at its ends, whose ridge is two hundredths of a millimeter long.
    const at: Vec3[] = [[-4, -10, -5], [4, -10, -5], [4, 10, -5], [-4, 10, -5], [-0.01, 0, 5], [0.01, 0, 5]];
    const triangles = [0, 2, 1, 0, 3, 2, 0, 1, 5, 0, 5, 4, 1, 2, 5, 2, 3, 4, 2, 4, 5, 3, 0, 4];
    const { key, asset } = meshAsset({ positions: Float32Array.from(at.flat()), triangles: Uint32Array.from(triangles) });
    setAssets({ [key]: asset });
    const roof: ImportNode = { id: `n${nextId++}`, name: 'roof', pos: [0, 0, 0], rot: [0, 0, 0], hole: false, color: '#8fa3bf', type: 'import', asset: key, natural: [8, 20, 10], size: [8, 20, 10] };
    const n = smooth(roof, all, 1);
    expect(outcome(n)).toMatchObject({ creased: 2, unsound: { edges: 0, corners: 0 } });
    expect(outcome(n).largest).toBeGreaterThan(1);
    expect(make(n).watertight).toBe(true);
  });
});

const points = (p: Float32Array): Vec3[] => Array.from({ length: p.length / 3 }, (_, i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
const edgeCount = (node: SceneNode): number => (make(node).edges?.length ?? 0) / 6;
const lineLength = (node: SceneNode): number => {
  const e = make(node).edges!;
  let sum = 0;
  for (let i = 0; i < e.length; i += 6) sum += Math.hypot(e[i + 3] - e[i], e[i + 4] - e[i + 1], e[i + 5] - e[i + 2]);
  return sum;
};
