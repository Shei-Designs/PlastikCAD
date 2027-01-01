// The commands a language model is given, run on a design. Everything is worked out by the app's own geometry code, in
// the geometry worker: nothing else may import this file. The trial in tools/ai runs the very same code.
import { geomKey, textAssetKey } from '../model/geomKey';
import { apply, boundsCenter, boundsSize, boxBounds, builtSize, flipSigns, rotation, tidyVec, unionBounds } from '../model/math';
import type { Bounds } from '../model/math';
import { alignAt, arrayNodes, cloneNode, dissolve, holeGroup, layerMembers, makeGroup, makeShape, mirrorNodes, newId, rotateNodes, solidsOf, ungroup, uniqueName } from '../model/ops';
import type { AlignMode } from '../model/ops';
import { TEXT_FONTS } from '../model/types';
import type { PartNode, Scene, SceneNode, ShapeKind, TextNode, Vec3 } from '../model/types';
import { build, edgeLines, measure, partBox, setAssets } from '../geometry/kernel';
import { PALETTE, SHAPES, clampParams } from '../geometry/shapes';
import { QUALITY } from '../parts/types';
import { GENERATORS } from '../parts/generators';
import { sanitizeParams } from '../parts/generators/types';
import type { ParamDef } from '../parts/generators/types';
import { DEFAULT_FONT, loadFont, outlineOf } from '../text/fonts';
import { CONTROLS } from './controls';
import { picture } from './review';
import { VIEWS } from './views';

export type Args = Record<string, unknown>;
type Axis = 0 | 1 | 2;

/** What is wrong with a command, said to the model so that it can mend it. */
export class Wrong extends Error {}

const axisOf = (v: unknown): Axis => {
  const i = ['x', 'y', 'z'].indexOf(String(v).toLowerCase());
  if (i < 0) throw new Wrong(`axis must be x, y or z, not ${JSON.stringify(v)}`);
  return i as Axis;
};
export const number = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Wrong(`${what} must be a number`);
  return v;
};
export const vec = (v: unknown, what: string): Vec3 => {
  if (!Array.isArray(v) || v.length !== 3) throw new Wrong(`${what} must be three numbers [x, y, z]`);
  return v.map((n) => number(n, what)) as Vec3;
};
const sizeVec = (v: unknown): Vec3 => {
  const size = vec(v, 'size');
  if (size.some((n) => n <= 0)) throw new Wrong('size must be above 0 on every axis');
  return size;
};
const modeOf = (v: unknown, fallback: AlignMode): AlignMode => {
  if (v === undefined || v === null) return fallback;
  if (v !== 'min' && v !== 'center' && v !== 'max') throw new Wrong('a side is min, center or max');
  return v;
};
const colorOf = (v: unknown): string => {
  const text = String(v);
  const named = PALETTE.find((c) => c.name.toLowerCase() === text.toLowerCase());
  if (named) return named.value;
  if (!/^#[0-9a-f]{6}$/i.test(text)) throw new Wrong(`color must be #rrggbb or one of ${PALETTE.map((c) => c.name).join(', ')}`);
  return text.toLowerCase();
};
export const round = (v: number): number => Math.round(v * 100) / 100 || 0;
export const rounded = (v: Vec3): number[] => v.map(round);

const describeParam = (d: ParamDef): Record<string, unknown> => ({
  key: d.key,
  label: d.label,
  ...(d.type === 'number' ? { min: d.min, max: d.max, ...(d.unit ? { unit: d.unit } : {}) } : {}),
  ...(d.type === 'select' ? { options: d.options.map((o) => (o.label === o.value ? o.value : `${o.value} (${o.label})`)) } : {}),
  ...(d.type === 'boolean' ? { type: 'true/false' } : {}),
  default: d.default,
  ...(d.help ? { help: d.help } : {}),
});

/** Up to this many objects are described in full, up to `MOST_LINES` in a line each, and past that by how many of what. */
const IN_FULL = 12;
const MOST_LINES = 60;
const MOST_FOUND = 40;
const COLUMNS = 'id | name | kind | min x, y, z | size x, y, z';
const kindOf = (n: SceneNode): string => (n.type === 'shape' ? n.shape : n.type === 'part' ? `part ${n.part}` : n.type === 'group' ? `group of ${n.children.length}` : n.type);

export class Bench {
  scene: Scene = [];
  /** What the user had selected, for a trial to set up. */
  selection: string[] = [];
  /** What there is to point at. */
  protected controls = CONTROLS;
  /** The questions put to the user. */
  asked: string[] = [];
  /** The controls pointed at, in order. */
  shown: string[] = [];
  /** What the last command shows, as a PNG. */
  sight: Uint8Array | null = null;

  // --- reading ---------------------------------------------------------------

  /** The box round a node in its parent's coordinates, holes included. */
  boundsOf = (node: SceneNode): Bounds => measure([{ ...node, hole: false }]) ?? boxBounds(node);

  pathTo(id: string, nodes: Scene = this.scene): string[] | null {
    for (const n of nodes) {
      if (n.id === id) return [id];
      const below = n.type === 'group' ? this.pathTo(id, n.children) : null;
      if (below) return [n.id, ...below];
    }
    return null;
  }

  node(id: string): SceneNode {
    const path = this.pathTo(id);
    if (!path) throw new Wrong(`there is no object "${id}"`);
    return dissolve(this.scene, path).scene.find((n) => n.id === id)!;
  }

  describe(id: string): Record<string, unknown> {
    const n = this.node(id);
    const b = this.boundsOf(n);
    return {
      id: n.id,
      name: n.name,
      kind: n.type === 'group' ? 'group' : kindOf(n),
      ...(n.hole ? { hole: true } : {}),
      ...(n.locked ? { locked: true } : {}),
      ...(this.isOpen(n) ? { not_watertight: true } : {}),
      box: { min: rounded(b.min), max: rounded(b.max), size: rounded(boundsSize(b)) },
      ...(n.rot.some(Boolean) ? { rotation: rounded(n.rot), own_size: rounded(n.size) } : {}),
      color: n.color,
      ...(n.type === 'text' ? { text: n.text, font: n.font } : {}),
      ...(n.type === 'part' ? { settings: n.params } : {}),
      ...(n.edges?.length ? { finished_edges: n.edges.map((e) => `${e.style === 'round' ? 'fillet' : 'chamfer'} ${e.size} mm on ${e.spots.length}`) } : {}),
      ...(n.type === 'group' ? { mode: n.overlap ? 'intersect' : 'merge', ...(n.children.length > IN_FULL ? { columns: COLUMNS, contains: n.children.map((c) => this.line(c.id)) } : { contains: n.children.map((c) => this.describe(c.id)) }) } : {}),
    };
  }

  /** An object in one line, see `COLUMNS`. */
  line(id: string): string {
    const n = this.node(id);
    const b = this.boundsOf(n);
    return [n.id, n.name, `${kindOf(n)}${n.hole ? ', hole' : ''}${n.locked ? ', locked' : ''}`, rounded(b.min).join(', '), rounded(boundsSize(b)).join(', ')].join(' | ');
  }

  /** What a group holds, where it stands in the design. */
  membersOf(group: SceneNode): SceneNode[] {
    if (group.type !== 'group') return [];
    const { scene } = dissolve([group], [group.id, group.children[0].id]);
    return scene;
  }

  /** The objects in words: as much of each as their number leaves room for. */
  context(): string {
    const many = this.scene.length;
    if (many <= IN_FULL) return JSON.stringify({ objects: this.scene.map((n) => this.describe(n.id)) });
    if (many <= MOST_LINES) return JSON.stringify({ columns: COLUMNS, objects: this.scene.map((n) => this.line(n.id)), note: 'This is an outline. Read the objects you need with look.' });
    const sorts = new Map<string, number>();
    for (const n of this.scene) {
      const sort = `${n.name.replace(/\s*\d+$/, '')} (${n.hole ? 'hole, ' : ''}${kindOf(n)})`;
      sorts.set(sort, (sorts.get(sort) ?? 0) + 1);
    }
    const most = [...sorts].sort((a, b) => b[1] - a[1]);
    const box = unionBounds(this.scene.map(this.boundsOf));
    return JSON.stringify({
      number_of_objects: many,
      box: { min: rounded(box.min), max: rounded(box.max) },
      kinds: most.slice(0, MOST_LINES).map(([sort, n]) => `${n} × ${sort}`),
      ...(most.length > MOST_LINES ? { kinds_left_out: most.length - MOST_LINES } : {}),
      note: 'Too many to list. Get the ones you need with find, then read them with look.',
    });
  }

  /** The volume of what is left standing: every object that is no hole, on its own. */
  volume(nodes: Scene = this.scene): number {
    return nodes
      .filter((n) => !n.hole)
      .reduce((sum, n) => {
        const built = builtSize(n);
        return sum + (build(geomKey(n), n).volume * n.size[0] * n.size[1] * n.size[2]) / (built[0] * built[1] * built[2]);
      }, 0);
  }

  /** Whether the box of an object comes within a distance of another box. */
  private reaches(id: string, box: Bounds, within: number): boolean {
    const b = this.boundsOf(this.node(id));
    return Math.hypot(...[0, 1, 2].map((i) => Math.max(0, b.min[i] - box.max[i], box.min[i] - b.max[i]))) <= within + 1e-3;
  }

  /** Whether a node is, or holds, an imported mesh that is not watertight: it has no inside to measure or to cut. */
  isOpen(node: SceneNode): boolean {
    const imported = (n: SceneNode): boolean => n.type === 'import' || (n.type === 'group' && n.children.some(imported));
    if (!imported(node)) return false;
    try {
      measure([{ ...node, hole: false }], true);
      return false;
    } catch {
      return true;
    }
  }

  /** Whether there is material at a point, as far as it can be told: what has no inside is passed over. */
  solidAt(p: Vec3, nodes: Scene = this.scene.filter((n) => !this.isOpen(n))): boolean {
    const probe: SceneNode = { ...makeShape('box', p), size: [0.05, 0.05, 0.05], pos: p };
    return nodes.some((n) => !n.hole && measure([n, probe], true) !== null);
  }

  /** The box round everything that is no hole. */
  extent(nodes: Scene = this.scene): Bounds {
    return unionBounds(nodes.filter((n) => !n.hole).map(this.boundsOf));
  }

  // --- changing --------------------------------------------------------------

  /** Runs a change on objects that stand together, taking the groups round them apart for it and putting them back. */
  private within(ids: string[], change: (scene: Scene) => Scene): void {
    if (ids.length === 0) throw new Wrong('ids is empty');
    const paths = ids.map((id) => {
      const path = this.pathTo(id);
      if (!path) throw new Wrong(`there is no object "${id}"`);
      return path;
    });
    if (new Set(paths.map((p) => p.slice(0, -1).join('/'))).size > 1) throw new Wrong('these objects are not in the same group: change them one group at a time');
    const { scene, layers } = dissolve(this.scene, paths[0]);
    const before = new Set(scene.map((n) => n.id));
    let out = change(scene);
    for (const layer of [...layers].reverse()) {
      // What the change made beside a member belongs to the group as well.
      const members = out.filter((n) => layer.children.includes(n.id) || (layer === layers[layers.length - 1] && !before.has(n.id)));
      if (!members.length) continue;
      const taken = layerMembers(layer, members);
      const bounds = measure(taken.members, layer.overlap);
      if (!bounds) throw new Wrong('nothing would be left of the group');
      const group = makeGroup(taken.members, bounds, layer.name, { ...layer, hole: taken.hole });
      const at = out.indexOf(members[0]);
      const rest = out.filter((n) => !members.includes(n));
      out = [...rest.slice(0, at), group, ...rest.slice(at)];
    }
    this.scene = out;
  }

  protected ids(args: Args): string[] {
    const ids = args.ids;
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new Wrong('ids must be a list of object ids');
    return [...new Set(ids as string[])];
  }

  /** Moves nodes as one, by rules that each line up one axis. */
  private placed<T extends SceneNode>(nodes: T[], rules: unknown): T[] {
    if (rules === undefined || rules === null) return nodes;
    if (!Array.isArray(rules)) throw new Wrong('place must be a list of rules');
    let out = nodes;
    for (const rule of rules as Args[]) {
      const axis = axisOf(rule.axis);
      const to = rule.to === undefined || rule.to === null || rule.to === 'plate' ? null : String(rule.to);
      const own = unionBounds(out.map(this.boundsOf));
      const mode = modeOf(rule.side, axis === 2 && !to ? 'min' : 'center');
      const target = to ? alignAt(this.boundsOf(this.node(to)), axis, modeOf(rule.to_side, mode)) : 0;
      const shift = target + (rule.offset === undefined || rule.offset === null ? 0 : number(rule.offset, 'offset')) - alignAt(own, axis, mode);
      out = out.map((n) => {
        const pos: Vec3 = [...n.pos];
        pos[axis] += shift;
        return { ...n, pos };
      });
    }
    return out;
  }

  private added(node: SceneNode, args: Args): unknown {
    const standing = { ...node, name: uniqueName(this.scene, args.name ? String(args.name) : node.name) };
    standing.pos = [0, 0, 0];
    standing.pos = [0, 0, -this.boundsOf(standing).min[2]];
    if (args.hole !== undefined && args.hole !== null) standing.hole = Boolean(args.hole);
    if (args.color) standing.color = colorOf(args.color);
    const [placed] = this.placed([standing], args.place);
    this.scene = [...this.scene, placed];
    return this.describe(placed.id);
  }

  private part(node: PartNode, params: Args | undefined): PartNode {
    const def = GENERATORS.find((g) => g.id === node.part)!;
    const known = new Map(def.groups.flatMap((g) => g.params).map((p) => [p.key, p]));
    for (const [key, value] of Object.entries(params ?? {})) {
      const p = known.get(key);
      if (!p) throw new Wrong(`${node.part} has no setting "${key}"; it has ${[...known.keys()].join(', ')}`);
      if (p.type === 'select' && !p.options.some((o) => o.value === value)) throw new Wrong(`${key} is one of ${p.options.map((o) => o.value).join(', ')}`);
      if (p.type === 'number' && (typeof value !== 'number' || value < p.min || value > p.max)) throw new Wrong(`${key} is a number from ${p.min} to ${p.max}`);
    }
    const next: PartNode = { ...node, params: sanitizeParams(def, { ...node.params, ...(params as PartNode['params']) }) };
    const box = partBox(next);
    if (!box) throw new Wrong('the part comes out empty with these settings');
    const natural = boundsSize(box);
    return { ...next, natural, size: natural.map((s, i) => (s * node.size[i]) / node.natural[i]) as Vec3 };
  }

  /** Hands the kernel the outlines of every piece of lettering in the design, which it may have let go of since. */
  async letters(nodes: Scene = this.scene): Promise<void> {
    for (const n of nodes) {
      if (n.type === 'group') await this.letters(n.children);
      if (n.type !== 'text') continue;
      await loadFont(n.font);
      const outline = outlineOf(n);
      if (outline) setAssets({ [textAssetKey(n)]: { kind: 'outline', shapes: outline.shapes } as never });
    }
  }

  private async lettering(text: string, font: string): Promise<{ natural: Vec3 }> {
    if (!TEXT_FONTS.some((f) => f.id === font)) throw new Wrong(`font is one of ${TEXT_FONTS.map((f) => f.id).join(', ')}`);
    await loadFont(font);
    const outline = outlineOf({ text, font, align: 'left' });
    if (!outline) throw new Wrong('this text draws nothing');
    setAssets({ [textAssetKey({ text, font, align: 'left' })]: { kind: 'outline', shapes: outline.shapes } as never });
    return { natural: [outline.size[0], outline.size[1], 1] };
  }

  /** Holes on their own cut nothing, which a model has to be told. */
  private loose(): string[] {
    return this.scene.filter((n) => n.hole).map((n) => n.id);
  }

  async run(name: string, args: Args): Promise<{ ok: boolean; result: unknown }> {
    const kept = this.scene;
    try {
      const result = await this.command(name, args);
      // The user's locks hold whatever the command: an object that is locked comes out of it as it went in.
      const held = kept.find((n) => n.locked && JSON.stringify(n) !== JSON.stringify(this.scene.find((x) => x.id === n.id)));
      if (held) throw new Wrong(`"${held.name}" is locked by the user: leave it as it is, and say so if the request needs it changed`);
      const loose = this.loose();
      return { ok: true, result: { ...(result as object), ...(loose.length && !['look', 'find', 'view'].includes(name) ? { holes_not_grouped_yet: loose } : {}) } };
    } catch (e) {
      this.scene = kept;
      return { ok: false, result: { error: e instanceof Error ? e.message : String(e) } };
    }
  }

  protected async command(name: string, args: Args): Promise<unknown> {
    switch (name) {
      case 'look':
        return args.ids ? { objects: this.ids(args).map((id) => this.describe(id)) } : (JSON.parse(this.context()) as unknown);
      case 'find': {
        const words = args.name ? String(args.name).toLowerCase() : '';
        const beside = args.near ? String(args.near) : '';
        const within = args.within === undefined || args.within === null ? 0 : number(args.within, 'within');
        const at = args.at === undefined || args.at === null ? null : vec(args.at, 'at');
        if (!words && !beside && !at) throw new Wrong('give a name, near or at');
        const from: Bounds | null = beside ? this.boundsOf(this.node(beside)) : at ? { min: at, max: at } : null;
        const found: { id: string; group?: string }[] = [];
        const search = (nodes: Scene, group?: string): void => {
          for (const n of nodes) {
            const named = !words || n.name.toLowerCase().includes(words) || kindOf(n).includes(words);
            if (named && n.id !== beside && (!from || this.reaches(n.id, from, within))) found.push({ id: n.id, ...(group ? { group } : {}) });
            // What is in a group is looked for by name only: by place the group itself is the answer.
            if (words && n.type === 'group') search(n.children, n.id);
          }
        };
        search(this.scene);
        return { found: found.length, columns: `${COLUMNS} | the group it is in`, objects: found.slice(0, MOST_FOUND).map((f) => `${this.line(f.id)}${f.group ? ` | ${f.group}` : ''}`), ...(found.length ? {} : { note: 'The objects you were given hold nothing of that name or place, and another search will not find it. If the user means an object that is not shown, change nothing and tell them to select it as well.' }), ...(found.length > MOST_FOUND ? { note: `Only the first ${MOST_FOUND} are listed: narrow it down.` } : {}) };
      }
      case 'view': {
        const size = args.size === undefined || args.size === null ? 20 : number(args.size, 'size');
        if (size <= 0) throw new Wrong('size must be above 0');
        const at = args.at === undefined || args.at === null ? null : vec(args.at, 'at');
        if (!at && !args.ids) throw new Wrong('give ids or at');
        const box: Bounds = at ? { min: at.map((v) => v - size / 2) as Vec3, max: at.map((v) => v + size / 2) as Vec3 } : unionBounds(this.ids(args).map((id) => this.boundsOf(this.node(id))));
        this.sight = picture(this, box, true);
        if (!this.sight) throw new Wrong('there is nothing to see');
        return { shown: VIEWS };
      }
      case 'add_shape': {
        const def = SHAPES.find((s) => s.kind === args.shape);
        if (!def) throw new Wrong(`shape is one of ${SHAPES.map((s) => s.kind).join(', ')}`);
        const node = makeShape(args.shape as ShapeKind);
        node.size = sizeVec(args.size);
        node.params = clampParams({ shape: node.shape, size: node.size, params: { ...node.params, ...((args.settings as Record<string, number>) ?? {}) } });
        return this.added(node, args);
      }
      case 'part_settings': {
        const def = GENERATORS.find((g) => g.id === args.part);
        if (!def) throw new Wrong(`there is no part "${String(args.part)}"`);
        return { part: def.id, name: def.name, summary: def.summary, ...(def.cutter ? { comes_as_a_hole: true } : {}), settings: def.groups.flatMap((g) => g.params.map(describeParam)) };
      }
      case 'add_part': {
        const def = GENERATORS.find((g) => g.id === args.part);
        if (!def) throw new Wrong(`there is no part "${String(args.part)}"`);
        const blank: PartNode = { id: newId(), type: 'part', part: def.id, params: {}, name: def.name, natural: [1, 1, 1], size: [1, 1, 1], pos: [0, 0, 0], rot: [0, 0, 0], hole: Boolean(def.cutter), color: '#8fa3bf' };
        const node = this.part(blank, args.settings as Args);
        const built = def.build(node.params, QUALITY.draft);
        const out = this.added(node, args) as object;
        return { ...out, figures: Object.fromEntries(built.info.map((i) => [i.label, i.value])), ...(built.warnings.length ? { warnings: built.warnings } : {}) };
      }
      case 'add_text': {
        const text = String(args.text ?? '');
        const font = args.font ? String(args.font) : DEFAULT_FONT;
        const { natural } = await this.lettering(text, font);
        const width = args.width === undefined || args.width === null ? natural[0] : number(args.width, 'width');
        const thickness = number(args.thickness, 'thickness');
        const node: TextNode = { id: newId(), type: 'text', name: text.slice(0, 24), text, font, align: 'left', natural, size: [width, (natural[1] * width) / natural[0], thickness], pos: [0, 0, 0], rot: [0, 0, 0], hole: false, color: '#e6e1d6' };
        return this.added(node, args);
      }
      case 'change': {
        const ids = this.ids(args);
        let letters: { natural: Vec3 } | null = null;
        if (args.text !== undefined && args.text !== null) {
          const node = this.node(ids[0]);
          if (node.type !== 'text') throw new Wrong('only a text object has words to change');
          letters = await this.lettering(String(args.text), node.font);
        }
        this.within(ids, (scene) =>
          scene.map((n) => {
            if (!ids.includes(n.id)) return n;
            let next: SceneNode = { ...n };
            const was = this.boundsOf(n);
            if (args.settings) {
              if (next.type === 'part') next = this.part(next, args.settings as Args);
              else if (next.type === 'shape') next.params = { ...next.params, ...(args.settings as Record<string, number>) };
              else throw new Wrong('this kind of object has no settings');
            }
            if (letters && next.type === 'text') {
              const { natural } = letters;
              const was = next.natural;
              next = { ...next, text: String(args.text), natural, size: natural.map((s, i) => (s * n.size[i]) / was[i]) as Vec3 };
            }
            if (args.size) next.size = sizeVec(args.size);
            if (args.scale) next.size = next.size.map((s) => s * number(args.scale, 'scale')) as Vec3;
            if (next.type === 'shape') next.params = clampParams(next);
            if (args.name) next.name = String(args.name);
            if (args.color) {
              next.color = colorOf(args.color);
              if (next.type === 'group') delete next.mixed;
            }
            if (args.hole !== undefined && args.hole !== null) next.hole = Boolean(args.hole);
            // It keeps the middle of its base where it was.
            const now = this.boundsOf(next);
            const [c, d] = [boundsCenter(was), boundsCenter(now)];
            next.pos = tidyVec([next.pos[0] + c[0] - d[0], next.pos[1] + c[1] - d[1], next.pos[2] + was.min[2] - now.min[2]]);
            return next;
          }),
        );
        return { changed: ids.map((id) => this.describe(id)) };
      }
      case 'place': {
        const ids = this.ids(args);
        if (!Array.isArray(args.rules) && !args.move) throw new Wrong('give rules or move');
        this.within(ids, (scene) => {
          const by = args.move ? vec(args.move, 'move') : [0, 0, 0];
          const moved = this.placed(scene.filter((n) => ids.includes(n.id)).map((n) => ({ ...n, pos: n.pos.map((p, i) => p + by[i]) as Vec3 })), args.rules);
          return scene.map((n) => moved.find((m) => m.id === n.id) ?? n);
        });
        return { placed: ids.map((id) => this.describe(id)) };
      }
      case 'rotate': {
        const ids = this.ids(args);
        this.within(ids, (scene) => {
          const own = scene.filter((n) => ids.includes(n.id));
          const box = unionBounds(own.map(this.boundsOf));
          const turned = rotateNodes(own, axisOf(args.axis), number(args.degrees, 'degrees'), boundsCenter(box));
          // It stays on what it stood on.
          const lift = box.min[2] - unionBounds(turned.map(this.boundsOf)).min[2];
          return scene.map((n) => {
            const t = turned.find((m) => m.id === n.id);
            return t ? { ...t, pos: tidyVec([t.pos[0], t.pos[1], t.pos[2] + lift]) } : n;
          });
        });
        return { rotated: ids.map((id) => this.describe(id)) };
      }
      case 'copy': {
        const ids = this.ids(args);
        const made: string[] = [];
        this.within(ids, (scene) => {
          const own = scene.filter((n) => ids.includes(n.id));
          const ring = args.ring as Args | undefined;
          const grid = args.grid as Args | undefined;
          if (!ring === !grid) throw new Wrong('give either grid or ring');
          const center = ring ? (Array.isArray(ring.center) ? ring.center.map((v) => number(v, 'center')) : [0, 0]) : [];
          const count = grid ? vec(grid.count, 'count').map((n) => Math.round(n)) : [];
          const places = grid ? count[0] * count[1] * count[2] : number(ring!.count, 'count');
          if (count.some((n) => n < 1) || places < 2 || places > 500) throw new Wrong('a pattern has 2 to 500 places, the first included');
          const { originals, copies } = arrayNodes(
            own,
            this.boundsOf,
            grid
              ? { kind: 'grid', count: count as Vec3, pitch: vec(grid.pitch, 'pitch') }
              : { kind: 'ring', count: Math.round(places), sweep: ring!.sweep ? number(ring!.sweep, 'sweep') : 360, center: [center[0], center[1]], turn: ring!.turn !== false, ...(ring!.radius ? { radius: number(ring!.radius, 'radius') } : {}) },
          );
          const names: Scene = [...scene];
          const named = copies.map((c) => {
            const next = { ...c, name: uniqueName(names, c.name) };
            names.push(next);
            made.push(next.id);
            return next;
          });
          return [...scene.map((n) => originals.find((o) => o.id === n.id) ?? n), ...named];
        });
        return { originals: ids.map((id) => this.describe(id)), copies: made.map((id) => ({ id, box: (this.describe(id) as { box: unknown }).box })) };
      }
      case 'mirror': {
        const ids = this.ids(args);
        const axis = axisOf(args.axis);
        const made: string[] = [];
        this.within(ids, (scene) => {
          const own = scene.filter((n) => ids.includes(n.id));
          const about = args.about === undefined || args.about === null ? boundsCenter(unionBounds(own.map(this.boundsOf))) : args.about === 'plate' ? ([0, 0, 0] as Vec3) : boundsCenter(this.boundsOf(this.node(String(args.about))));
          const mirrored = mirrorNodes(own, axis, about);
          if (!args.keep_original) return scene.map((n) => mirrored.find((m) => m.id === n.id) ?? n);
          const copies = mirrored.map((m) => ({ ...cloneNode(m), name: uniqueName(scene, m.name) }));
          made.push(...copies.map((c) => c.id));
          return [...scene, ...copies];
        });
        return { mirrored: (made.length ? made : ids).map((id) => this.describe(id)) };
      }
      case 'group': {
        const ids = this.ids(args);
        if (ids.length < 2) throw new Wrong('a group takes two objects or more');
        const overlap = args.mode === 'intersect';
        let made = '';
        const before = this.volume();
        this.within(ids, (scene) => {
          const own = scene.filter((n) => ids.includes(n.id));
          const { members, hole } = holeGroup(own);
          if (!solidsOf(members).length) throw new Wrong('a group needs a solid');
          const bounds = measure(members, overlap);
          if (!bounds) throw new Wrong('nothing would be left of the group');
          const group = makeGroup(members, bounds, args.name ? String(args.name) : uniqueName(scene, 'Group'), { hole, overlap });
          made = group.id;
          const at = scene.indexOf(own[0]);
          const rest = scene.filter((n) => !own.includes(n));
          return [...rest.slice(0, at), group, ...rest.slice(at)];
        });
        const cut = own(this.node(made));
        return { group: this.describe(made), ...(cut ? { volume_before_mm3: round(before), volume_after_mm3: round(this.volume()) } : {}) };
      }
      case 'ungroup': {
        const id = String(args.id);
        const group = this.node(id);
        if (group.type !== 'group') throw new Wrong('this is no group');
        this.within([id], (scene) => scene.flatMap((n) => (n.id === id ? ungroup(group).map((c) => (group.hole ? { ...c, hole: true } : c)) : [n])));
        return { objects: group.children.map((c) => this.describe(c.id)) };
      }
      case 'remove': {
        const ids = this.ids(args);
        this.within(ids, (scene) => scene.filter((n) => !ids.includes(n.id)));
        return { removed: ids };
      }
      case 'finish_edges': {
        const id = String(args.id);
        const node = this.node(id);
        const style = args.style === 'chamfer' ? 'chamfer' : args.style === 'fillet' ? 'round' : null;
        if (args.style === 'sharp') {
          this.within([id], (scene) => scene.map((n) => {
            if (n.id !== id) return n;
            const next = { ...n };
            delete next.edges;
            return next;
          }));
          return this.describe(id);
        }
        if (!style) throw new Wrong('style is fillet, chamfer or sharp');
        const size = number(args.size, 'size');
        const lines = edgeLines(node, 0);
        if (!lines) throw new Wrong('this object is not watertight, so its edges cannot be finished');
        const box = this.boundsOf(node);
        const [turn, sign] = [rotation(node.rot), flipSigns(node.flip)];
        const near = 0.02;
        const which = String(args.edges ?? 'all');
        const picked = lines.filter((line) => {
          if (line.tight) return false;
          const points: Vec3[] = [];
          for (let i = 0; i < line.points.length; i += 3) points.push(apply(turn, [0, 1, 2].map((k) => line.points[i + k] * sign[k]) as Vec3).map((v, k) => v + node.pos[k]) as Vec3);
          const on = (axis: Axis, at: number) => points.every((p) => Math.abs(p[axis] - at) < near);
          if (which === 'all') return true;
          if (which === 'top') return on(2, box.max[2]);
          if (which === 'bottom') return on(2, box.min[2]);
          if (which === 'vertical') return points.every((p) => Math.hypot(p[0] - points[0][0], p[1] - points[0][1]) < near);
          throw new Wrong('edges is all, top, bottom or vertical');
        });
        if (!picked.length) throw new Wrong(`it has no ${which} edges with room for a finish`);
        this.within([id], (scene) => scene.map((n) => (n.id === id ? { ...n, edges: [{ style, size, smooth: true, spots: picked.map((l) => l.spot) }] } : n)));
        build(geomKey(this.node(id)), this.node(id));
        return { ...this.describe(id), edges_picked: picked.length };
      }
      case 'probe': {
        const axis = ['x', 'y', 'z'].indexOf(args.axis as string);
        const at = args.at as Vec3;
        if (axis < 0) throw new Wrong('axis is x, y or z');
        if (!Array.isArray(at) || at.length !== 3 || at.some((v) => typeof v !== 'number')) throw new Wrong('at must be three numbers [x, y, z]');
        const box = this.extent();
        const step = Math.max(0.05, (box.max[axis] - box.min[axis]) / 1500);
        // Only what the line comes near is worth asking at each step of it.
        const near = this.scene.filter((n) => {
          const b = this.boundsOf(n);
          return !n.hole && [0, 1, 2].every((i) => i === axis || (at[i] > b.min[i] - 0.05 && at[i] < b.max[i] + 0.05));
        });
        const open = near.filter((n) => this.isOpen(n));
        const solid = near.filter((n) => !open.includes(n));
        const stretches: { is: string; from: number; to: number; length: number }[] = [];
        for (let v = box.min[axis] + step / 2; v < box.max[axis]; v += step) {
          const p: Vec3 = [...at];
          p[axis] = v;
          const is = this.solidAt(p, solid) ? 'material' : 'open';
          const last = stretches[stretches.length - 1];
          if (last?.is === is) last.to = v + step / 2;
          else stretches.push({ is, from: v - step / 2, to: v + step / 2, length: 0 });
        }
        const r = (v: number): number => Math.round(v * 10) / 10 || 0;
        return { along: args.axis, met: stretches.map((s) => ({ is: s.is, from: r(s.from), to: r(s.to), length: r(s.to - s.from) })), ...(open.length ? { left_out_as_not_watertight: open.map((n) => n.id) } : {}) };
      }
      case 'ask_user': {
        if (!args.question) throw new Wrong('question is empty');
        this.asked.push(String(args.question));
        return { asked: true };
      }
      case 'show_control': {
        if (!this.controls.some((c) => c.id === args.control)) throw new Wrong(`there is no control "${String(args.control)}"`);
        this.shown.push(String(args.control));
        return { shown: args.control };
      }
      default:
        throw new Wrong(`there is no command "${name}"`);
    }
  }
}

/** Whether a group has a hole in it. */
const own = (node: SceneNode): boolean => node.type === 'group' && node.children.some((c) => c.hole);
