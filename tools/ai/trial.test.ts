// The trial: every request to every model there is a key for. It costs money, so it runs only when asked to:
//
//   AI_TRIAL=1 AI_KEYS=<file of NAME=value lines> AI_OUT=<folder> pnpm exec vitest run --config tools/ai/vitest.config.ts tools/ai/trial.test.ts
//
// AI_SET=hard takes the harder requests, AI_SET=local small changes on something large, AI_SET=replies requests with replies to what came of them, AI_SET=robots setting up robots in Robot mode. AI_REVIEW=1 shows a model its work before it finishes.
// AI_MODELS and AI_CASES take comma-separated names, to run some only; AI_LIMIT is the most to spend, in dollars.
// AI_LOCAL takes the names of Ollama's models instead (see sending.ts): those cost nothing, and need no AI_KEYS.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeAll, it } from 'vitest';
import { Bench } from '../../src/ai/bench';
import { cost } from '../../src/ai/prices';
import { chatWith } from '../../src/ai/providers';
import type { Model, Usage } from '../../src/ai/providers';
import { Conversation } from '../../src/ai/session';
import type { Answered, Request, Review } from '../../src/ai/session';
import { work } from '../../src/ai/work';
import type { Scene } from '../../src/model/types';
import { CASES } from './cases';
import type { Case } from './cases';
import { HARD } from './hard';
import { LOCAL } from './local';
import { REPLIES } from './replies';
import { ROBOT_CASES, rigOf } from './robots';
import type { RobotCase } from './robots';
import { RobotBench } from '../../src/ai/robotBench';
import { KEYS, TRIED, localModels, sendWith } from './sending';
import { ready } from './setup';

const { AI_TRIAL, AI_KEYS, AI_OUT, AI_MODELS, AI_CASES, AI_LIMIT, AI_REVIEW, AI_SET, AI_LOCAL } = process.env;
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
  /** What came of each reply; `passed`, `dollars` and `seconds` are of the whole. */
  replies: (Pick<Row, 'checks' | 'turns' | 'commands' | 'reply' | 'scene' | 'fault'> & { say: string })[];
}

async function attempt(m: Model, key: string, c: Case): Promise<Row> {
  const bench = new Bench();
  bench.selection = (await c.setup?.(bench)) || [];
  const before = JSON.stringify(bench.scene);
  const nothing: Answered = { scene: bench.scene, reply: '', asked: [], shown: [], commands: [], turns: 0, usage: { input: 0, cached: 0, written: 0, output: 0 }, size: 0, reviews: [] };
  const usage = { ...nothing.usage };
  const talk = new Conversation({
    model: m,
    chat: chatWith(m, sendWith(key)),
    work,
    reviews: AI_REVIEW === '1',
    ask: async () => c.answer ?? null,
    onUsage: (u) => {
      for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += u[k];
      spent += cost(m, u);
    },
  });
  const say = (request: Request): Promise<Answered> => talk.say(request).catch((e: unknown) => ({ ...nothing, fault: e instanceof Error ? e.message : String(e) }));
  const measured = (check: Case['check'], done: Answered, scene: Scene, last: string): [string, boolean][] => {
    const made = new Bench();
    made.scene = scene;
    made.shown = done.shown;
    try {
      return check({ bench: made, before, last, reply: done.reply, asked: done.asked });
    } catch {
      return [['there is something to measure', false]];
    }
  };
  const start = performance.now();
  const done = await say({ prompt: c.prompt, scene: bench.scene, selection: bench.selection });
  const checks = measured(c.check, done, done.scene, before);
  const replies: Row['replies'] = [];
  let last = done;
  for (const r of c.replies ?? []) {
    if (last.fault) break;
    talk.keep();
    const old = new Set(bench.scene.map((n) => n.id));
    const selection = bench.selection.length ? last.scene.filter((n) => bench.selection.includes(n.id) || !old.has(n.id)).map((n) => n.id) : [];
    const next = await say({ prompt: r.say, scene: last.scene, selection, last: 'preview' });
    const { turns, commands, reply, scene, fault } = next;
    replies.push({ say: r.say, checks: measured(r.check, next, scene, JSON.stringify(last.scene)), turns, commands, reply, scene, ...(fault ? { fault } : {}) });
    last = next;
  }
  const seconds = (performance.now() - start) / 1000;
  const passed = !last.fault && replies.length === (c.replies?.length ?? 0) && [checks, ...replies.map((r) => r.checks)].flat().every(([, ok]) => ok);
  return { model: m.id, case: c.id, passed, checks, seconds, dollars: cost(m, usage), ...done, usage, replies, ...(done.first ? { unreviewed: measured(c.check, done, done.first, before) } : {}) };
}

/** One request in Robot mode. */
async function attemptRobot(m: Model, key: string, c: RobotCase): Promise<Row> {
  const begun = c.start();
  const usage: Usage = { input: 0, cached: 0, written: 0, output: 0 };
  const scene = begun.doc.scene;
  const nothing: Answered = { scene, robot: begun.robot, reply: '', asked: [], shown: [], commands: [], turns: 0, usage: { ...usage }, size: 0, reviews: [] };
  const talk = new Conversation({
    model: m,
    chat: chatWith(m, sendWith(key), true),
    work,
    reviews: AI_REVIEW === '1',
    ask: async () => c.answer ?? null,
    onUsage: (u) => {
      for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += u[k];
      spent += cost(m, u);
    },
  });
  const start = performance.now();
  const done = await talk.say({ prompt: c.prompt, scene, selection: begun.links ?? [], robot: begun.robot, ...(begun.picked ? { picked: begun.picked } : {}) }).catch((e: unknown) => ({ ...nothing, fault: e instanceof Error ? e.message : String(e) }));
  const measured = (robot: typeof begun.robot): [string, boolean][] => {
    const bench = Object.assign(new RobotBench(), { ...rigOf(begun), robot });
    try {
      return c.check({ bench, before: begun.robot, reply: done.reply, asked: done.asked, shown: done.shown });
    } catch {
      return [['there is something to measure', false]];
    }
  };
  const checks = measured(done.robot!);
  return { model: m.id, case: c.id, checks, passed: !done.fault && checks.every(([, ok]) => ok), seconds: (performance.now() - start) / 1000, dollars: cost(m, usage), ...done, usage, replies: [], ...(done.firstRobot ? { unreviewed: measured(done.firstRobot) } : {}) };
}

beforeAll(ready);

it.runIf(AI_TRIAL === '1')('the trial', async () => {
  const lines = AI_KEYS ? readFileSync(AI_KEYS, 'utf8').split('\n') : [];
  const keys = Object.fromEntries(
    lines
      .map((l) => l.match(/^\s*(?:export\s+)?(\w+)\s*=\s*["']?([^"'\s]+)/))
      .filter((x) => x !== null)
      .map((x) => [x[1], x[2]]),
  );
  const listed = (names: string | undefined, id: string) => !names || names.split(',').includes(id);
  const models = AI_LOCAL ? localModels(AI_LOCAL) : TRIED.filter((m) => listed(AI_MODELS, m.id) && keys[KEYS[m.service]]);
  const robots = AI_SET === 'robots' ? ROBOT_CASES.filter((c) => listed(AI_CASES, c.id)) : [];
  const cases = AI_SET === 'robots' ? [] : ({ hard: HARD, local: LOCAL, replies: REPLIES }[AI_SET ?? ''] ?? CASES).filter((c) => listed(AI_CASES, c.id));
  mkdirSync(AI_OUT!, { recursive: true });
  await Promise.all(
    models.map(async (m) => {
      const rows: Row[] = [];
      for (const run of [...cases.map((c) => () => attempt(m, keys[KEYS[m.service]], c)), ...robots.map((c) => () => attemptRobot(m, keys[KEYS[m.service]], c))]) {
        if (spent >= Number(AI_LIMIT ?? 5)) break;
        rows.push(await run());
        writeFileSync(`${AI_OUT}/${m.id.replace(/\W/g, '-')}.json`, JSON.stringify(rows, null, 1));
      }
      const sum = (f: (r: Row) => number) => rows.reduce((s, r) => s + f(r), 0);
      console.log(`${m.id}: ${rows.filter((r) => r.passed).length} of ${rows.length}, $${sum((r) => r.dollars).toFixed(3)}, ${(sum((r) => r.seconds) / Math.max(1, rows.length)).toFixed(1)} s each`);
    }),
  );
});
