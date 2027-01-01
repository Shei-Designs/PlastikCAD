// Every robot request answered by hand, and nobody answering: the first has to pass its measurements, the second not.
import { writeFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { picture } from '../../src/ai/review';
import { RobotBench } from '../../src/ai/robotBench';
import { ROBOT_COMMANDS, ROBOT_INSTRUCTIONS } from '../../src/ai/robotCommands';
import { robotReview } from '../../src/ai/robotReview';
import { ROBOT_CASES, rigOf } from './robots';
import { ready } from './setup';

beforeAll(ready);

it('what every request carries in Robot mode stays short', () => {
  const length = ROBOT_INSTRUCTIONS.length + JSON.stringify(ROBOT_COMMANDS).length;
  console.log(`${length} characters with every request in Robot mode`);
  expect(length).toBeLessThan(40_000);
});

for (const c of ROBOT_CASES) {
  it(c.id, async () => {
    const { scene, robot, around, only } = rigOf(c.start());
    const bench = Object.assign(new RobotBench(), { scene, robot, around, only });
    const outcome = (reply: string) => ({ bench, before: robot, reply, asked: [], shown: bench.shown });
    expect(c.check(outcome('')).every(([, ok]) => ok), 'passes with nothing done').toBe(false);
    for (const step of c.worked) {
      const [name, args] = step(bench);
      const { ok, result } = await bench.run(name, args);
      expect(ok, `${name}: ${JSON.stringify(result)}`).toBe(true);
    }
    expect(c.check(outcome(c.reply ?? 'Done.')).filter(([, ok]) => !ok).map(([what]) => what)).toEqual([]);
    const { facts, spot } = robotReview(bench, robot);
    expect(facts.filter((f) => /does not close|off the axis|away from the axis|checks, error/.test(f)), 'the review finds fault').toEqual([]);
    if (process.env.AI_VIEWS) {
      writeFileSync(`${process.env.AI_VIEWS}/robot-${c.id}.png`, picture(bench.drawn(), spot)!);
      writeFileSync(`${process.env.AI_VIEWS}/robot-${c.id}.txt`, `${bench.context()}\n\n${facts.join('\n')}`);
    }
  });
}
