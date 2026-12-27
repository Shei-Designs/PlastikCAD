import { useMemo, useState, useSyncExternalStore } from 'react';
import { plural, tr, trx } from '../i18n';
import { boundsSize, originOf, tidy, tidyAngle, tidyVec, unionBounds } from '../model/math';
import type { SceneNode, Vec3 } from '../model/types';
import { geometry } from '../state/geometry';
import { partFigures } from '../parts/figures';
import { pickOrigin, resizeNode, setTurn, toggleAboutOrigin, updateNode, useEditor } from '../state/store';
import { sizeText, unitName } from '../units';
import { NumberBox } from './Fields';
import { ChevronIcon, LinkIcon, PinIcon, SnapCenterIcon } from './icons';

/** Whether the dimensions are unfolded; kept for the session, across selections. */
let dimsOpen = false;

const AXES = ['X', 'Y', 'Z'] as const;
const SIZE_TAGS = [trx('size', 'W'), trx('size', 'D'), trx('size', 'H')] as const;

/**
 * The size, position and rotation of the selection, in the corner of the
 * viewport where the hand that is dragging grips already is. One object gets
 * all three rows; several get their overall size.
 */
export function TransformBox() {
  const scene = useEditor((s) => s.doc.scene);
  const selection = useEditor((s) => s.selection);
  const placing = useEditor((s) => s.placing);
  const unit = useEditor((s) => s.prefs.units);
  const nodes = useMemo(() => scene.filter((n) => selection.includes(n.id)), [scene, selection]);
  useSyncExternalStore(geometry.subscribe, geometry.getRevision);
  if (placing || nodes.length === 0) return null;
  if (nodes.length > 1) {
    const size = boundsSize(unionBounds(nodes.map((n) => geometry.bounds(n))));
    return (
      <div className="transform-box" role="group" aria-label={tr('Selection')}>
        <div className="transform-row">
          <span className="transform-label">{plural(nodes.length, '{n} object', '{n} objects')}</span>
          <span className="transform-facts">{sizeText(size, unit)}</span>
        </div>
      </div>
    );
  }
  return <Single node={nodes[0]} />;
}

/**
 * The figures a part works out about itself (pitch diameter and the like),
 * folded away above the size until asked for. Only parts have any.
 */
function Dimensions({ node }: { node: SceneNode }) {
  const unit = useEditor((s) => s.prefs.units);
  const [open, setOpen] = useState(dimsOpen);
  const info = node.type === 'part' ? partFigures(node).info : [];
  if (info.length === 0) return null;
  const toggle = () => {
    dimsOpen = !open;
    setOpen(!open);
  };
  return (
    <div className={open ? 'transform-dims open' : 'transform-dims'}>
      <button type="button" className="transform-dims-toggle" aria-expanded={open} onClick={toggle}>
        <ChevronIcon />
        {tr('Dimensions')}
      </button>
      {open && (
        <dl className="facts">
          {info.map((item) => (
            <div key={item.label}>
              <dt>{item.label}</dt>
              <dd>{unit === 'in' ? (item.inches ?? item.value) : item.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function Single({ node }: { node: SceneNode }) {
  const unit = useEditor((s) => s.prefs.units);
  // Millimeters go unsaid in the size and the position, as the app's own unit; inches are named.
  const named = unit === 'in' ? unitName(unit) : undefined;
  const [linked, setLinked] = useState(false);
  const low = geometry.bounds(node).min[2];
  const locked = Boolean(node.locked);
  const setPos = (axis: number, value: number) => {
    const pos: Vec3 = [...node.pos];
    // Z is shown as the height of the lowest point above the plate, which is what matters for printing.
    pos[axis] = axis === 2 ? tidy(node.pos[2] + value - low) : value;
    updateNode(node.id, { pos }, `pos:${node.id}:${axis}`);
  };
  const aboutOrigin = useEditor((s) => s.aboutOrigin);
  const picking = useEditor((s) => s.measuring?.origin === node.id);
  // Typing the origin's place moves the object, not the origin within it.
  const origin = originOf(node);
  const setOrigin = (axis: number, value: number) => {
    if (!origin) return;
    const pos: Vec3 = [...node.pos];
    pos[axis] = tidy(node.pos[axis] + value - origin[axis]);
    updateNode(node.id, { pos }, `origin:${node.id}:${axis}`);
  };
  const setRot = (axis: number, value: number) => {
    const rot: Vec3 = [...node.rot];
    rot[axis] = tidyAngle(value);
    setTurn(node, rot, `rot:${node.id}:${axis}`);
  };
  // Beside the origin, or the position of an object that has none.
  const pin = (
    <button type="button" className={picking ? 'legend-button on' : 'legend-button'} title={tr('Moves the origin to a point you click')} aria-label={tr('Pick the origin')} aria-pressed={picking} disabled={locked} onClick={pickOrigin}>
      <PinIcon />
    </button>
  );
  return (
    <div className={unit === 'in' ? 'transform-box inches' : 'transform-box'} role="group" aria-label={tr('Size, position and rotation')}>
      <Dimensions node={node} />
      <div className="transform-row">
        <span className="transform-label">
          {tr('Size')}
          <button type="button" className={linked ? 'legend-button on' : 'legend-button'} title={tr('Keep proportions')} aria-label={tr('Keep proportions')} aria-pressed={linked} onClick={() => setLinked(!linked)}>
            <LinkIcon />
          </button>
        </span>
        {SIZE_TAGS.map((tag, axis) => (
          <NumberBox key={tag} tag={tag} label={[tr('Width (X)'), tr('Depth (Y)'), tr('Height (Z)')][axis]} value={node.size[axis]} unit={named} length min={0.01} max={100000} disabled={locked} onChange={(v) => resizeNode(node, axis as 0 | 1 | 2, v, linked)} />
        ))}
      </div>
      <div className="transform-row">
        <span className="transform-label">
          {tr('Position')}
          {!origin && pin}
        </span>
        {AXES.map((tag, axis) => (
          <NumberBox key={tag} tag={tag} label={axis === 2 ? tr('Height above the plate') : tr('{axis} of the center', { axis: tag })} value={axis === 2 ? low : node.pos[axis]} unit={named} length min={-100000} max={100000} disabled={locked} onChange={(v) => setPos(axis, v)} />
        ))}
      </div>
      {origin && (
        <div className="transform-row">
          <span className="transform-label">
            {tr('Origin')}
            {pin}
          </span>
          {AXES.map((tag, axis) => (
            <NumberBox key={tag} tag={tag} label={tr('{axis} of the origin', { axis: tag })} value={tidyVec(origin)[axis]} unit={named} length min={-100000} max={100000} disabled={locked} onChange={(v) => setOrigin(axis, v)} />
          ))}
        </div>
      )}
      <div className="transform-row">
        <span className="transform-label">
          {tr('Rotation')}
          {origin && (
            <button type="button" className={aboutOrigin ? 'legend-button on' : 'legend-button'} title={tr('Turns the object about its origin')} aria-label={tr('Turn about the origin')} aria-pressed={aboutOrigin} onClick={toggleAboutOrigin}>
              <SnapCenterIcon />
            </button>
          )}
        </span>
        {AXES.map((tag, axis) => (
          <NumberBox key={tag} tag={tag} unit="°" label={tr('Rotation about {axis}', { axis: tag })} value={node.rot[axis]} step={15} min={-360} max={360} disabled={locked} onChange={(v) => setRot(axis, v)} />
        ))}
      </div>
    </div>
  );
}
