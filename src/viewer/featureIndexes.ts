// What can be taken hold of on the drawn objects, read from their meshes once
// per geometry and placement and kept while they last: for the Measure tool,
// and for putting a joint on something round.
import { Vector3 } from 'three';
import { indexFeatures } from '../geometry/features';
import type { FeatureIndex } from '../geometry/features';
import type { BuildResult } from '../worker/protocol';
import type { Drawn, SceneSync } from './sceneSync';
import type { Stage } from './stage';

/**
 * A mesh of more triangles than this is read away from the pointer's thread
 * (it takes about a second per half million), and nothing on it can be taken
 * hold of until that is done. Anything smaller is read on the spot, in a few
 * milliseconds.
 */
const READ_APART = 50_000;

export class FeatureIndexes {
  private indexes = new Map<string, { shown: BuildResult; key: string; index: FeatureIndex }>();
  /** The large meshes being read (see `READ_APART`), or that could not be: asked for once per geometry and placement. */
  private reading = new Map<string, { shown: BuildResult; key: string }>();

  /** `onRead` is called when a mesh read apart is there to be used. */
  constructor(
    private readonly stage: Pick<Stage, 'events'>,
    private readonly objects: SceneSync,
    private readonly onRead: () => void,
  ) {}

  /** The features of a drawn object as placed; null while they are being read. Above `apart` triangles they are read away from the pointer's thread. */
  of(d: Drawn, apart = READ_APART): FeatureIndex | null {
    const shown = d.shown;
    if (!shown) return null;
    d.mesh.updateMatrixWorld();
    const key = d.mesh.matrixWorld.elements.map((v) => v.toFixed(5)).join(',');
    const id = d.item.node.id;
    const had = this.indexes.get(id);
    if (had && had.shown === shown && had.key === key) return had.index;
    const read = this.stage.events.featuresOf;
    if (read && shown.triangles > apart) {
      const asked = this.reading.get(id);
      if (asked && asked.shown === shown && asked.key === key) return null;
      const mine = { shown, key };
      this.reading.set(id, mine);
      // A copy to hand over: the mesh itself stays with the renderer.
      read(shown.render.positions.slice(), [...d.mesh.matrixWorld.elements]).then(
        (index) => {
          // The object has changed or moved meanwhile: this reading is of what it was.
          if (this.reading.get(id) !== mine) return;
          this.reading.delete(id);
          this.indexes.set(id, { shown, key, index });
          this.onRead();
        },
        (e: unknown) => {
          // Called off along with other work of the worker's: the pointer's next move asks again.
          if (e instanceof Error && e.name === 'Cancelled') {
            if (this.reading.get(id) === mine) this.reading.delete(id);
          }
          // Otherwise left as asked for, so that the pointer's every move does not ask, and fail, again.
          else console.warn(e);
        },
      );
      return null;
    }
    const src = shown.render.positions;
    const out = new Float32Array(src.length);
    const v = new Vector3();
    for (let i = 0; i < src.length; i += 3) {
      v.set(src[i], src[i + 1], src[i + 2]).applyMatrix4(d.mesh.matrixWorld);
      out[i] = v.x;
      out[i + 1] = v.y;
      out[i + 2] = v.z;
    }
    const index = indexFeatures(out);
    this.indexes.set(id, { shown, key, index });
    return index;
  }

  /** Whether an object is still being read. */
  waiting(id: string): boolean {
    return this.reading.has(id);
  }

  /** A reading goes with the object, or the geometry, it was made from. */
  prune(): void {
    for (const [id, entry] of this.indexes) if (this.objects.drawn.get(id)?.shown !== entry.shown) this.indexes.delete(id);
    for (const [id, entry] of this.reading) if (this.objects.drawn.get(id)?.shown !== entry.shown) this.reading.delete(id);
  }

  dispose(): void {
    this.indexes.clear();
    this.reading.clear();
  }
}
