import { useState, useSyncExternalStore } from 'react';
import { tr } from '../i18n';
import { geomKey } from '../model/geomKey';
import type { SceneNode } from '../model/types';
import { geometry } from '../state/geometry';
import { select, sharpen, useEditor } from '../state/store';
import { viewing } from '../viewing';
import { CloseIcon, WarningIcon } from './icons';

/** The objects that could not be built: what is wrong, a way to the object, and for its edges a way out. */
export function Failures() {
  useSyncExternalStore(geometry.subscribe, geometry.getRevision);
  const scene = useEditor((s) => s.doc.scene);
  // One that was closed comes back only when the object has changed and still fails.
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const keyOf = (node: SceneNode) => `${node.id}|${geomKey(node)}`;
  const failed = scene.flatMap((node) => {
    const entry = geometry.get(node);
    if (entry?.state !== 'error') return [];
    const key = keyOf(node);
    return closed.has(key) ? [] : [{ node, key, text: entry.message.includes(node.name) ? entry.message : tr('{name}: {message}', { name: node.name, message: entry.message }) }];
  });
  return (
    <div className="overlay">
      {failed.map(({ node, key, text }) => (
        <div className="notice error" role="alert" key={key}>
          <WarningIcon />
          <div className="notice-body">
            {viewing() ? (
              text
            ) : (
              <button type="button" className="notice-text" title={tr('Selects the object')} onClick={() => select([node.id])}>
                {text}
              </button>
            )}
            {!viewing() && node.edges && !node.locked && (
              <button type="button" className="chip" title={tr('Takes the fillets and chamfers off the object')} onClick={() => sharpen(node.id)}>
                {tr('Make its edges sharp')}
              </button>
            )}
          </div>
          <button type="button" className="notice-close" title={tr('Close')} aria-label={tr('Close')} onClick={() => setClosed(new Set([...closed, key]))}>
            <CloseIcon />
          </button>
        </div>
      ))}
    </div>
  );
}
