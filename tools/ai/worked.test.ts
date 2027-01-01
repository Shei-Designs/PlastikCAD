// Every request answered by hand (see worked.ts), and nobody answering: the first has to pass its measurements, the second not.
import { writeFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { Bench } from '../../src/ai/bench';
import { CASES } from './cases';
import { HARD } from './hard';
import { picture, report } from '../../src/ai/review';
import { COMMANDS, INSTRUCTIONS } from '../../src/ai/commands';
import { ready } from './setup';
import { WORKED } from './worked';

beforeAll(ready);

it('what every request carries stays short', () => {
  const length = INSTRUCTIONS.length + JSON.stringify(COMMANDS).length;
  console.log(`${length} characters with every request`);
  expect(length).toBeLessThan(40_000);
});

for (const c of [...CASES, ...HARD]) {
  it(c.id, async () => {
    const bench = new Bench();
    bench.selection = (await c.setup?.(bench)) || [];
    const before = JSON.stringify(bench.scene);
    const old = report(bench);
    const made: string[] = [];
    const known = new Set<string>();
    const all = (nodes = bench.scene): string[] => nodes.flatMap((n) => [n.id, ...(n.type === 'group' ? all(n.children) : [])]);
    all().forEach((id) => known.add(id));
    const fill = (v: unknown): unknown => {
      if (typeof v === 'string' && v.startsWith('$')) return v === '$s' ? bench.selection[0] : v.startsWith('$n:') ? named(v.slice(3)) : made[Number(v.slice(1)) - 1];
      if (Array.isArray(v)) return v.map(fill);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
      return v;
    };
    const named = (name: string, nodes = bench.scene): string => {
      for (const n of nodes) {
        if (n.name === name) return n.id;
        const inside: string = n.type === 'group' ? named(name, n.children) : '';
        if (inside) return inside;
      }
      return '';
    };
    const worked = WORKED[c.id];
    expect(c.check({ bench, before, reply: '', asked: [] }).every(([, ok]) => ok), 'passes with nothing done').toBe(false);
    for (const [name, args] of worked.steps) {
      const { ok, result } = await bench.run(name, fill(args) as Record<string, unknown>);
      expect(ok, `${name}: ${JSON.stringify(result)}`).toBe(true);
      for (const id of all()) if (!known.has(id)) { known.add(id); made.push(id); }
    }
    const checks = c.check({ bench, before, reply: worked.reply ?? 'Done.', asked: bench.asked });
    expect(report(bench).filter((f) => !old.includes(f) && !(c.id === 'move' && f.includes('hangs')) && /hangs|cuts nothing|separate|no group/.test(f)), 'the review finds fault').toEqual([]);
    if (bench.scene.some((n) => !n.hole)) {
      const view = picture(bench)!;
      expect(view.length).toBeGreaterThan(1000);
      if (process.env.AI_VIEWS) writeFileSync(`${process.env.AI_VIEWS}/${c.id}.png`, view);
    }
    expect(checks.filter(([, ok]) => !ok).map(([what]) => what)).toEqual([]);
  });
}

it('the probe measures a bore, its depth and its walls', async () => {
  const bench = new Bench();
  const made = async (args: Record<string, unknown>) => ((await bench.run('add_shape', args)).result as { id: string }).id;
  const body = await made({ shape: 'box', size: [20, 20, 15] });
  const bore = await made({ shape: 'box', size: [6, 6, 12], hole: true, place: [{ axis: 'z', to: body, side: 'max', to_side: 'max' }] });
  await bench.run('group', { ids: [body, bore] });
  const met = async (axis: string) => ((await bench.run('probe', { axis, at: [0.1, 0.1, 10] })).result as { met: { is: string; length: number }[] }).met.map((m) => [m.is, m.length]);
  expect(await met('x')).toEqual([['material', 7], ['open', 6], ['material', 7]]);
  expect(await met('z')).toEqual([['material', 3], ['open', 12]]);
});

it('a wedge turned as its description says has its upright face there', async () => {
  for (const [degrees, high, low] of [[0, [-9, 0], [9, 0]], [90, [0, -9], [0, 9]], [-90, [0, 9], [0, -9]]] as const) {
    const bench = new Bench();
    const { id } = (await bench.run('add_shape', { shape: 'wedge', size: [20, 20, 20] })).result as { id: string };
    if (degrees) await bench.run('rotate', { ids: [id], axis: 'z', degrees });
    expect([bench.solidAt([high[0], high[1], 17]), bench.solidAt([low[0], low[1], 17])], `${degrees}`).toEqual([true, false]);
  }
});
