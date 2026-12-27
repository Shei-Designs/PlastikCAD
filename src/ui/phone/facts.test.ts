// What the viewer reads out of an object: its settings as the editor names them, in the user's unit.
import { expect, it } from 'vitest';
import { makeShape } from '../../model/ops';
import type { SceneNode } from '../../model/types';
import { factsOf } from './facts';

const values = (node: SceneNode, unit: 'mm' | 'in'): Record<string, string> => Object.fromEntries(factsOf(node, {}, unit).flatMap((g) => g.facts.map((f) => [f.label, f.value])));

it('gives the settings of a shape, lengths in the unit asked for and counts as they are', () => {
  const node = { ...makeShape('cylinder'), params: { sides: 48, radius: 2.54 } } as SceneNode;
  expect(values(node, 'mm')).toMatchObject({ Sides: '48', 'Edge radius': '2.54 mm' });
  expect(values(node, 'in')).toMatchObject({ Sides: '48', 'Edge radius': '0.1 in' });
});
