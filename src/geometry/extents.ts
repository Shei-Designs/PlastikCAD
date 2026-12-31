// How far a mesh reaches along the axes once it is moved and turned. Gone
// through corner by corner that takes milliseconds for a detailed mesh, and
// a robot in the test drive has every one of its links turned anew sixty
// times a second. So the corners are sorted once into blocks, and only the
// blocks that can hold the farthest corner are looked into.
import { emptyBounds } from '../model/math';
import type { Bounds, Mat } from '../model/math';

/** Blocks along each axis of the mesh's box. */
const BLOCKS = 12;

/** A mesh's corners by block: those of block `b` are `order[start[b]]` up to `order[start[b + 1]]`, inside the box `boxes` has for it (min, then max). */
export interface Blocks {
  positions: Float32Array;
  order: Uint32Array;
  start: Uint32Array;
  boxes: Float32Array;
}

export function blocksOf(positions: Float32Array): Blocks {
  const n = Math.floor(positions.length / 3);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 3; i++) {
    const r = i % 3;
    if (positions[i] < lo[r]) lo[r] = positions[i];
    if (positions[i] > hi[r]) hi[r] = positions[i];
  }
  const per = lo.map((v, r) => (hi[r] > v ? BLOCKS / (hi[r] - v) : 0));
  const cell = (i: number, r: number): number => Math.min(BLOCKS - 1, Math.floor((positions[i * 3 + r] - lo[r]) * per[r]));
  const of = new Uint16Array(n);
  const count = new Uint32Array(BLOCKS ** 3);
  for (let i = 0; i < n; i++) {
    of[i] = (cell(i, 0) * BLOCKS + cell(i, 1)) * BLOCKS + cell(i, 2);
    count[of[i]]++;
  }
  // Blocks with nothing in them are left out.
  const place = new Uint32Array(count.length);
  const start: number[] = [0];
  for (let b = 0; b < count.length; b++) {
    if (!count[b]) continue;
    place[b] = start.length - 1;
    start.push(start[start.length - 1] + count[b]);
  }
  const next = Uint32Array.from(start);
  const order = new Uint32Array(n);
  const boxes = new Float32Array((start.length - 1) * 6).map((_, k) => (k % 6 < 3 ? Infinity : -Infinity));
  for (let i = 0; i < n; i++) {
    const b = place[of[i]];
    order[next[b]++] = i;
    for (let r = 0; r < 3; r++) {
      const v = positions[i * 3 + r];
      if (v < boxes[b * 6 + r]) boxes[b * 6 + r] = v;
      if (v > boxes[b * 6 + 3 + r]) boxes[b * 6 + 3 + r] = v;
    }
  }
  return { positions, order, start: Uint32Array.from(start), boxes };
}

/** The bounds of a mesh's corners once `m` has moved them, each corner looked at. */
export function boundsOfCorners(p: Float32Array, m: Mat): Bounds {
  const bounds = emptyBounds();
  // Written out rather than calling apply(): imported meshes have millions of corners.
  const { min, max } = bounds;
  for (let i = 0; i < p.length; i += 3) {
    for (let r = 0; r < 3; r++) {
      const v = m[r] * p[i] + m[3 + r] * p[i + 1] + m[6 + r] * p[i + 2] + m[9 + r];
      if (v < min[r]) min[r] = v;
      if (v > max[r]) max[r] = v;
    }
  }
  return bounds;
}

/** The same bounds, to the last digit, from the corners' blocks. */
export function boundsOfBlocks({ positions: p, order, start, boxes }: Blocks, m: Mat): Bounds {
  const bounds = emptyBounds();
  const blocks = start.length - 1;
  const most = new Float64Array(blocks);
  for (let r = 0; r < 3; r++) {
    for (const way of [1, -1]) {
      const [x, y, z, off] = [way * m[r], way * m[3 + r], way * m[6 + r], way * m[9 + r]];
      // The farthest any corner of a block can be: its box's own corner on that side.
      let first = 0;
      for (let b = 0; b < blocks; b++) {
        const at = b * 6;
        most[b] = x * boxes[x > 0 ? at + 3 : at] + y * boxes[y > 0 ? at + 4 : at + 1] + z * boxes[z > 0 ? at + 5 : at + 2] + off;
        if (most[b] > most[first]) first = b;
      }
      let best = -Infinity;
      const look = (b: number): void => {
        for (let k = start[b]; k < start[b + 1]; k++) {
          const i = order[k] * 3;
          const v = x * p[i] + y * p[i + 1] + z * p[i + 2] + off;
          if (v > best) best = v;
        }
      };
      if (blocks) look(first);
      for (let b = 0; b < blocks; b++) if (b !== first && most[b] > best) look(b);
      if (way > 0) bounds.max[r] = best;
      else bounds.min[r] = -best;
    }
  }
  return bounds;
}
