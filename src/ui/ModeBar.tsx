import { useSyncExternalStore } from 'react';
import type { JSX, ReactNode } from 'react';
import { tr, trx } from '../i18n';
import { rich } from '../i18n/rich';
import {
  alignOrigins,
  allPicked,
  cancelEditing,
  cancelPlacing,
  fillHole,
  finishEditing,
  leaveHole,
  pickAllEdges,
  stopAligning,
  stopEdging,
  stopMeasuring,
  useEditor,
} from '../state/store';
import { sim } from '../state/sim';
import { AlignIcon, EdgeIcon, GroupIcon, PinIcon, RepairIcon, RobotIcon, RulerIcon } from './icons';
import { groupKeys } from './keymap';

interface Mode {
  /** Which mode it is: another one pulses the frame anew. */
  id: string;
  Icon: () => JSX.Element;
  title: string;
  /** What a click does now. */
  text: ReactNode;
  buttons: ReactNode;
}

const Done = ({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) => (
  <button type="button" className="chip on" disabled={disabled} onClick={onClick}>
    {tr('Done')}
  </button>
);

const Cancel = ({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) => (
  <button type="button" className="chip" disabled={disabled} onClick={onClick}>
    {tr('Cancel')}
  </button>
);

/**
 * While a click on the plate does something other than select, or the plate shows the test drive in place of the design:
 * a bar that names the mode and the way out of it, and a line round the plate. A tool used inside an opened group is shown in place of the group, which comes back after it.
 */
export function ModeBar() {
  const mode = useMode();
  if (!mode) return null;
  const { id, Icon, title, text, buttons } = mode;
  return (
    <>
      <div key={id} className="mode-frame" aria-hidden="true" />
      <div className="mode-bar" role="status">
        <span className="mode-title">
          <Icon />
          {title}
        </span>
        <span className="mode-text">{text}</span>
        <span className="mode-buttons">{buttons}</span>
      </div>
    </>
  );
}

/** What the bar says of the test drive; one that failed shows the design, and the panel says why. Not its time or its frames, which change sixty times a second. */
const driveState = (): 'loading' | 'running' | 'paused' | null => {
  const { status, running } = sim.get();
  return status === 'loading' ? 'loading' : status !== 'ready' ? null : running ? 'running' : 'paused';
};

function useMode(): Mode | null {
  const busy = useEditor((s) => Boolean(s.busy));
  const placing = useEditor((s) => s.placing);
  const measuring = useEditor((s) => s.measuring);
  const repairing = useEditor((s) => s.repairing);
  const edging = useEditor((s) => s.edging);
  const edged = useEditor((s) => (s.edging ? s.doc.scene.find((n) => n.id === s.edging!.node) : undefined));
  const aligning = useEditor((s) => s.aligning);
  const editing = useEditor((s) => s.editing);
  const driving = useSyncExternalStore(sim.subscribe, driveState);

  if (placing) {
    return { id: 'place', Icon: PinIcon, title: tr('Place'), text: tr('Click on the plate to place the {name}', { name: placing.name.toLowerCase() }), buttons: <Cancel onClick={cancelPlacing} /> };
  }
  if (measuring?.origin) {
    return { id: 'origin', Icon: PinIcon, title: tr('Origin'), text: tr('Click a point, circle or center to put the origin there'), buttons: <Cancel onClick={stopMeasuring} /> };
  }
  if (measuring) {
    return { id: 'measure', Icon: RulerIcon, title: tr('Measure'), text: measuring.picks.length === 1 ? tr('Click another feature to measure to it') : tr('Click a point, edge, face or circle, then another'), buttons: <Done onClick={stopMeasuring} /> };
  }
  if (repairing?.holes) {
    const { holes, at } = repairing;
    const many = holes.length > 1;
    return {
      id: 'repair',
      Icon: RepairIcon,
      title: tr('Repair mesh'),
      text: many ? tr('Hole {i} of {n} is wide and not flat, so its fill is a guess. Fill it as shown?', { i: at + 1, n: holes.length }) : tr('This hole is wide and not flat, so its fill is a guess. Fill it as shown?'),
      buttons: (
        <>
          {many && (
            <>
              <button type="button" className="chip" disabled={busy} onClick={() => leaveHole(true)}>
                {tr('Leave all')}
              </button>
              <button type="button" className="chip" disabled={busy} onClick={() => void fillHole(true)}>
                {tr('Fill all')}
              </button>
            </>
          )}
          <button type="button" className="chip" disabled={busy} onClick={() => leaveHole()}>
            {tr('Leave open')}
          </button>
          <button type="button" className="chip on" disabled={busy} onClick={() => void fillHole()}>
            {tr('Fill hole')}
          </button>
        </>
      ),
    };
  }
  if (edging) {
    const all = Boolean(edging.lines && edged && allPicked(edged, edging.lines, edging.step));
    return {
      id: 'edges',
      Icon: EdgeIcon,
      title: tr('Fillet / Chamfer'),
      text: edging.lines ? tr('Click the edges to fillet or chamfer') : tr('Finding the edges…'),
      buttons: (
        <>
          {edging.lines && edged && (
            <button type="button" className="chip" title={all ? tr('Lets go of every edge of this set ({keys})', { keys: groupKeys('Select all') }) : tr('Picks every edge that is in no other set ({keys})', { keys: groupKeys('Select all') })} disabled={edging.set === null && all} onClick={pickAllEdges}>
              {edging.set !== null && all ? tr('Select none') : tr('Select all')}
            </button>
          )}
          <Done onClick={stopEdging} />
        </>
      ),
    };
  }
  if (aligning) {
    return {
      id: 'align',
      Icon: AlignIcon,
      title: tr('Align'),
      text: aligning.marker ? tr('Click an object to set the anchor') : aligning.anchor ? tr('Click a dot to align to the anchor, a bar to set side by side') : tr('Click a dot to align, a bar to set side by side, or an object to set the anchor'),
      buttons: (
        <>
          {!aligning.marker && (
            <span className="align-origins" role="group" aria-label={tr('Line up origins')}>
              {tr('Origins')}
              {([[0], [1], [2], [0, 1, 2]] as (0 | 1 | 2)[][]).map((axes) => (
                <button key={axes.length === 1 ? axes[0] : 'all'} type="button" className="chip" disabled={!aligning.anchor} title={aligning.anchor ? (axes.length === 1 ? tr("Moves the others so their origins match the anchor's on {axis}", { axis: 'XYZ'[axes[0]] }) : tr("Moves the others so their origins meet the anchor's")) : tr('Set an anchor first')} onClick={() => alignOrigins(axes)}>
                  {axes.length === 1 ? 'XYZ'[axes[0]] : tr('All')}
                </button>
              ))}
            </span>
          )}
          <Done onClick={stopAligning} />
        </>
      ),
    };
  }
  if (editing) {
    return {
      id: 'group',
      Icon: GroupIcon,
      title: tr('Edit group'),
      text: rich('Editing inside {name}', { name: <strong>{editing.layers[0]?.name}</strong> }),
      buttons: (
        <>
          <Cancel disabled={busy} onClick={cancelEditing} />
          <Done disabled={busy} onClick={() => void finishEditing()} />
        </>
      ),
    };
  }
  if (driving) {
    return {
      id: 'drive',
      Icon: RobotIcon,
      title: trx('mode', 'Test drive'),
      text: driving === 'loading' ? tr('Building the model…') : driving === 'running' ? tr('The robot is simulated; the design stays as it was') : trx('test drive', 'Paused'),
      buttons: (
        <>
          {driving !== 'loading' && (
            <>
              <button type="button" className="chip" title={driving === 'running' ? tr('Holds time still') : tr('Lets time run')} onClick={() => sim.setRunning(driving !== 'running')}>
                {driving === 'running' ? tr('Pause') : tr('Run')}
              </button>
              <button type="button" className="chip" title={tr('Puts the robot back at its start, standing still')} onClick={() => sim.reset()}>
                {tr('Reset')}
              </button>
            </>
          )}
          <button type="button" className="chip on" title={tr('Ends the test drive; the plate shows the design again')} onClick={() => sim.stop()}>
            {tr('Stop')}
          </button>
        </>
      ),
    };
  }
  return null;
}
