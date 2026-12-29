// A finger held on a row of a list, which picks the row beside what is picked: a finger has no Shift or Ctrl.
import { useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { LONG_PRESS_MS } from '../viewer/gesture';

export interface Hold {
  /** For the row's own events: a hold begins with the press and ends with whatever comes of it. */
  on: (id: string) => { onPointerDown: (e: ReactPointerEvent) => void; onPointerUp: () => void; onPointerCancel: () => void; onPointerLeave: () => void };
  /** Whether the click that has come is only the finger leaving the row it held: asked once, at the click. */
  spent: (id: string) => boolean;
}

/** Calls `held` with a row's id once a finger has rested on it. */
export function useHold(held: (id: string) => void): Hold {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const last = useRef<string | null>(null);
  const end = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    on: (id) => ({
      onPointerDown: (e) => {
        if (e.pointerType !== 'touch') return;
        end();
        last.current = null;
        timer.current = setTimeout(() => {
          timer.current = null;
          last.current = id;
          held(id);
        }, LONG_PRESS_MS);
      },
      onPointerUp: end,
      onPointerCancel: end,
      onPointerLeave: end,
    }),
    spent: (id) => {
      const spent = last.current === id;
      last.current = null;
      return spent;
    },
  };
}
