// Lights up controls of the app, for an answer that says how something is done: each carries the ids it goes by in
// `data-control` (the list of them is ai/controls.ts). One that is not on show, such as what the inspector has for a
// selected object, is stood for by the place it will be in (`data-control-near`).
import { getState, setPrefs } from '../state/store';
import { narrowWindow } from '../state/persist';

const LIT = 'data-lit';
/** The controls of the left panel, and those of the right one. */
const LEFT = new Set(['library', 'objects', 'import', 'export', 'units', 'language', 'projects', 'robot-mode', 'links', 'robot-markers', 'collision-shapes', 'checks', 'robot-export']);
const RIGHT = new Set(['hole', 'edges', 'repair', 'texture', 'mate', 'test-drive']);

/** `settings` lights only what the right panel has for a selected object. */
export function lightUp(all: string[], settings = false): void {
  clearLights();
  const ids = settings ? all.filter((id) => RIGHT.has(id)) : all;
  if (!ids.length) return;
  const { leftPanel, rightPanel } = getState().prefs;
  const left = ids.some((id) => LEFT.has(id)) && !leftPanel;
  const right = ids.some((id) => RIGHT.has(id)) && !rightPanel;
  // On a narrow window the panels lie over the plate, one at a time.
  if (left) setPrefs({ leftPanel: true, ...(narrowWindow() ? { rightPanel: false } : {}) });
  else if (right) setPrefs({ rightPanel: true, ...(narrowWindow() ? { leftPanel: false } : {}) });
  for (const id of ids) {
    const el = document.querySelector(`[data-control~="${id}"]`) ?? document.querySelector(`[data-control-near~="${id}"]`);
    el?.setAttribute(LIT, '');
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

export function clearLights(): void {
  for (const el of document.querySelectorAll(`[${LIT}]`)) el.removeAttribute(LIT);
}

/** A control has done its pointing once it is pressed. */
export function dimWhenPressed(): () => void {
  const onDown = (e: PointerEvent): void => {
    if (e.target instanceof Element) e.target.closest(`[${LIT}]`)?.removeAttribute(LIT);
  };
  window.addEventListener('pointerdown', onDown, true);
  return () => window.removeEventListener('pointerdown', onDown, true);
}
