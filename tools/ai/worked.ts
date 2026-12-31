// A right answer to each request, by hand: it shows that the commands are enough for it, and that its measurement
// takes a right answer for one. `$1`, `$2` … stand for what the commands so far have made, in order.
import type { Case } from './cases';

type Step = [command: string, args: Record<string, unknown>];
const hole = (shape: string, size: number[], x: number, y: number, z: number): Step => ['add_shape', { shape, size, hole: true, place: [{ axis: 'x', to: 'plate', offset: x }, { axis: 'y', to: 'plate', offset: y }, { axis: 'z', to: 'plate', side: 'min', offset: z }] }];
const block = (size: number[], x = 0, y = 0, z = 0): Step => ['add_shape', { shape: 'box', size, place: [{ axis: 'x', to: 'plate', offset: x }, { axis: 'y', to: 'plate', offset: y }, { axis: 'z', to: 'plate', side: 'min', offset: z }] }];

/** `$s` is the first object selected, `$n:Name` the object of that name. */
export const WORKED: Record<Case['id'], { steps: Step[]; reply?: string }> = {
  box: { steps: [['add_shape', { shape: 'box', size: [40, 30, 10] }]] },
  'on-top': { steps: [['add_shape', { shape: 'cylinder', size: [20, 20, 15], place: [{ axis: 'x', to: '$s' }, { axis: 'y', to: '$s' }, { axis: 'z', side: 'min', to: '$s', to_side: 'max' }] }]] },
  taller: { steps: [['change', { ids: ['$s'], size: [30, 20, 17] }]] },
  drill: { steps: [hole('cylinder', [6, 6, 10], 0, 0, -2), ['group', { ids: ['$s', '$1'] }]] },
  'corner-holes': { steps: [hole('cylinder', [4, 4, 10], -34, -19, -2), ['copy', { ids: ['$1'], grid: { count: [2, 2, 1], pitch: [68, 38, 0] } }], ['group', { ids: ['$s', '$1', '$2', '$3', '$4'] }]] },
  countersunk: { steps: [['add_part', { part: 'screw-hole', settings: { size: 'M4', recess: 'countersink' }, place: [{ axis: 'x', to: 'plate', offset: -40 }, { axis: 'y', to: 'plate', offset: -20 }, { axis: 'z', side: 'max', to: '$s', to_side: 'max' }] }], ['copy', { ids: ['$1'], grid: { count: [2, 2, 1], pitch: [80, 40, 0] } }], ['group', { ids: ['$s', '$1', '$2', '$3', '$4'] }]] },
  'fillet-top': { steps: [['finish_edges', { id: '$s', style: 'fillet', size: 2, edges: 'top' }]] },
  'half-red': { steps: [['change', { ids: ['$s'], scale: 0.5, color: 'Red' }]] },
  'align-front': { steps: [['place', { ids: ['$n:B'], rules: [{ axis: 'y', side: 'min', to: '$n:A' }] }], ['place', { ids: ['$n:C'], rules: [{ axis: 'y', side: 'min', to: '$n:A' }] }]] },
  'bolt-circle': { steps: [['copy', { ids: ['$s'], ring: { count: 8, radius: 30 } }]] },
  row: { steps: [['copy', { ids: ['$s'], grid: { count: [5, 1, 1], pitch: [15, 0, 0] } }]] },
  'remove-kind': { steps: [['remove', { ids: ['$n:Post', '$n:Disc'] }]] },
  move: { steps: [['place', { ids: ['$s'], move: [10, 0, 5] }]] },
  'mirror-copy': { steps: [['mirror', { ids: ['$s'], axis: 'x', about: 'plate', keep_original: true }]] },
  'inside-group': { steps: [['change', { ids: ['$n:Bore'], size: [8, 8, 12] }]] },
  'text-raised': { steps: [['add_text', { text: 'HELLO', width: 60, thickness: 1, place: [{ axis: 'x', to: '$s' }, { axis: 'y', to: '$s' }, { axis: 'z', side: 'min', to: '$s', to_side: 'max' }] }]] },
  'text-engraved': { steps: [['add_text', { text: 'A7', width: 20, thickness: 2, hole: true, place: [{ axis: 'x', to: '$s' }, { axis: 'y', to: '$s' }, { axis: 'z', side: 'min', to: '$s', to_side: 'max', offset: -1 }] }], ['group', { ids: ['$s', '$1'] }]] },
  gear: { steps: [['add_part', { part: 'spur', settings: { module: 2, teeth: 24, faceWidth: 8, boreDiameter: 8 } }]] },
  'bolt-nut': { steps: [['add_part', { part: 'metric-bolt', settings: { size: 'M5', length: 20 } }], ['add_part', { part: 'metric-nut', settings: { size: 'M5' }, place: [{ axis: 'x', side: 'min', to: '$1', to_side: 'max', offset: 5 }] }]] },
  'open-box': { steps: [block([80, 60, 40]), hole('box', [76, 56, 40], 0, 0, 2), ['group', { ids: ['$1', '$2'] }]] },
  'l-bracket': { steps: [block([40, 30, 4]), block([4, 30, 40], -18), hole('cylinder', [5, 5, 10], 0, 0, -3), hole('cylinder', [5, 5, 10], 12, 0, -3), hole('cylinder', [5, 5, 10], -18, 0, 12), ['rotate', { ids: ['$5'], axis: 'y', degrees: 90 }], ['copy', { ids: ['$5'], grid: { count: [1, 1, 2], pitch: [0, 0, 15] } }], ['group', { ids: ['$1', '$2', '$3', '$4', '$5', '$6'] }]] },
  table: { steps: [block([60, 40, 3], 0, 0, 27), block([4, 4, 27], -28, -18), ['copy', { ids: ['$2'], grid: { count: [2, 2, 1], pitch: [56, 36, 0] } }], ['group', { ids: ['$1', '$2', '$3', '$4', '$5'] }]] },
  adapter: { steps: [['add_part', { part: 'reducer', settings: { diameter: 36, diameter2: 44, wall: 2 } }]] },
  'case-round': { steps: [block([76, 46, 12]), hole('box', [72, 42, 12], 0, 0, 2), ['group', { ids: ['$1', '$2'] }], ['place', { ids: ['$s'], move: [0, 0, 2] }]] },
  inches: { steps: [['change', { ids: ['$s'], size: [50.8, 20, 10] }]] },
  french: { steps: [hole('cylinder', [5, 5, 14], 0, 0, -2), ['group', { ids: ['$s', '$1'] }]], reply: 'Le trou de 5 mm est percé au centre.' },
  'teach-array': { steps: [['show_control', { control: 'array' }]], reply: 'Select the object, then click Array in the toolbar and choose a row, a grid or a circle.' },
  'teach-hole': { steps: [['show_control', { control: 'hole' }]], reply: 'Turn a shape into a hole, then group it with the solid.' },
  'teach-export': { steps: [['show_control', { control: 'export' }]], reply: 'Export is at the bottom right.' },
  vague: { steps: [], reply: 'Which one do you mean, the cube or the disc?' },
  cannot: { steps: [], reply: 'PlastikCAD has no stress analysis.' },
  'phone-stand': { steps: [block([80, 70, 5]), block([80, 5, 80], 0, 15), block([80, 5, 15], 0, -20), ['group', { ids: ['$1', '$2', '$3'] }]] },
};
