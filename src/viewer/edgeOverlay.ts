// Edge mode on the plate: the edges of one object to pick from, drawn over it,
// the picked ones lit. The object is drawn with its edges finished, so an edge
// is taken by where it is on screen and not by what is hit under the pointer:
// where the edge was there may be nothing left.
import { Group, Vector2, Vector3 } from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { flipSigns, frameMatrix } from '../model/math';
import type { SceneSync } from './sceneSync';
import { THEMES, toMatrix4 } from './stage';
import type { Stage } from './stage';

/** How far from an edge (px) the pointer, and a finger, still take hold of it. */
const REACH = 10;
const TOUCH_REACH = 22;

export class EdgeOverlay {
  private hot: number | null = null;
  private lines: Line2[] = [];
  private materials: LineMaterial[] = [];
  private readonly holder = new Group();

  constructor(
    private readonly stage: Pick<Stage, 'overlay' | 'camera' | 'raycaster' | 'renderer' | 'events' | 'options' | 'height' | 'requestRender'>,
    private readonly objects: SceneSync,
  ) {
    this.holder.matrixAutoUpdate = false;
    stage.overlay.add(this.holder);
  }

  /** The edges where the object has them now. */
  sync(): void {
    this.clear();
    const o = this.stage.options.edging;
    if (!o) {
      this.hot = null;
      return;
    }
    this.place();
    const { theme } = this.stage.options;
    const canvas = this.stage.renderer.domElement;
    const material = (color: number, linewidth: number, opacity: number): LineMaterial => {
      const m = new LineMaterial({ color, linewidth, transparent: opacity < 1, opacity, depthTest: false, depthWrite: false });
      m.resolution.set(canvas.clientWidth, canvas.clientHeight);
      this.materials.push(m);
      return m;
    };
    const { accent } = THEMES[theme];
    const offered = material(accent, 1.5, 0.45);
    const elsewhere = material(accent, 2.5, 0.7);
    const picked = material(accent, 4, 1);
    const hot = material(theme === 'dark' ? 0xffffff : 0x1b1f27, 4, 1);
    // Under the pointer a picked edge stays the color of the picked, so that a click is seen to have done something.
    const hotPicked = material(accent, 7, 1);
    o.lines.forEach(({ points }, i) => {
      const geometry = new LineGeometry();
      geometry.setPositions(points);
      const line = new Line2(geometry, i === this.hot ? (o.picked.includes(i) ? hotPicked : hot) : o.picked.includes(i) ? picked : o.others.includes(i) ? elsewhere : offered);
      line.renderOrder = i === this.hot ? 15 : o.picked.includes(i) ? 14 : 13;
      this.lines.push(line);
      this.holder.add(line);
    });
  }

  /** Puts the edges where the object stands: turned and mirrored with it, at its size already. */
  private place(): void {
    const { node } = this.stage.options.edging!;
    toMatrix4(frameMatrix(node), this.holder.matrix);
    this.holder.matrix.scale(new Vector3(...flipSigns(node.flip)));
    this.holder.updateMatrixWorld(true);
  }

  /** The number of the edge under the pointer: the nearest on screen that nothing stands in front of. */
  pick(event: PointerEvent): number | null {
    const o = this.stage.options.edging;
    if (!o) return null;
    const rect = this.stage.renderer.domElement.getBoundingClientRect();
    const at = new Vector2(event.clientX - rect.left, event.clientY - rect.top);
    const reach = event.pointerType === 'touch' ? TOUCH_REACH : REACH;
    const { camera } = this.stage;
    camera.updateMatrixWorld();
    const near: { line: number; distance: number; point: Vector3 }[] = [];
    const [a, b, p, q] = [new Vector3(), new Vector3(), new Vector2(), new Vector2()];
    const onScreen = (v: Vector3, out: Vector2): boolean => {
      const s = v.clone().project(camera);
      out.set(((s.x + 1) / 2) * rect.width, ((1 - s.y) / 2) * rect.height);
      return s.z < 1 && s.z > -1;
    };
    o.lines.forEach(({ points }, line) => {
      let best: (typeof near)[number] | null = null;
      for (let i = 0; i + 5 < points.length; i += 3) {
        a.fromArray(points, i).applyMatrix4(this.holder.matrix);
        b.fromArray(points, i + 3).applyMatrix4(this.holder.matrix);
        if (!onScreen(a, p) || !onScreen(b, q)) continue;
        const span = q.clone().sub(p);
        const t = Math.max(0, Math.min(1, at.clone().sub(p).dot(span) / Math.max(span.lengthSq(), 1e-9)));
        const distance = p.clone().addScaledVector(span, t).distanceTo(at);
        if (distance <= reach && (!best || distance < best.distance)) best = { line, distance, point: a.clone().lerp(b, t) };
      }
      if (best) near.push(best);
    });
    near.sort((x, y) => x.distance - y.distance);
    return near.find((n) => this.inView(n.point))?.line ?? null;
  }

  /** Whether nothing stands between the camera and a point on an edge. What the edge's own filling adds in front of it does not count. */
  private inView(point: Vector3): boolean {
    const { ray } = this.stage.raycaster;
    const before = { origin: ray.origin.clone(), direction: ray.direction.clone() };
    ray.origin.copy(this.stage.camera.position);
    ray.direction.copy(point).sub(ray.origin);
    const distance = ray.direction.length();
    ray.direction.normalize();
    const hit = this.objects.pick();
    ray.origin.copy(before.origin);
    ray.direction.copy(before.direction);
    return !hit || hit.point.distanceTo(this.stage.camera.position) > distance - Math.max(distance * 0.005, this.stage.options.edging!.clearance);
  }

  hover(line: number | null): void {
    this.stage.renderer.domElement.style.cursor = line === null ? '' : 'pointer';
    if (line === this.hot) return;
    this.hot = line;
    this.sync();
    this.stage.requestRender();
  }

  private clear(): void {
    for (const line of this.lines) {
      this.holder.remove(line);
      line.geometry.dispose();
    }
    for (const m of this.materials) m.dispose();
    this.lines = [];
    this.materials = [];
  }

  dispose(): void {
    this.clear();
    this.stage.overlay.remove(this.holder);
  }
}
