// Whether this copy of the app is the viewer: on a phone it opens designs, measures, scales and exports
// them, and never changes a project, here or on the Drive. Settled once, before anything is drawn (see
// main.tsx), and the same until the app is started again.
let on = false;

export const viewing = (): boolean => on;

export const setViewing = (value: boolean): void => {
  on = value;
};

/** Below this on its shorter side (in dp, which are CSS pixels) a screen is a phone's: where Android itself draws the line. */
export const TABLET_WIDTH = 600;
