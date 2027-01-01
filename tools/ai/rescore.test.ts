// Measures the answers of earlier runs again, after a check was changed: AI_RESCORE=<run folders, comma-separated>. Costs nothing.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeAll, it } from 'vitest';
import { Bench } from '../../src/ai/bench';
import { CASES } from './cases';
import { HARD } from './hard';
import { ready } from './setup';

beforeAll(ready);
it.runIf(process.env.AI_RESCORE)('measures again', () => {
  for (const folder of process.env.AI_RESCORE!.split(',')) {
    for (const f of readdirSync(folder).filter((x) => x.endsWith('.json'))) {
      const rows = JSON.parse(readFileSync(`${folder}/${f}`, 'utf8'));
      for (const r of rows) {
        const c = [...CASES, ...HARD].find((x) => x.id === r.case)!;
        const score = (scene: Bench['scene']): [string, boolean][] => {
          const bench = new Bench();
          bench.scene = scene;
          try {
            return c.check({ bench, before: '', reply: r.reply, asked: r.asked });
          } catch {
            return [['there is something to measure', false]];
          }
        };
        r.checks = score(r.scene);
        r.passed = !r.fault && r.checks.every(([, ok]: [string, boolean]) => ok);
        if (r.first) r.unreviewed = score(r.first);
      }
      writeFileSync(`${folder}/${f}`, JSON.stringify(rows, null, 1));
    }
  }
});
