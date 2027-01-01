// The trial: every request to every model there is a key for. It costs money, so it runs only when asked to:
//
//   AI_TRIAL=1 AI_KEYS=<file of NAME=value lines> AI_OUT=<folder> pnpm exec vitest run --config tools/ai/vitest.config.ts tools/ai/trial.test.ts
//
// AI_SET=hard takes the harder requests, AI_SET=local small changes on something large. AI_REVIEW=1 shows a model its work before it finishes.
// AI_MODELS and AI_CASES take comma-separated names, to run some only; AI_LIMIT is the most to spend, in dollars.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeAll, it } from 'vitest';
import { Bench } from '../../src/ai/bench';
import { cost } from '../../src/ai/prices';
import { chatWith } from '../../src/ai/providers';
import type { Model, Usage } from '../../src/ai/providers';
import { converse } from '../../src/ai/session';
import type { Review } from '../../src/ai/session';
import { work } from '../../src/ai/work';
import type { Scene } from '../../src/model/types';
import { CASES } from './cases';
import type { Case } from './cases';
import { HARD } from './hard';
import { LOCAL } from './local';
import { KEYS, TRIED, sendWith } from './sending';
import { ready } from './setup';

const { AI_TRIAL, AI_KEYS, AI_OUT, AI_MODELS, AI_CASES, AI_LIMIT, AI_REVIEW, AI_SET } = process.env;
let spent = 0;

interface Row {
  model: string;
  case: string;
  passed: boolean;
  checks: [string, boolean][];
  turns: number;
  commands: { name: string; args: unknown; ok: boolean; error?: unknown }[];
  seconds: number;
  usage: Usage;
  dollars: number;
  reply: string;
  fault?: string;
  scene: unknown;
  asked: string[];
  /** What the design looked like at each review, and whether the model went on to change it. */
  reviews: Review[];
  /** The measurements as they stood before the first review: what the reviews are worth is the difference. */
  unreviewed?: [string, boolean][];
  first?: unknown;
}

async function attempt(m: Model, key: string, c: Case): Promise<Row> {
  const bench = new Bench();
  bench.selection = (await c.setup?.(bench)) || [];
  const before = JSON.stringify(bench.scene);
  const nothing = { scene: bench.scene, reply: '', asked: [], shown: [], commands: [], turns: 0, usage: { input: 0, cached: 0, written: 0, output: 0 }, reviews: [] };
  const start = performance.now();
  const done = await converse({
    model: m,
    chat: chatWith(m, sendWith(key)),
    work,
    scene: bench.scene,
    selection: bench.selection,
    prompt: c.prompt,
    reviews: AI_REVIEW === '1',
    ask: async () => c.answer ?? null,
  }).catch((e: unknown) => ({ ...nothing, first: undefined, fault: e instanceof Error ? e.message : String(e) }));
  const seconds = (performance.now() - start) / 1000;
  const measured = (scene: Scene): [string, boolean][] => {
    const made = new Bench();
    made.scene = scene;
    made.shown = done.shown;
    try {
      return c.check({ bench: made, before, reply: done.reply, asked: done.asked });
    } catch {
      return [['there is something to measure', false]];
    }
  };
  const checks = measured(done.scene);
  const dollars = cost(m, done.usage);
  spent += dollars;
  return { model: m.id, case: c.id, passed: !done.fault && checks.every(([, ok]) => ok), checks, seconds, dollars, ...done, ...(done.first ? { unreviewed: measured(done.first) } : {}) };
}

beforeAll(ready);

it.runIf(AI_TRIAL === '1')('the trial', async () => {
  const lines = readFileSync(AI_KEYS!, 'utf8').split('\n');
  const keys = Object.fromEntries(
    lines
      .map((l) => l.match(/^\s*(?:export\s+)?(\w+)\s*=\s*["']?([^"'\s]+)/))
      .filter((x) => x !== null)
      .map((x) => [x[1], x[2]]),
  );
  const listed = (names: string | undefined, id: string) => !names || names.split(',').includes(id);
  const models = TRIED.filter((m) => listed(AI_MODELS, m.id) && keys[KEYS[m.service]]);
  const cases = ({ hard: HARD, local: LOCAL }[AI_SET ?? ''] ?? CASES).filter((c) => listed(AI_CASES, c.id));
  mkdirSync(AI_OUT!, { recursive: true });
  await Promise.all(
    models.map(async (m) => {
      const rows: Row[] = [];
      for (const c of cases) {
        if (spent >= Number(AI_LIMIT ?? 5)) break;
        rows.push(await attempt(m, keys[KEYS[m.service]], c));
        writeFileSync(`${AI_OUT}/${m.id}.json`, JSON.stringify(rows, null, 1));
      }
      const sum = (f: (r: Row) => number) => rows.reduce((s, r) => s + f(r), 0);
      console.log(`${m.id}: ${rows.filter((r) => r.passed).length} of ${rows.length}, $${sum((r) => r.dollars).toFixed(3)}, ${(sum((r) => r.seconds) / Math.max(1, rows.length)).toFixed(1)} s each`);
    }),
  );
});
