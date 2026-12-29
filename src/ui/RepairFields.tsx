import { useSyncExternalStore } from 'react';
import { tr } from '../i18n';
import type { SceneNode } from '../model/types';
import { geometry } from '../state/geometry';
import { repairObjects, useEditor } from '../state/store';
import { RepairIcon } from './icons';

/** For an object of an open mesh: what that keeps it from, and the way out of it. */
export function RepairFields({ node }: { node: SceneNode }) {
  useSyncExternalStore(geometry.subscribe, geometry.getRevision);
  const busy = useEditor((s) => s.busy);
  const filling = useEditor((s) => s.repairing?.node === node.id);
  const entry = geometry.get(node);
  if (entry?.state !== 'ready' || entry.result.watertight) return null;
  return (
    <fieldset className="group">
      <legend>{tr('Mesh')}</legend>
      <p className="field-note">{tr('Not a closed mesh, so it cannot be cut, filleted or weighed as a solid.')}</p>
      <button type="button" className="import-button" disabled={Boolean(busy) || filling} title={tr('Closes the gaps and holes in the mesh, in every copy of it')} onClick={() => void repairObjects([node.id])}>
        <RepairIcon />
        {tr('Repair mesh')}
      </button>
    </fieldset>
  );
}
