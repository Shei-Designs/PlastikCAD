// Two pads on the plate to steer a rover in the test drive where there is no
// keyboard: the left one drives ahead and back (and, for a mecanum drive,
// slides sideways), the right one turns. A pad gives as much as the thumb is
// pushed from its middle and lets go when the thumb is lifted. Each pad keeps
// its own finger, so both can be held at once.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { tr } from '../i18n';
import { sim } from '../state/sim';
import { useKeyboardAttached } from './inputMode';

/** How far the knob goes from the middle, as a share of the pad's half width or half height along that way. */
const TRAVEL = 0.62;
/** A push smaller than this share of the full one counts as none, so that a resting thumb does not creep. */
const DEAD = 0.08;

type Axes = 'both' | 'vertical' | 'horizontal';

/** Where the knob stands, each part -1..1 (x to the right, y downwards), and the finger holding it. */
interface Hold {
  x: number;
  y: number;
  finger: number | null;
}

const LET_GO: Hold = { x: 0, y: 0, finger: null };

function Pad({ label, axes, onMove }: { label: string; axes: Axes; onMove: (x: number, y: number) => void }) {
  const [hold, setHold] = useState<Hold>(LET_GO);
  const pad = useRef<HTMLDivElement>(null);
  // The finger, kept apart from what is drawn: a move can come before the press has been drawn.
  const finger = useRef<number | null>(null);

  const follow = (e: ReactPointerEvent) => {
    const box = pad.current!.getBoundingClientRect();
    let x = axes === 'vertical' ? 0 : (e.clientX - (box.left + box.width / 2)) / ((box.width / 2) * TRAVEL);
    let y = axes === 'horizontal' ? 0 : (e.clientY - (box.top + box.height / 2)) / ((box.height / 2) * TRAVEL);
    const far = Math.hypot(x, y);
    if (far > 1) {
      x /= far;
      y /= far;
    }
    const live = Math.hypot(x, y) < DEAD ? [0, 0] : [x, y];
    setHold({ x, y, finger: finger.current });
    onMove(live[0], live[1]);
  };
  const letGo = () => {
    finger.current = null;
    setHold(LET_GO);
    onMove(0, 0);
  };

  return (
    <div
      ref={pad}
      className={`drive-pad ${axes}${hold.finger !== null ? ' held' : ''}`}
      role="group"
      aria-label={label}
      onPointerDown={(e) => {
        if (finger.current !== null) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        finger.current = e.pointerId;
        follow(e);
      }}
      onPointerMove={(e) => {
        if (e.pointerId === finger.current) follow(e);
      }}
      onPointerUp={(e) => {
        if (e.pointerId === finger.current) letGo();
      }}
      onPointerCancel={(e) => {
        if (e.pointerId === finger.current) letGo();
      }}
      onLostPointerCapture={(e) => {
        if (e.pointerId === finger.current) letGo();
      }}
    >
      <svg className="drive-pad-marks" viewBox="-50 -50 100 100" aria-hidden="true">
        {axes !== 'horizontal' && <path d="M-7 -33 L0 -40 L7 -33 M-7 33 L0 40 L7 33" />}
        {axes !== 'vertical' && <path d="M-33 -7 L-40 0 L-33 7 M33 -7 L40 0 L33 7" />}
      </svg>
      <div className="drive-pad-knob" style={{ left: `${50 + hold.x * TRAVEL * 50}%`, top: `${50 + hold.y * TRAVEL * 50}%` }} />
    </div>
  );
}

/** The pads, while a rover is in the test drive and no keyboard is attached. */
export function DrivePads() {
  useSyncExternalStore(sim.subscribe, sim.getRevision);
  const keyboard = useKeyboardAttached();
  const s = sim.get();
  const shown = !keyboard && s.status === 'ready' && Boolean(s.drive);
  // Pads taken away while held (a keyboard docked) let go of what they asked for.
  useEffect(() => {
    if (shown) return () => sim.pad({ forward: 0, turn: 0, side: 0 });
  }, [shown]);
  if (!shown || !s.drive) return null;
  const mecanum = s.drive.kind === 'mecanum';
  return (
    <>
      <div className="drive-pads left">
        <Pad label={mecanum ? tr('Drive and slide') : tr('Drive')} axes={mecanum ? 'both' : 'vertical'} onMove={(x, y) => sim.pad(mecanum ? { forward: -y, side: -x } : { forward: -y })} />
      </div>
      <div className="drive-pads right">
        <Pad label={tr('Turn')} axes="horizontal" onMove={(x) => sim.pad({ turn: -x })} />
      </div>
    </>
  );
}
