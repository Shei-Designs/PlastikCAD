// One bad body among those that finish an object's edges, which a jagged mesh may give: the rest is made all the same.
import { beforeAll, expect, it, vi } from 'vitest';
import { geomKey } from '../model/geomKey';
import type { ShapeNode } from '../model/types';
import type * as Edges from './edges';
import { build, edgeLines, finishedEdges, initKernel } from './kernel';
import { defaultParams } from './shapes';

vi.mock('./edges', async (original) => {
  const edges = await original<typeof Edges>();
  return {
    ...edges,
    // The first body is open: it lacks a triangle.
    edgeTools: (...args: Parameters<typeof Edges.edgeTools>) => {
      const made = edges.edgeTools(...args);
      const [first, ...rest] = made.tools;
      return { ...made, tools: [{ ...first, mesh: { ...first.mesh, triangles: first.mesh.triangles.slice(3) } }, ...rest] };
    },
  };
});

beforeAll(async () => {
  await initKernel();
});

it('leaves the edge a bad body is for sharp, and finishes the others', () => {
  const box: ShapeNode = { id: 'a', name: 'Box', pos: [0, 0, 0], rot: [0, 0, 0], hole: false, color: '#8fa3bf', type: 'shape', shape: 'box', params: defaultParams('box'), size: [20, 20, 20] };
  const node = { ...box, edges: [{ style: 'chamfer' as const, size: 1, spots: edgeLines(box)!.map((l) => l.spot) }] };
  const made = build(geomKey(node), node);
  expect(made.watertight).toBe(true);
  expect(made.outcomes).toMatchObject([{ missing: 0, unsound: { edges: 1, corners: 0 } }]);
  expect(made.outcomes![0].sharp).toHaveLength(1);
  // Eleven edges of 20 mm, each less half a square millimeter along it.
  expect(made.volume).toBeLessThan(8000 - 90);
  expect(finishedEdges(node)[0].lines).toHaveLength(11);
});
