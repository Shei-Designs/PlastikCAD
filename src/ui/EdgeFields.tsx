import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { plural, tr, trx } from '../i18n';
import type { EdgeSet, SceneNode } from '../model/types';
import { geometry } from '../state/geometry';
import { removeEdges, setEdges, startEdging, stopEdging, useEditor } from '../state/store';
import { lengthText } from '../units';
import type { BuildResult } from '../worker/protocol';
import { SliderField } from './Fields';
import { CloseIcon, EdgeIcon } from './icons';

/** The largest size offered before any edge has said how much room it has. */
const ANY_SIZE = 20;

/** The rounded and chamfered edges of an object: a line for each set of them, and the settings of the one being changed. */
export function EdgeFields({ node }: { node: SceneNode }) {
  const edging = useEditor((s) => (s.edging?.node === node.id ? s.edging : null));
  const unit = useEditor((s) => s.prefs.units);
  useSyncExternalStore(geometry.subscribe, geometry.getRevision);
  const entry = geometry.get(node);
  const built = entry?.state === 'ready' ? entry.result : null;
  const outcomes = useLast(node, built);
  const sets = node.edges ?? [];
  const locked = Boolean(node.locked);
  const open = built !== null && !built.watertight;

  const name = (s: EdgeSet): string => tr('{style} {size}, {edges}', { style: s.style === 'round' ? trx('edge', 'Round') : tr('Chamfer'), size: lengthText(s.size, unit), edges: plural(s.spots.length, '{n} edge', '{n} edges') });
  const settings = (index: number | null, own: Pick<EdgeSet, 'style' | 'size'>, largest: number) => (
    <>
      <div className="field">
        <div className="segmented" role="radiogroup" aria-label={tr('Edge finish')}>
          {(
            [
              ['round', trx('edge', 'Round'), tr('Rounds the edge to a radius')],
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
    </>
  );
  /** What there is to say of a set on the object as it is. */
  const word = (s: EdgeSet, i: number): string | null => {
    const o = outcomes?.[i];
    if (!o) return null;
    if (o.missing === s.spots.length) return tr('Not found: the object no longer has these edges.');
    if (o.largest === 0) return tr('No room: the faces beside these edges are too narrow.');
    if (s.size > o.largest + 0.005) return tr('Held to {size}, the most that fits.', { size: lengthText(o.largest, unit) });
    return o.missing > 0 ? plural(o.missing, '{n} edge not found: the object no longer has it.', '{n} edges not found: the object no longer has them.') : null;
  };

  return (
    <fieldset className="group">
      <legend>{tr('Edges')}</legend>
      {sets.map((s, i) => (
        <div key={i} className={edging?.set === i ? 'edge-set on' : 'edge-set'}>
          <div className="edge-row">
            <button type="button" className="edge-name" title={tr('Changes these edges')} aria-expanded={edging?.set === i} disabled={locked} onClick={() => (edging?.set === i ? stopEdging() : startEdging(node.id, i))}>
              {name(s)}
            </button>
            <button type="button" className="legend-button" title={tr('Make these edges sharp again')} aria-label={tr('Make these edges sharp again')} disabled={locked} onClick={() => removeEdges(node.id, i)}>
              <CloseIcon />
            </button>
          </div>
          {edging?.set === i && settings(i, s, outcomes?.[i]?.largest ?? 0)}
          {word(s, i) && <p className="edge-note">{word(s, i)}</p>}
        </div>
      ))}
      {edging && edging.set === null && <div className="edge-set on">{settings(null, edging, 0)}</div>}
      {!edging && (
        <button type="button" className="import-button" disabled={locked || open} title={open ? tr('Needs a watertight mesh') : tr('Rounds or chamfers the edges you pick')} onClick={() => startEdging(node.id)}>
          <EdgeIcon />
          {tr('Round edges…')}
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
