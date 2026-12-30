// Edge mode on the plate: the edges of one object to pick from, drawn over it,
// the picked ones lit. The object is drawn with its edges finished, so an edge
// is taken by where it is on screen and not by what is hit under the pointer:
// where the edge was there may be nothing left.
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial, Raycaster, Vector2, Vector3 } from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { EdgeLine } from '../geometry/edges';
import { flipSigns, frameMatrix } from '../model/math';
import type { SceneSync } from './sceneSync';
import { THEMES, toMatrix4 } from './stage';
import type { Stage } from './stage';

/** How far from an edge (px) the pointer, and a finger, still take hold of it. */
const REACH = 10;
const TOUCH_REACH = 22;

/** How an edge is drawn: on offer, in another set, in the one being changed, and those under the pointer. */
const LOOKS = {
  // One with no room for a finish, which cannot be picked.
  tight: { linewidth: 1, opacity: 0.15 },
  offered: { linewidth: 1.5, opacity: 0.45 },
  elsewhere: { linewidth: 2.5, opacity: 0.7 },
  picked: { linewidth: 4, opacity: 1 },
  hot: { linewidth: 4, opacity: 1 },
  // A picked edge stays the color of the picked, so that a click is seen to have done something.
  hotPicked: { linewidth: 7, opacity: 1 },
};
type Look = keyof typeof LOOKS;
const ORDER: Record<Look, number> = { tight: 13, offered: 13, elsewhere: 13, picked: 14, hot: 15, hotPicked: 15 };

export class EdgeOverlay {
  private hot: number | null = null;
  /** All the edges of a look are drawn at once, as a mesh may have thousands: which they are, and what draws them. */
  private readonly groups = new Map<Look, { of: number[]; drawn: LineSegments2 }>();
  /** The edges it was last drawn for. */
  private drawn: Pick<EdgeLine, 'points' | 'tight'>[] | null = null;
  /** Made once and kept: with its last material gone a shader is let go, and making it again holds up a frame. */
  private readonly materials = Object.fromEntries(
    Object.entries(LOOKS).map(([look, { linewidth, opacity }]) => [look, new LineMaterial({ linewidth, transparent: opacity < 1, opacity, depthTest: false, depthWrite: false })]),
  ) as Record<Look, LineMaterial>;
  private readonly holder = new Group();
  /** What would fill the hole asked about, by its number; the others are only outlined. */
  private readonly caps = new Map<number, Mesh<BufferGeometry, MeshBasicMaterial>>();
  private readonly capMaterials = [0.4, 0.65].map((opacity) => new MeshBasicMaterial({ transparent: true, opacity, side: DoubleSide, depthTest: false, depthWrite: false }));

  constructor(
    private readonly stage: Pick<Stage, 'overlay' | 'camera' | 'raycaster' | 'renderer' | 'events' | 'options' | 'height' | 'requestRender'>,
    private readonly objects: SceneSync,
  ) {
    this.holder.matrixAutoUpdate = false;
    stage.overlay.add(this.holder);
  }

  /** The edges where the object has them now. */
  sync(): void {
    const o = this.stage.options.edging;
    if (this.drawn !== (o?.lines ?? null)) {
      this.clear();
      this.hot = null;
    }
    if (!o) return;
    this.place();
    if (!this.drawn) {
      this.drawn = o.lines;
      o.lines.forEach(({ cap }, i) => {
        if (!cap) return;
        const mesh = new Mesh(new BufferGeometry().setAttribute('position', new BufferAttribute(cap, 3)), this.capMaterials[0]);
        mesh.renderOrder = 12;
        this.caps.set(i, mesh);
        this.holder.add(mesh);
      });
    }
    const { theme } = this.stage.options;
    for (const look of Object.keys(LOOKS) as Look[]) this.materials[look].color.set(look !== 'hot' ? (o.holes ? THEMES[theme].picked : THEMES[theme].accent) : theme === 'dark' ? 0xffffff : 0x1b1f27);
    const [picked, others] = [new Set(o.picked), new Set(o.others)];
    for (const material of this.capMaterials) material.color.set(THEMES[theme].picked);
    this.caps.forEach((cap, i) => {
      cap.visible = picked.has(i);
      cap.material = this.capMaterials[i === this.hot ? 1 : 0];
    });
    const looks = Object.fromEntries((Object.keys(LOOKS) as Look[]).map((look) => [look, [] as number[]])) as Record<Look, number[]>;
    o.lines.forEach(({ tight }, i) => {
      const mine = picked.has(i);
      looks[i === this.hot ? (mine ? 'hotPicked' : 'hot') : mine ? 'picked' : others.has(i) ? 'elsewhere' : tight ? 'tight' : 'offered'].push(i);
    });
    for (const look of Object.keys(LOOKS) as Look[]) this.group(look, looks[look]);
  }

  /** Has the edges numbered `of`, and no others, drawn in a look. */
  private group(look: Look, of: number[]): void {
    const had = this.groups.get(look);
    if (had && had.of.length === of.length && had.of.every((line, i) => line === of[i])) return;
    if (had) {
      this.holder.remove(had.drawn);
      had.drawn.geometry.dispose();
      this.groups.delete(look);
    }
    if (!of.length) return;
    // From each point to the next, as pairs.
    const pairs = new Float32Array(of.reduce((sum, line) => sum + Math.max(0, this.drawn![line].points.length / 3 - 1), 0) * 6);
    let at = 0;
    for (const line of of) {
      const { points } = this.drawn![line];
      for (let i = 0; i + 5 < points.length; i += 3, at += 6) pairs.set(points.subarray(i, i + 6), at);
    }
    const drawn = new LineSegments2(new LineSegmentsGeometry().setPositions(pairs), this.materials[look]);
    drawn.renderOrder = ORDER[look];
    this.groups.set(look, { of, drawn });
    this.holder.add(drawn);
  }

  /** Puts the edges where the object stands: turned and mirrored with it, at its size already. */
  private place(): void {
    const { node } = this.stage.options.edging!;
    toMatrix4(frameMatrix(node), this.holder.matrix);
    this.holder.matrix.scale(new Vector3(...flipSigns(node.flip)));
    this.holder.updateMatrixWorld(true);
  }

  /** Where the ring numbered `line` is, how far it reaches, and which way out of the object it faces (it is wound as its cap is). */
  ring(line: number): { center: Vector3; radius: number; out: Vector3 } | null {
    const points = this.drawn?.[line]?.points;
    if (!points) return null;
    const at = Array.from({ length: points.length / 3 - 1 }, (_, i) => new Vector3().fromArray(points, i * 3).applyMatrix4(this.holder.matrix));
    const center = at.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(at.length);
    const out = new Vector3();
    at.forEach((p, i) => out.add(p.clone().sub(center).cross(at[(i + 1) % at.length].clone().sub(center))));
    if (this.holder.matrix.determinant() < 0) out.negate();
    return { center, radius: Math.max(...at.map((p) => p.distanceTo(center))), out: out.normalize() };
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
    // Written out rather than with vectors: this is done for every edge at every move of the pointer.
    const m = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.holder.matrix).elements;
    const picked = new Set(o.picked);
    o.lines.forEach(({ points, tight }, line) => {
      if (tight && !picked.has(line)) return;
      let best = Infinity;
      let where = 0;
      let part = 0;
      let [px, py, before] = [0, 0, false];
      for (let i = 0; i < points.length; i += 3) {
        const [x, y, z] = [points[i], points[i + 1], points[i + 2]];
        const w = m[3] * x + m[7] * y + m[11] * z + m[15];
        const depth = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
        const shown = depth < 1 && depth > -1;
        const qx = (((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) / 2) * rect.width - at.x;
        const qy = ((1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) / 2) * rect.height - at.y;
        if (shown && before) {
          const [sx, sy] = [qx - px, qy - py];
          const t = Math.max(0, Math.min(1, -(px * sx + py * sy) / Math.max(sx * sx + sy * sy, 1e-9)));
          const distance = Math.hypot(px + sx * t, py + sy * t);
          if (distance < best) [best, where, part] = [distance, i - 3, t];
        }
        [px, py, before] = [qx, qy, shown];
      }
      if (best <= reach) near.push({ line, distance: best, point: new Vector3().fromArray(points, where).lerp(new Vector3().fromArray(points, where + 3), part).applyMatrix4(this.holder.matrix) });
    });
    near.sort((x, y) => x.distance - y.distance);
    return near.find((n) => this.inView(n.point))?.line ?? this.pickCap(at, rect);
  }

  /** The number of the hole whose filling is under the pointer. It is drawn over everything, so it is taken through everything. */
  private pickCap(at: Vector2, rect: DOMRect): number | null {
    const shown = [...this.caps].filter(([, cap]) => cap.visible);
    if (!shown.length) return null;
    const caster = new Raycaster();
    caster.setFromCamera(new Vector2((at.x / rect.width) * 2 - 1, 1 - (at.y / rect.height) * 2), this.stage.camera);
    return shown.find(([, cap]) => caster.intersectObject(cap).length)?.[0] ?? null;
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
    for (const { drawn } of this.groups.values()) {
      this.holder.remove(drawn);
      drawn.geometry.dispose();
    }
    this.groups.clear();
    for (const cap of this.caps.values()) {
      this.holder.remove(cap);
      cap.geometry.dispose();
    }
    this.caps.clear();
    this.drawn = null;
  }

  dispose(): void {
    this.clear();
    for (const m of [...Object.values(this.materials), ...this.capMaterials]) m.dispose();
    this.stage.overlay.remove(this.holder);
  }
}
