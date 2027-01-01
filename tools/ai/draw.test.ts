// Writes the meshes of one request's answers, to draw them side by side: AI_OUT=<run> AI_CASES=<one case>.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeAll, it } from 'vitest';
import { exportNodes } from '../../src/geometry/kernel';
import { ready } from './setup';

const { AI_DRAW, AI_OUT, AI_CASES } = process.env;
beforeAll(ready);
it.runIf(AI_DRAW === '1')('draws', () => {
  const out = readdirSync(AI_OUT!).filter((f) => f.endsWith('.json') && !f.startsWith('draw')).map((f) => {
    const row = JSON.parse(readFileSync(`${AI_OUT}/${f}`, 'utf8')).find((r: { case: string }) => r.case === AI_CASES);
    const { mesh } = exportNodes(row.scene, false);
    return { model: row.model, reply: row.reply, p: [...mesh.positions], t: [...mesh.triangles] };
  });
  writeFileSync(`${AI_OUT}/draw-${AI_CASES}.txt`, JSON.stringify(out));
});
