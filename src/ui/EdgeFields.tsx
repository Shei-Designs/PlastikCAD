import { useEffect, useId, useMemo, useRef, useSyncExternalStore } from 'react';
import { locale, plural, tr } from '../i18n';
import type { EdgeSet, SceneNode } from '../model/types';
import { geometry } from '../state/geometry';
import { removeEdges, setEdges, startEdging, stopEdging, useEditor } from '../state/store';
import { lengthText } from '../units';
import type { BuildResult } from '../worker/protocol';
import { SliderField } from './Fields';
import { Hint } from './Hint';
import { CloseIcon, EdgeIcon } from './icons';

/** The largest size offered before any edge has said how much room it has. */
const ANY_SIZE = 20;
/** An object with more triangles than this may have edges and none of them drawn (see `EDGE_LIMIT` in the kernel). */
const MANY = 80_000;

const count = (n: number): string => n.toLocaleString(locale);

/** The rounded and chamfered edges of an object: a line for each set of them, and the settings of the one being changed. */
export function EdgeFields({ node }: { node: SceneNode }) {
  const smoothId = useId();
  const edging = useEditor((s) => (s.edging?.node === node.id ? s.edging : null));
  const unit = useEditor((s) => s.prefs.units);
  useSyncExternalStore(geometry.subscribe, geometry.getRevision);
  const entry = geometry.get(node);
  const built = entry?.state === 'ready' ? entry.result : null;
  const outcomes = useLast(node, built);
  const sets = node.edges ?? [];
  const locked = Boolean(node.locked);
  const open = built !== null && !built.watertight;

  const name = (s: EdgeSet): string => tr('{style} {size}, {edges}', { style: s.style === 'round' ? tr('Fillet') : tr('Chamfer'), size: lengthText(s.size, unit), edges: plural(s.spots.length, '{n} edge', '{n} edges') });
  const settings = (index: number | null, own: Pick<EdgeSet, 'style' | 'size' | 'smooth'>, largest: number) => (
    <>
      <div className="field">
        <div className="segmented" role="radiogroup" aria-label={tr('Edge finish')}>
          {(
            [
              ['round', tr('Fillet'), tr('Rounds the edge to a radius')],
              ['chamfer', tr('Chamfer'), tr('Cuts the edge straight across')],
            ] as const
          ).map(([style, label, title]) => (
            <button key={style} type="button" role="radio" aria-checked={own.style === style} className={own.style === style ? 'on' : ''} title={title} disabled={locked} onClick={() => setEdges(node.id, index, { style })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <SliderField
        label={own.style === 'round' ? tr('Radius') : tr('Width')}
        help={own.style === 'round' ? tr('Sets the radius of the edge.') : tr('Sets how far the cut reaches along each face.')}
        value={own.size}
        min={0.1}
        max={largest > 0 ? Math.max(largest, 0.1) : ANY_SIZE}
        step={0.1}
        unit="mm"
        length
        disabled={locked}
        onChange={(size) => setEdges(node.id, index, { size })}
      />
      {own.style === 'round' && (
        <div className="field inline">
          <label htmlFor={smoothId} title={tr('Rounds the corners where these edges meet')}>{tr('Smooth corners')}</label>
          <input id={smoothId} className="switch" type="checkbox" role="switch" checked={own.smooth === true} disabled={locked} onChange={(e) => setEdges(node.id, index, { smooth: e.target.checked })} />
        </div>
      )}
    </>
  );
  /** The largest size to offer for a set. One edge of a mesh may have room for hundreds of millimeters, which leaves no slider for the rest. */
  const most = (s: EdgeSet, o: NonNullable<BuildResult['outcomes']>[number] | undefined): number => (o?.each ? Math.min(o.largest, Math.max(ANY_SIZE, s.size)) : o?.largest ?? 0);
  /** How a set is not as it was asked for on the object as it is, in a few words, and why; null for one that is. */
  const note = (s: EdgeSet, i: number): { text: string; why: string } | null => {
    const o = outcomes?.[i];
    if (!o) return null;
    const there = s.spots.length - o.missing;
    if (there === 0) return { text: tr('Edges not found'), why: tr('The object no longer has these edges.') };
    if (o.largest === 0) return { text: tr('No room for these edges'), why: tr('The faces beside these edges are too narrow.') };
    const narrow = o.sharp.length - o.unsound.edges;
    const unsound = o.unsound.edges + o.unsound.corners;
    const creased = s.style === 'round' ? o.creased : 0;
    const held = s.size > o.largest + 0.005;
    const done = there - o.sharp.length;
    const text = [
      ...(held ? [tr('Held to {size}', { size: lengthText(o.largest, unit) })] : []),
      ...(done < s.spots.length ? [tr('{done} of {all} edges finished', { done: count(done), all: count(s.spots.length) })] : []),
    ];
    if (!text.length && creased + unsound > 0) text.push(tr('Some corners keep their crease'));
    if (!text.length) return null;
    const why = [
      ...(held ? [tr('{size} is the most that fits.', { size: lengthText(o.largest, unit) })] : []),
      ...(narrow > 0 ? [plural(narrow, '{n} edge stays sharp: the faces beside it are too narrow.', '{n} edges stay sharp: the faces beside them are too narrow.')] : []),
      ...(o.missing > 0 ? [plural(o.missing, '{n} edge not found: the object no longer has it.', '{n} edges not found: the object no longer has them.')] : []),
      ...(creased ? [plural(creased, '{n} corner keeps its crease: it has no room or a curved face.', '{n} corners keep their crease: they have no room or a curved face.')] : []),
      ...(unsound ? [plural(unsound, '{n} place stays as it was: the mesh is too uneven there.', '{n} places stay as they were: the mesh is too uneven there.')] : []),
    ];
    return { text: text.join(' · '), why: why.join(' ') };
  };
  // A ball has nothing to pick. The lines drawn on an object are its sharp edges, so without any there are none.
  const edgeless = built ? built.watertight && !built.edges?.length && built.triangles < MANY : node.type === 'shape' && (node.shape === 'sphere' || node.shape === 'torus');
  if (edgeless && sets.length === 0 && !edging) return null;

  return (
    <fieldset className="group">
      <legend>{tr('Edges')}</legend>
      {sets.map((s, i) => {
        const said = note(s, i);
        return (
          <div key={i} className={edging?.set === i ? 'edge-set on' : 'edge-set'}>
            <div className="edge-row">
              <button type="button" className="edge-name" title={tr('Changes these edges')} aria-expanded={edging?.set === i} disabled={locked} onClick={() => (edging?.set === i ? stopEdging() : startEdging(node.id, i))}>
                {name(s)}
              </button>
              <button type="button" className="legend-button" title={tr('Make these edges sharp again')} aria-label={tr('Make these edges sharp again')} disabled={locked} onClick={() => removeEdges(node.id, i)}>
                <CloseIcon />
              </button>
            </div>
            {edging?.set === i && settings(i, s, most(s, outcomes?.[i]))}
            {said && (
              <p className="edge-note">
                <span className="clip">{said.text}</span>
                <Hint text={said.why} />
              </p>
            )}
          </div>
        );
      })}
      {edging && edging.set === null && <div className="edge-set on">{settings(null, edging, 0)}</div>}
      {!edging && (
        <button type="button" className="import-button" data-control="edges" disabled={locked || open} title={open ? tr('Needs a watertight mesh') : tr('Fillets or chamfers the edges you pick')} onClick={() => startEdging(node.id)}>
          <EdgeIcon />
          {tr('Fillet / Chamfer…')}
        </button>
      )}
    </fieldset>
  );
}

/** What the build said of the edges, kept while the next one is made, so that the panel does not jump with every step of a slider. */
function useLast(node: SceneNode, built: BuildResult | null): BuildResult['outcomes'] {
  const last = useRef<BuildResult['outcomes']>(undefined);
  const shape = useMemo(() => `${node.id}:${node.edges?.map((s) => s.spots.length).join(',')}`, [node]);
  const of = useRef(shape);
  if (of.current !== shape) last.current = undefined;
  of.current = shape;
  useEffect(() => {
    if (built) last.current = built.outcomes;
  }, [built]);
  return built ? built.outcomes : last.current;
}
