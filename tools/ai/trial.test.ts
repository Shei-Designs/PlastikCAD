// The trial: every request to every model there is a key for. It costs money, so it runs only when asked to:
//
//   AI_TRIAL=1 AI_KEYS=<file of NAME=value lines> AI_OUT=<folder> pnpm exec vitest run --config tools/ai/vitest.config.ts tools/ai/trial.test.ts
//
// AI_MODELS and AI_CASES take comma-separated names, to run some only; AI_LIMIT is the most to spend, in dollars.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeAll, it } from 'vitest';
import { Bench } from './bench';
import { CASES } from './cases';
import type { Case } from './cases';
import { COMMANDS } from './commands';
import { KEYS, MODELS, chatWith, cost } from './providers';
import type { Model, Usage } from './providers';
import { ready } from './setup';

const { AI_TRIAL, AI_KEYS, AI_OUT, AI_MODELS, AI_CASES, AI_LIMIT } = process.env;
const MOST_TURNS = 12;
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
}

async function attempt(m: Model, key: string, c: Case): Promise<Row> {
  const bench = new Bench();
  bench.selection = (await c.setup?.(bench)) || [];
  const before = JSON.stringify(bench.scene);
  const usage: Usage = { input: 0, cached: 0, written: 0, output: 0 };
  const commands: Row['commands'] = [];
  const known = new Set(COMMANDS.map((x) => x.name));
  let reply = '';
  let turns = 0;
  let fault: string | undefined;
  const start = performance.now();
  try {
    const chat = chatWith(m, key);
    let turn = await chat.ask(`The design: ${bench.context()}\n\nThe request: ${c.prompt}`);
    for (;;) {
      turns++;
      for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += turn.usage[k];
      reply = turn.text;
      fault = turn.fault;
      if (fault || !turn.calls.length) break;
      if (turns >= MOST_TURNS) {
        fault = `still going after ${MOST_TURNS} turns`;
        break;
      }
      const results = [];
      for (const call of turn.calls) {
        const { ok, result } = known.has(call.name) ? await bench.run(call.name, call.args) : { ok: false, result: { error: 'there is no such command' } };
        commands.push({ name: call.name, args: call.args, ok, ...(ok ? {} : { error: result }) });
        results.push({ call, ok, result });
      }
      turn = await chat.answer(results);
    }
  } catch (e) {
    fault = e instanceof Error ? e.message : String(e);
  }
  const seconds = (performance.now() - start) / 1000;
  let checks: [string, boolean][];
  try {
    checks = c.check({ bench, before, reply });
  } catch {
    checks = [['there is something to measure', false]];
  }
  const dollars = cost(m, usage);
  spent += dollars;
  return { model: m.id, case: c.id, passed: !fault && checks.every(([, ok]) => ok), checks, turns, commands, seconds, usage, dollars, reply, ...(fault ? { fault } : {}), scene: bench.scene };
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
  const models = MODELS.filter((m) => listed(AI_MODELS, m.id) && keys[KEYS[m.service]]);
  const cases = CASES.filter((c) => listed(AI_CASES, c.id));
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
