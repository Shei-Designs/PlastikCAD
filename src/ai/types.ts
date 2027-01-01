// What passes between the page, which holds the conversation with a model, and the geometry worker, which runs the
// commands. The worker keeps nothing between two jobs: each brings the design along, so one that had to be started
// again carries on where the last one stopped.
import type { Scene } from '../model/types';

/** A command as a model gave it. */
export interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** What came of a command: what it answers with, or what was wrong with it. */
export interface Outcome {
  ok: boolean;
  result: unknown;
  /** What a command shows, as a PNG. */
  picture?: Uint8Array;
}

/**
 * `scene` is what the request is about: the objects selected, or the whole design. The commands are given nothing else,
 * so what was not selected can be neither sent nor changed.
 */
export type AiJob =
  /** The design in words, as a request is sent with it. */
  | { do: 'describe'; scene: Scene }
  /** Commands, run in order on the design. */
  | { do: 'run'; scene: Scene; calls: Call[] }
  /** The design measured and drawn, for a model to look over what it changed since `before`; no picture for a model that takes none. */
  /** `around` is the rest of the design: measured against, and never named or drawn. */
  | { do: 'review'; scene: Scene; before: Scene; around: Scene; draw: boolean };

export interface AiDone {
  scene: Scene;
  outcomes: Outcome[];
  /** The design in words (`describe`). */
  words: string;
  /** What was measured (`review`), a sentence each, and the views as a PNG. */
  facts: string[];
  picture: Uint8Array | null;
  /** Whether the picture has a close-up of what changed. */
  close: boolean;
}
