// The worker's side of the assistant: one job at a time on the design it brings (see types.ts).
import { Bench } from './bench';
import { COMMANDS } from './commands';
import { picture, report } from './review';
import type { AiDone, AiJob } from './types';

const known = new Set(COMMANDS.map((c) => c.name));

export async function work(job: AiJob): Promise<AiDone> {
  const bench = new Bench();
  bench.scene = job.scene;
  await bench.letters();
  const done: AiDone = { scene: job.scene, outcomes: [], words: '', facts: [], picture: null };
  if (job.do === 'review') {
    done.facts = report(bench);
    if (job.draw) done.picture = picture(bench);
    return done;
  }
  bench.selection = job.selection;
  if (job.do === 'describe') done.words = bench.context();
  else for (const call of job.calls) done.outcomes.push(known.has(call.name) ? await bench.run(call.name, call.args) : { ok: false, result: { error: 'there is no such command' } });
  done.scene = bench.scene;
  return done;
}
