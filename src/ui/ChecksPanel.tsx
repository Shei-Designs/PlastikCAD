// What the checks found, over the plate, on top of the box of the selection's size: opened from the line over the export button. The
// problems that stop an export come first, each on its own; warnings of one kind share a line that opens to its links.
import { useState } from 'react';
import { plural, tr } from '../i18n';
import { gathered } from '../robot/check';
import type { Problem } from '../robot/check';
import { assistantHolds, repairObjects, replaceWithMecanum, select, selectJoint, selectSensor, showChecks, useEditor } from '../state/store';
import { inUnit } from '../units';
import { ChevronIcon, CloseIcon, WarningIcon } from './icons';
import { useRobot } from './RobotPanel';

const goTo = (p: Problem): void => (p.joint ? selectJoint(p.joint) : p.sensor ? selectSensor(p.sensor) : select(p.link ? [p.link] : []));

/** The way out of a problem that the app has one for: a Mecanum wheel part for a wheel that is none, a closed mesh for an open one. */
function Fix({ problem }: { problem: Problem }) {
  // One question at a time: while a hole is asked about, no other repair is begun.
  const busy = useEditor((s) => Boolean(s.busy || s.repairing));
  const { fix, link } = problem;
  if (!fix || !link) return null;
  if (fix === 'repair') {
    return (
      <button type="button" className="chip" disabled={busy} title={tr('Closes the gaps and holes in the mesh, in every copy of it')} onClick={() => void repairObjects([link])}>
        {tr('Repair')}
      </button>
    );
  }
  return (
    <button type="button" className="chip" title={tr('Replaces the object with a Mecanum wheel part of its size')} onClick={() => replaceWithMecanum(link)}>
      {tr('Replace')}
    </button>
  );
}

/** What the checks say of the link, joint or sensor whose panel this heads; nothing where they say nothing. */
export function OwnProblems({ problems }: { problems: Problem[] }) {
  const unit = useEditor((s) => s.prefs.units);
  if (problems.length === 0) return null;
  return (
    <ul className="problems own">
      {problems.map((p) => (
        <li key={p.text} className={p.level === 'error' ? 'problem error' : 'problem warn'}>
          <WarningIcon />
          <span>{inUnit(p.text, unit)}</span>
          <Fix problem={p} />
        </li>
      ))}
    </ul>
  );
}

export function ChecksPanel() {
  const { problems } = useRobot();
  const unit = useEditor((s) => s.prefs.units);
  const picked = useEditor((s) => s.joint ?? s.sensor ?? (s.selection.length === 1 ? s.selection[0] : null));
  const busy = useEditor((s) => Boolean(s.busy || s.repairing));
  // It tells of the assistant's preview too, whose robot is not the design's yet: to read, and not to act on.
  const held = useEditor(assistantHolds);
  const [open, setOpen] = useState<string[]>([]);
  const toggle = (kind: string) => setOpen((o) => (o.includes(kind) ? o.filter((k) => k !== kind) : [...o, kind]));
  return (
    <section className={unit === 'in' ? 'checks-panel transform-box inches' : 'checks-panel transform-box'} inert={held} aria-label={tr('Checks')}>
      {/* An empty row of the box below, which makes this one exactly as wide in every unit and to a finger. */}
      <div className="transform-row" aria-hidden="true" />
      <header>
        <span className="array-title">{tr('Checks')}</span>
        <button type="button" className="icon-button" title={tr('Close')} aria-label={tr('Close')} onClick={() => showChecks(false)}>
          <CloseIcon />
        </button>
      </header>
      {problems.length === 0 ? (
        <p className="empty">{tr('Nothing stands in the way of an export.')}</p>
      ) : (
        <ul className="problems">
          {gathered(problems).map((g, i) => {
            const [p] = g.problems;
            const kind = p.alike?.kind;
            const className = p.level === 'error' ? 'problem error' : 'problem warn';
            if (g.problems.length === 1 || !kind) {
              return (
                <li key={`${i}:${p.text}`} className={className}>
                  <WarningIcon />
                  <span>{inUnit(p.text, unit)}</span>
                  {(p.link || p.joint || p.sensor) && (
                    <button type="button" className="chip" onClick={() => goTo(p)}>
                      {tr('Show')}
                    </button>
                  )}
                  <Fix problem={p} />
                </li>
              );
            }
            const shown = open.includes(kind);
            return (
              <li key={kind} className={`${className} several`}>
                <button type="button" className="problem-group" aria-expanded={shown} onClick={() => toggle(kind)}>
                  <WarningIcon />
                  <span>{g.text}</span>
                  <ChevronIcon />
                </button>
                {p.fix === 'repair' && (
                  <button type="button" className="chip" disabled={busy} title={tr('Closes the gaps and holes in the mesh, in every copy of it')} onClick={() => void repairObjects(g.problems.map((q) => q.link!))}>
                    {tr('Repair all')}
                  </button>
                )}
                {shown && (
                  <ul className="problem-names" aria-label={plural(g.problems.length, '{n} warning', '{n} warnings')}>
                    {g.problems.map((q) => {
                      const id = (q.joint ?? q.sensor ?? q.link)!;
                      return (
                        <li key={id}>
                          <button type="button" className={id === picked ? 'on' : ''} aria-current={id === picked} title={inUnit(q.text, unit)} onClick={() => goTo(q)}>
                            {q.alike!.name}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
