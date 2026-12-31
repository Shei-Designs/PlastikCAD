// Every request answered by hand (see worked.ts), and nobody answering: the first has to pass its measurements, the second not.
import { beforeAll, expect, it } from 'vitest';
import { Bench } from './bench';
import { CASES } from './cases';
import { COMMANDS, INSTRUCTIONS } from './commands';
import { ready } from './setup';
import { WORKED } from './worked';

beforeAll(ready);

it('what every request carries stays short', () => {
  const length = INSTRUCTIONS.length + JSON.stringify(COMMANDS).length;
  console.log(`${length} characters with every request`);
  expect(length).toBeLessThan(40_000);
});

for (const c of CASES) {
  it(c.id, async () => {
    const bench = new Bench();
    bench.selection = (await c.setup?.(bench)) || [];
    const before = JSON.stringify(bench.scene);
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
    expect(c.check({ bench, before, reply: '' }).every(([, ok]) => ok), 'passes with nothing done').toBe(false);
    for (const [name, args] of worked.steps) {
      const { ok, result } = await bench.run(name, fill(args) as Record<string, unknown>);
      expect(ok, `${name}: ${JSON.stringify(result)}`).toBe(true);
      for (const id of all()) if (!known.has(id)) { known.add(id); made.push(id); }
    }
    const checks = c.check({ bench, before, reply: worked.reply ?? 'Done.' });
    expect(checks.filter(([, ok]) => !ok).map(([what]) => what)).toEqual([]);
  });
}
