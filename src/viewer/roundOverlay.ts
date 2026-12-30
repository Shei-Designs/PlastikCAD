// Putting a joint or a sensor on something round of a link: the shaft, bore or
// housing under the pointer, drawn as its rings and the axis it is round about
// before the click that takes it.
import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineSegments, Sprite, Vector3 } from 'three';
import type { FeatureIndex } from '../geometry/features';
import { roundUnder } from '../geometry/round';
import type { Round, Rounds } from '../geometry/round';
import { tr } from '../i18n';
import { lengthText } from '../units';
import type { FeatureIndexes } from './featureIndexes';
import type { SceneSync } from './sceneSync';
import { THEMES, pixelSize } from './stage';
import type { Stage } from './stage';

/** How far from a round edge (px) the pointer still takes hold of it. */
const REACH = 8;
/** How far past the ends of what is round its axis is drawn, px. */
const PAST = 46;
/** Links of more triangles than this are read away from the pointer's thread, from the moment the pick starts. */
const READ_APART = 4000;
const STEPS = 72;

export class RoundOverlay {
  private hot: Round | null = null;
  private waiting = false;
  private lines: LineSegments<BufferGeometry, LineBasicMaterial>;
  private dot: Sprite;
  /** What was found on the link so far, and the reading and directions it goes with. */
  private known: { index: FeatureIndex; along: unknown; rounds: Rounds } | null = null;

  constructor(
    private readonly stage: Pick<Stage, 'overlay' | 'camera' | 'raycaster' | 'renderer' | 'events' | 'grips' | 'options' | 'height' | 'requestRender'>,
    private readonly objects: SceneSync,
    private readonly indexes: FeatureIndexes,
  ) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array((2 * STEPS + 1) * 6), 3));
    this.lines = new LineSegments(geometry, new LineBasicMaterial({ transparent: true, opacity: 0.95, depthTest: false }));
    this.lines.renderOrder = 12;
    this.lines.frustumCulled = false;
    this.dot = new Sprite(this.stage.grips.dotHot);
    this.dot.renderOrder = 13;
    for (const o of [this.lines, this.dot]) {
      o.visible = false;
      o.raycast = () => {};
      this.stage.overlay.add(o);
    }
  }

  get shown(): boolean {
    return this.hot !== null;
  }

  /** The link on offer is read as soon as it is there, so that the pointer finds it ready. */
  sync(): void {
    const { rounds, theme } = this.stage.options;
    this.lines.material.color.set(THEMES[theme].picked);
    const d = rounds && this.objects.drawn.get(rounds.node);
    if (d) this.indexes.of(d, READ_APART);
    if (!rounds) {
      this.known = null;
      this.unhover();
    }
  }

  /** What is under the pointer: something round, the link where it is not (null), or anything else (undefined). */
  pick(): Round | null | undefined {
    const { rounds } = this.stage.options;
    this.waiting = false;
    if (!rounds) return undefined;
    const hit = this.objects.pick();
    if (hit?.item.node.id !== rounds.node) return undefined;
    const index = this.indexes.of(hit!.drawn, READ_APART);
    if (!index) {
      this.waiting = this.indexes.waiting(rounds.node);
      return null;
    }
    if (this.known?.index !== index || this.known.along !== rounds.along) this.known = { index, along: rounds.along, rounds: new Map() };
    const { x, y, z } = hit!.point;
    return roundUnder(index, [x, y, z], hit!.triangle, REACH * pixelSize(this.stage, hit!.point), rounds.along, this.known.rounds);
  }

  hover(round: Round | null, event: PointerEvent): void {
    this.stage.renderer.domElement.style.cursor = round ? 'pointer' : this.waiting ? 'progress' : '';
    this.stage.events.onReadout(round ? `Ø ${lengthText(2 * round.radius, this.stage.options.units)}` : this.waiting ? tr('Reading the shape…') : null, event.clientX, event.clientY);
    if (round === this.hot) return;
    this.hot = round;
    this.stage.requestRender();
  }

  unhover(): void {
    if (this.hot || this.waiting) this.stage.events.onReadout(null, 0, 0);
    this.waiting = false;
    if (this.hot) this.stage.requestRender();
    this.hot = null;
    this.lines.visible = this.dot.visible = false;
  }

  /** The rings at both ends, the axis reaching past them, and the place itself. */
  layout(): void {
    const r = this.hot;
    this.lines.visible = this.dot.visible = Boolean(r);
    if (!r) return;
    const at = new Vector3(...r.at);
    const axis = new Vector3(...r.axis);
    const u = new Vector3().crossVectors(axis, Math.abs(axis.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize();
    const v = new Vector3().crossVectors(axis, u);
    const px = pixelSize(this.stage, at);
    const position = this.lines.geometry.getAttribute('position') as BufferAttribute;
    let n = 0;
    const put = (p: Vector3) => position.setXYZ(n++, p.x, p.y, p.z);
    for (const end of [-1, 1]) {
      const c = at.clone().addScaledVector(axis, (end * r.length) / 2);
      const on = (i: number) => c.clone().addScaledVector(u, r.radius * Math.cos((2 * Math.PI * i) / STEPS)).addScaledVector(v, r.radius * Math.sin((2 * Math.PI * i) / STEPS));
      for (let i = 0; i < STEPS; i++) {
        put(on(i));
        put(on(i + 1));
      }
    }
    const reach = r.length / 2 + PAST * px;
    put(at.clone().addScaledVector(axis, -reach));
    put(at.clone().addScaledVector(axis, reach));
    position.needsUpdate = true;
    this.dot.position.copy(at);
    this.dot.scale.setScalar(16 * px);
  }

  dispose(): void {
    this.lines.geometry.dispose();
    this.lines.material.dispose();
  }
}
