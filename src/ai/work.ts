// The worker's side of the assistant: one job at a time on the design it brings (see types.ts).
import { Bench } from './bench';
import { COMMANDS } from './commands';
import { picture, review, spotOf } from './review';
import type { AiDone, AiJob } from './types';

const known = new Set(COMMANDS.map((c) => c.name));

export async function work(job: AiJob): Promise<AiDone> {
  const bench = new Bench();
  bench.scene = job.scene;
  await bench.letters();
  const done: AiDone = { scene: job.scene, outcomes: [], words: '', facts: [], picture: null, close: false };
  if (job.do === 'review') {
    const before = new Bench();
    before.scene = job.before;
    await before.letters();
    await bench.letters(job.around);
    done.facts = review(bench, before, job.around);
    if (job.draw) {
      const spot = spotOf(bench, before);
      done.picture = picture(bench, spot);
      done.close = spot !== null;
    }
    return done;
  }
  if (job.do === 'describe') done.words = bench.context();
  else
    for (const call of job.calls) {
      bench.sight = null;
      const outcome = known.has(call.name) ? await bench.run(call.name, call.args) : { ok: false, result: { error: 'there is no such command' } };
      done.outcomes.push(bench.sight ? { ...outcome, picture: bench.sight } : outcome);
    }
  done.scene = bench.scene;
  return done;
}
