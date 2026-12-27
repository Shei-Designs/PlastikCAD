// What the viewer says of the object picked: its name, kind and size at a glance, and unfolded, its
// settings to read and its scale to change. A group lists what it is made of, each with its own.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { plural, tr, trx } from '../../i18n';
import { boundsSize, unionBounds } from '../../model/math';
import { factorOf } from '../../model/scale';
import type { SceneNode } from '../../model/types';
import { geometry } from '../../state/geometry';
import { ghostSelected, hideSelected, select, setHighlight, setScale, useEditor } from '../../state/store';
import { sizeText } from '../../units';
import { NumberBox } from '../Fields';
import { ChevronIcon, CloseIcon, GhostIcon, EyeOffIcon, WarningIcon } from '../icons';
import { kindOf } from '../nodeKind';
import { viewerRef } from '../Viewport';
import { factsOf, warningsOf } from './facts';

/** The settings of an object and of all it is made of. `path` leads to it from the top, for pointing it out in the view. */
function Facts({ node, path }: { node: SceneNode; path: string[] }) {
  const unit = useEditor((s) => s.prefs.units);
  const assets = useEditor((s) => s.doc.assets);
  return (
    <>
      {node.note && <p className="phone-note">{node.note}</p>}
      {warningsOf(node, unit).map((w) => (
        <p key={w} className="phone-warning">
          <WarningIcon />
          {w}
        </p>
      ))}
      {factsOf(node, assets, unit).map((group) => (
        <section key={group.title} className="phone-facts">
          <h3>{group.title}</h3>
          <dl className="facts">
            {group.facts.map((f, i) => (
              <div key={i}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {node.type === 'group' && (
        <section className="phone-facts">
          <h3>{tr('Made of')}</h3>
          {node.children.map((c) => (
            <Piece key={c.id} node={c} path={[...path, c.id]} />
          ))}
        </section>
      )}
    </>
  );
}

function Piece({ node, path }: { node: SceneNode; path: string[] }) {
  const [open, setOpen] = useState(false);
  const toggle = (): void => {
    setHighlight(open ? null : path);
    setOpen(!open);
  };
  return (
    <div className="phone-piece">
      <button type="button" className="phone-piece-head" aria-expanded={open} onClick={toggle}>
        <span className={node.hole ? 'dot hole' : 'dot'} style={{ background: node.hole ? undefined : node.color }} />
        <span className="clip grow">{node.name}</span>
        <span className="phone-kind">{node.hole ? tr('{kind}, hole', { kind: kindOf(node) }) : kindOf(node)}</span>
        <ChevronIcon />
      </button>
      {open && <Facts node={node} path={path} />}
    </div>
  );
}

const sides = [trx('size', 'W'), trx('size', 'D'), trx('size', 'H')];
const sideNames = [tr('Width (X)'), tr('Depth (Y)'), tr('Height (Z)')];

/** The scale of an object, or with none given of the whole design: as a percentage, or by the size one side is to have. */
export function ScaleFields({ node }: { node: SceneNode | null }) {
  const scene = useEditor((s) => s.doc.scene);
  const scaling = useEditor((s) => s.scaling);
  const unit = useEditor((s) => s.prefs.units);
  useSyncExternalStore(geometry.subscribe, geometry.getRevision);
  // An object's own scale, beside the design's; each is changed by itself.
  const own = node ? (scaling?.each[node.id] ?? 1) : (scaling?.whole ?? 1);
  const solid = scene.filter((n) => !n.hidden && !n.hole);
  const size = node ? node.size : solid.length ? boundsSize(unionBounds(solid.map((n) => geometry.bounds(n)))) : null;
  const to = (factor: number): void => {
    setScale(node?.id ?? null, factor);
    // Once the view has the objects at their new size.
    requestAnimationFrame(() => viewerRef.current?.fit());
  };
  return (
    <section className="phone-scale" aria-label={tr('Scale')}>
      <div className="phone-scale-row">
        <h3>{tr('Scale')}</h3>
        <NumberBox label={tr('Scale')} value={own * 100} unit="%" min={0.1} max={100000} places={2} onChange={(v) => to(v / 100)} />
        <button type="button" className="chip" disabled={own === 1} onClick={() => to(1)}>
          {tr('Reset')}
        </button>
      </div>
      {size && (
        <div className="phone-scale-row sizes">
          {size.map((v, i) => (
            <NumberBox key={i} tag={sides[i]} label={sideNames[i]} value={v} unit={unit === 'in' ? 'in' : undefined} length min={0.001} max={1000000} onChange={(next) => v > 0 && to((own * next) / v)} />
          ))}
        </div>
      )}
      <p className="field-note">{tr('Scales the export, not the saved project.')}</p>
    </section>
  );
}

export function ObjectSheet({ open, onOpen }: { open: boolean; onOpen: (open: boolean) => void }) {
  const scene = useEditor((s) => s.doc.scene);
  const selection = useEditor((s) => s.selection);
  const scaling = useEditor((s) => s.scaling);
  const assets = useEditor((s) => s.doc.assets);
  const unit = useEditor((s) => s.prefs.units);
  useSyncExternalStore(geometry.subscribe, geometry.getRevision);
  const nodes = scene.filter((n) => selection.includes(n.id));
  const node = nodes.length === 1 ? nodes[0] : null;
  // A piece pointed out belongs to the object it was found in.
  useEffect(() => () => setHighlight(null), [node?.id, open]);
  if (nodes.length === 0) return null;
  const scaled = node !== null && factorOf(scaling, node.id) !== 1;
  // The settings read as the object was designed: scaled, a gear of module 2 is a gear of module 2 made larger.
  const designed = (scaled && scaling?.base.find((n) => n.id === node.id)) || node;
  const hasSettings = designed?.type === 'group' || (designed !== null && factsOf(designed, assets, unit).length > 0);
  const size = node ? node.size : boundsSize(unionBounds(nodes.map((n) => geometry.bounds(n))));
  return (
    <section className={open && node ? 'phone-sheet open' : 'phone-sheet'} aria-label={tr('Selection')}>
      <header className="phone-sheet-head">
        <button type="button" className="phone-sheet-name" aria-expanded={node ? open : undefined} disabled={!node} onClick={() => onOpen(!open)}>
          {node && <span className={node.hole ? 'dot hole' : 'dot'} style={{ background: node.hole ? undefined : node.color }} />}
          <span className="grow">
            <strong className="clip">{node ? node.name : plural(nodes.length, '{n} object', '{n} objects')}</strong>
            {node && <small className="clip">{kindOf(node)}</small>}
            <small className="clip">{sizeText(size, unit)}</small>
          </span>
          {node && <ChevronIcon />}
        </button>
        <button type="button" className="icon-button" title={trx('verb', 'Ghost')} aria-label={trx('verb', 'Ghost')} onClick={ghostSelected}>
          <GhostIcon />
        </button>
        <button type="button" className="icon-button" title={tr('Hide')} aria-label={tr('Hide')} onClick={hideSelected}>
          <EyeOffIcon />
        </button>
        <button type="button" className="icon-button" title={tr('Close')} aria-label={tr('Close')} onClick={() => select([])}>
          <CloseIcon />
        </button>
      </header>
      {open && node && designed && (
        <div className="phone-sheet-body">
          {/* Alone in the design, an object has one scale: the design's, the same as the Scale panel shows. */}
          <ScaleFields node={scene.length === 1 ? null : node} />
          {scaled && hasSettings && <p className="phone-note">{tr('The settings below are from before scaling.')}</p>}
          <Facts node={designed} path={[designed.id]} />
        </div>
      )}
    </section>
  );
}
