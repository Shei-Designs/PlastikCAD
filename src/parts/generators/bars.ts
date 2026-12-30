// Bars: a round or rectangular section carried along a path of straight
// lengths and bends, each bend a true arc. It is the sweep a pipe is made
// with (see ducts.ts), solid to begin with, along a path that may leave its
// plane: every bend can be turned about the bar.
import { tr, trx } from '../../i18n';
import { cross, scale } from '../../model/math';
import { lengthFixed, said } from '../../units';
import { arcSegments } from '../math2d';
import { union } from '../types';
import type { Quality, Solid, Vec3 } from '../types';
import { add, isRound, loft, section, sectionGroup, sizeInfo, sweep, wallOf } from './ducts';
import type { Ring, Section, Station } from './ducts';
import { lengthInfo, num } from './types';
import type { BuildResult, GeneratorDef, ParamGroup, Params } from './types';

const MOST_BENDS = 6;

const bendGroup = (n: number): ParamGroup => {
  const used = (p: Params) => num(p, 'bends') >= n;
  return {
    title: tr('Bend {n}', { n }),
    params: [
      { key: `angle${n}`, label: tr('Angle'), type: 'number', default: 90, min: 1, max: 180, step: 1, unit: '°', help: tr('Sets how far the bar turns.'), visible: used },
      { key: `radius${n}`, label: tr('Bend radius'), type: 'number', default: 20, min: 1, max: 500, step: 1, unit: 'mm', help: tr('Sets the bend radius along the center line.'), visible: used },
      // Turning the first bend of a round bar only turns the whole bar.
      { key: `turn${n}`, label: trx('bend', 'Turn'), type: 'number', default: 0, min: -180, max: 180, step: 5, unit: '°', help: tr('Turns the bend about the bar. 180 bends it back the other way.'), visible: (p) => used(p) && (n > 1 || !isRound(p)) },
      { key: `leg${n}`, label: tr('Leg after'), type: 'number', default: 40, min: 0, max: 1000, step: 1, unit: 'mm', help: tr('Sets the straight length after the bend.'), visible: used },
    ],
  };
};

/** How far a section reaches from its center in the direction `turn` from its width. */
function reach(s: Section, turn: number): number {
  if (s.round) return s.w / 2;
  const r = Math.max(0, Math.min(s.corner, s.w / 2, s.h / 2));
  return r + (s.w / 2 - r) * Math.abs(Math.cos(turn)) + (s.h / 2 - r) * Math.abs(Math.sin(turn));
}

/** `v` turned by `angle` about the unit vector `axis`. */
function turned(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const along = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
  return add(add(scale(v, Math.cos(angle)), cross(axis, v), Math.sin(angle)), axis, along * (1 - Math.cos(angle)));
}

/** Whether a bar `across` wide comes back to touch itself: two places close together that are far apart along it. */
function meetsItself(stations: Station[], across: number): boolean {
  const points: { p: Vec3; at: number }[] = [{ p: stations[0].p, at: 0 }];
  for (let i = 1; i < stations.length; i++) {
    const [a, b] = [stations[i - 1].p, stations[i].p];
    const step = add(b, a, -1);
    const run = Math.hypot(...step);
    const n = Math.max(1, Math.ceil(run / (across / 4)));
    const from = points[points.length - 1].at;
    for (let k = 1; k <= n; k++) points.push({ p: add(a, step, k / n), at: from + (run * k) / n });
  }
  // The tightest bend there can be has its two ends one width apart, half a circle along.
  const apart = (Math.PI / 2) * across * 1.05;
  // Samples stand up to a quarter of the width apart, so two that touch have a pair this close.
  const near = across * 1.05;
  for (let i = 0; i < points.length; i++)
    for (let j = points.length - 1; j > i && points[j].at - points[i].at > apart; ) {
      const [a, b] = [points[i].p, points[j].p];
      const off = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (off < near) return true;
      // Nothing nearer along the bar than it is across the gap can touch.
      j -= Math.max(1, Math.floor((off - near) / (across / 4)));
    }
  return false;
}

/**
 * Each straight length and each bend as a solid of its own, run together: sound where the path crosses itself, which
 * one mesh along all of it would not be. `joints` are the stations where one ends and the next begins.
 */
const pieces = (joints: Set<Station>) => (stations: Station[], rings: Ring[]): Solid => {
  const out: Solid[] = [];
  let from = 0;
  for (let i = 1; i < stations.length; i++) {
    if (i < stations.length - 1 && !joints.has(stations[i])) continue;
    out.push(loft(stations.slice(from, i + 1), rings.slice(from, i + 1)));
    from = i;
  }
  return union(...out);
};

/** The path the settings describe, lying flat to begin with: along X, and round towards Y. */
function path(p: Params, s: Section, q: Quality, warnings: string[]): { stations: Station[]; joints: Set<Station>; length: number } {
  const bends = num(p, 'bends');
  // A bar without a bend is all first leg.
  const first = bends > 0 ? num(p, 'length') : Math.max(1, num(p, 'length'));
  let at: Station = { p: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1] };
  const stations = [at];
  const joints = new Set<Station>();
  let length = 0;
  const straight = (by: number) => {
    if (by <= 0) return;
    at = { ...at, p: add(at.p, cross(at.u, at.v), by) };
    stations.push(at);
    joints.add(at);
    length += by;
  };
  straight(first);
  let turn = 0;
  for (let n = 1; n <= bends; n++) {
    if (n > 1 || !s.round) turn += (num(p, `turn${n}`) * Math.PI) / 180;
    const angle = (num(p, `angle${n}`) * Math.PI) / 180;
    const least = reach(s, turn) + 0.2;
    let radius = num(p, `radius${n}`);
    if (radius < least) {
      radius = least;
      warnings.push(said((unit) => tr('Bend {n}: the radius was raised to {radius} so that the inside does not fold over.', { n, radius: lengthFixed(least, unit, 1) })));
    }
    const start = at;
    const towards = add(scale(start.u, Math.cos(turn)), start.v, Math.sin(turn));
    const center = add(start.p, towards, radius);
    const axis = cross(cross(start.u, start.v), towards);
    const steps = arcSegments(q, angle, 8);
    for (let i = 1; i <= steps; i++) {
      const a = (angle * i) / steps;
      at = { p: add(center, turned(towards, axis, a), -radius), u: turned(start.u, axis, a), v: turned(start.v, axis, a) };
      stations.push(at);
    }
    joints.add(at);
    length += radius * angle;
    straight(num(p, `leg${n}`));
  }
  return { stations, joints, length };
}

export const bar: GeneratorDef = {
  id: 'bar',
  name: tr('Bar'),
  category: 'bars',
  summary: tr('A round or rectangular bar, straight or bent up to six times.'),
  groups: [
    {
      title: tr('Bar'),
      params: [
        { key: 'length', label: tr('Length'), type: 'number', default: 40, min: 0, max: 1000, step: 1, unit: 'mm', help: tr('Sets the straight length before the first bend.') },
        { key: 'bends', label: tr('Bends'), type: 'number', default: 1, min: 0, max: MOST_BENDS, step: 1, integer: true, help: tr('Sets how many times the bar is bent.') },
      ],
    },
    sectionGroup({ diameter: 10, width: 10, height: 10, corner: 0, wall: 0 }),
    ...Array.from({ length: MOST_BENDS }, (_, i) => bendGroup(i + 1)),
  ],
  build(p, q): BuildResult {
    const warnings: string[] = [];
    const s = section(p);
    const wall = wallOf(p, [s], warnings);
    const { stations, joints, length } = path(p, s, q, warnings);
    const lofts = meetsItself(stations, s.round ? s.w : Math.hypot(s.w, s.h)) ? pieces(joints) : loft;
    return {
      solid: sweep(stations, s, wall, q, undefined, lofts),
      info: [lengthInfo(tr('Bar length'), length, 1), ...sizeInfo(s, wall)],
      warnings,
    };
  },
};
