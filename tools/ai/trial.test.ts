// The trial: every request to every model there is a key for. It costs money, so it runs only when asked to:
//
//   AI_TRIAL=1 AI_KEYS=<file of NAME=value lines> AI_OUT=<folder> pnpm exec vitest run --config tools/ai/vitest.config.ts tools/ai/trial.test.ts
//
// AI_SET=hard takes the harder requests. AI_REVIEW=1 shows a model its work before it finishes.
// AI_MODELS and AI_CASES take comma-separated names, to run some only; AI_LIMIT is the most to spend, in dollars.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeAll, it } from 'vitest';
import { Bench } from './bench';
import { CASES } from './cases';
import { HARD } from './hard';
import { VIEWS, picture, report } from './review';
import type { Case } from './cases';
import { COMMANDS } from './commands';
import { KEYS, MODELS, chatWith, cost } from './providers';
import type { Model, Usage } from './providers';
import { ready } from './setup';

const { AI_TRIAL, AI_KEYS, AI_OUT, AI_MODELS, AI_CASES, AI_LIMIT, AI_REVIEW, AI_SET } = process.env;
const MOST_TURNS = 24;
const MOST_REVIEWS = 2;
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
  reviews: { facts: string[]; changed: boolean }[];
  /** The measurements as they stood before the first review: what the reviews are worth is the difference. */
  unreviewed?: [string, boolean][];
  first?: unknown;
}

async function attempt(m: Model, key: string, c: Case): Promise<Row> {
  const bench = new Bench();
  bench.selection = (await c.setup?.(bench)) || [];
  const before = JSON.stringify(bench.scene);
  const old = new Set(report(bench));
  const usage: Usage = { input: 0, cached: 0, written: 0, output: 0 };
  const commands: Row['commands'] = [];
  const known = new Set(COMMANDS.map((x) => x.name));
  let reply = '';
  let turns = 0;
  let fault: string | undefined;
  let asked = 0;
  let seen = before;
  const reviews: Row['reviews'] = [];
  let unreviewed: Row['unreviewed'];
  let first: unknown;
  const measured = (): [string, boolean][] => {
    try {
      return c.check({ bench, before, reply, asked: bench.asked });
    } catch {
      return [['there is something to measure', false]];
    }
  };
  const start = performance.now();
  try {
    const chat = chatWith(m, key);
    let turn = await chat.ask(`The design: ${bench.context()}\n\nThe request: ${c.prompt}`);
    for (;;) {
      turns++;
      for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += turn.usage[k];
      reply = turn.text;
      fault = turn.fault;
      if (fault) break;
      if (!turn.calls.length) {
        // A question in words is as good as one by command.
        if (!bench.asked.length && c.answer && !commands.length && reply.includes('?')) {
          bench.asked.push(reply);
          turn = await chat.ask(c.answer);
          continue;
        }
        const now = JSON.stringify(bench.scene);
        if (AI_REVIEW !== '1' || now === seen || reviews.length >= MOST_REVIEWS || turns >= MOST_TURNS) break;
        if (reviews.length) reviews[reviews.length - 1].changed = true;
        seen = now;
        if (!unreviewed) first = structuredClone(bench.scene);
        unreviewed ??= measured();
        const facts = report(bench);
        reviews.push({ facts, changed: false });
        const view = m.blind ? null : picture(bench);
        turn = await chat.ask(`Review by the app, before the user sees it.\n${facts.map((f) => `- ${f}${old.has(f) ? ' (It was so before the request: leave it.)' : ''}`).join('\n')}\n${view ? `${VIEWS}\n` : ''}Compare this with the request: "${c.prompt}"${c.answer && bench.asked.length ? ` and the answer: "${c.answer}"` : ''}. Assume there is a fault and look for it: does every part do its job, is anything missing, does it stand, is it the right way round? If something real has to fit, measure its slot, bore or gap with probe and compare. Correct what is wrong now. Only when you have looked and found nothing, change nothing and give your closing words to the user, about the object and not about this review.`, view?.toString('base64'));
        continue;
      }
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
      if (bench.asked.length > asked) {
        asked = bench.asked.length;
        if (!c.answer) break;
        for (const r of results) if (r.call.name === 'ask_user') r.result = { answer: c.answer };
      }
      turn = await chat.answer(results);
    }
  } catch (e) {
    fault = e instanceof Error ? e.message : String(e);
  }
  const seconds = (performance.now() - start) / 1000;
  const checks = measured();
  if (reviews.length) reviews[reviews.length - 1].changed = JSON.stringify(bench.scene) !== seen;
  const dollars = cost(m, usage);
  spent += dollars;
  return { model: m.id, case: c.id, passed: !fault && checks.every(([, ok]) => ok), checks, turns, commands, seconds, usage, dollars, reply, ...(fault ? { fault } : {}), scene: bench.scene, asked: bench.asked, reviews, ...(unreviewed ? { unreviewed, first } : {}) };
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
  const cases = (AI_SET === 'hard' ? HARD : CASES).filter((c) => listed(AI_CASES, c.id));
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
