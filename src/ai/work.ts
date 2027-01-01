// The worker's side of the assistant: one job at a time on the design it brings (see types.ts).
import { Bench } from './bench';
import { COMMANDS } from './commands';
import { ROBOT_COMMANDS } from './robotCommands';
import { RobotBench } from './robotBench';
import { robotReview } from './robotReview';
import { picture, review, spotOf } from './review';
import type { AiDone, AiJob, Rig } from './types';

const known = new Set(COMMANDS.map((c) => c.name));
const knownOfRobots = new Set(ROBOT_COMMANDS.map((c) => c.name));

function benchFor(rig: Rig | undefined): Bench {
  if (!rig) return new Bench();
  const bench = new RobotBench();
  bench.robot = rig.robot;
  bench.around = rig.around;
  bench.only = rig.only;
  return bench;
}

export async function work(job: AiJob): Promise<AiDone> {
  const rig = 'rig' in job ? job.rig : undefined;
  const bench = benchFor(rig);
  bench.scene = job.scene;
  await bench.letters();
  if (rig) await bench.letters(rig.around);
  const done: AiDone = { scene: job.scene, outcomes: [], words: '', facts: [], picture: null, close: false };
  if (job.do === 'review-robot') {
    const robot = bench as RobotBench;
    const { facts, spot } = robotReview(robot, job.before);
    done.facts = facts;
    if (job.draw) {
      done.picture = picture(robot.drawn(), spot);
      done.close = spot !== null;
    }
    return { ...done, robot: robot.robot };
  }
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
      const outcome = (rig ? knownOfRobots : known).has(call.name) ? await bench.run(call.name, call.args) : { ok: false, result: { error: 'there is no such command' } };
      done.outcomes.push(bench.sight ? { ...outcome, picture: bench.sight } : outcome);
    }
  done.scene = bench.scene;
  if (bench instanceof RobotBench) done.robot = bench.robot;
  return done;
}
