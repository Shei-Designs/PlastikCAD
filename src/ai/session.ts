// One request to a model, from the words to a changed design: the model gives commands, they are run and answered,
// what came out is measured and shown to it, and it puts right what it finds wrong. The app and the trial in tools/ai
// both go through here; what differs is where the commands run and who answers a question.
import type { Scene } from '../model/types';
import type { Chat, Model, Turn, Usage } from './providers';
import type { AiDone, AiJob, Outcome } from './types';

/** Requests to the service before a model that goes round in circles is stopped. */
export const MOST_TURNS = 24;
const MOST_REVIEWS = 2;

const VIEWS = 'The picture shows it, first row: from the front right above, from the front, from the right. Second row: from above, and cut open through its middle, seen from the front and from the right; what the cut goes through is red.';

export interface Question {
  text: string;
  /** Likely answers, to pick from. */
  options: string[];
}

export type Step = 'thinking' | 'working' | 'checking';

interface Asking {
  model: Model;
  chat: Chat;
  /** Runs a job on the design, in the worker as a rule. */
  work: (job: AiJob) => Promise<AiDone>;
  scene: Scene;
  selection: string[];
  prompt: string;
  /** The language the model writes to the user in, in English; the user's own when left out. */
  language?: string;
  /** Off, the model's first answer stands. */
  reviews?: boolean;
  /** Puts a question to the user; null when there is nobody to answer, which ends the request. */
  ask: (question: Question) => Promise<string | null>;
  onStep?: (step: Step) => void;
}

export interface Review {
  facts: string[];
  /** Whether the model went on to change the design. */
  changed: boolean;
}

export interface Answered {
  scene: Scene;
  /** What the model says at the end. */
  reply: string;
  asked: string[];
  /** The controls it points at, in order. */
  shown: string[];
  commands: { name: string; args: unknown; ok: boolean; error?: unknown }[];
  turns: number;
  usage: Usage;
  reviews: Review[];
  /** The design as it was before the first review. */
  first?: Scene;
  /** Why it stopped short: what the service said, or `turns` at the limit of them. */
  fault?: string;
}

const base64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

const same = (a: Scene, b: Scene): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The question an `ask_user` command puts. */
function questionOf(args: Record<string, unknown>): Question {
  const options = Array.isArray(args.options) ? args.options.filter((o): o is string => typeof o === 'string' && o.trim() !== '') : [];
  return { text: String(args.question), options: options.slice(0, 4) };
}

export async function converse(a: Asking): Promise<Answered> {
  const out: Answered = { scene: a.scene, reply: '', asked: [], shown: [], commands: [], turns: 0, usage: { input: 0, cached: 0, written: 0, output: 0 }, reviews: [] };
  const step = (s: Step): void => a.onStep?.(s);
  const wanted = a.reviews !== false;
  step('thinking');
  const { words } = await a.work({ do: 'describe', scene: a.scene, selection: a.selection });
  // What was so before the request is not for the model to put right.
  const old = new Set(wanted ? (await a.work({ do: 'review', scene: a.scene, draw: false })).facts : []);
  let reviewed = a.scene;
  let answer = '';
  let turn: Turn = await a.chat.ask(`The design: ${words}\n\nThe request: ${a.prompt}${a.language ? `\n\nWrite to the user in ${a.language}, questions and their options too.` : ''}`);
  for (;;) {
    out.turns++;
    for (const k of Object.keys(out.usage) as (keyof Usage)[]) out.usage[k] += turn.usage[k];
    out.reply = turn.text;
    if (turn.fault) {
      out.fault = turn.fault;
      break;
    }
    if (!turn.calls.length) {
      // A question in words is as good as one by command.
      if (!out.asked.length && !out.commands.length && turn.text.includes('?')) {
        const said = await a.ask({ text: turn.text, options: [] });
        if (said === null) break;
        out.asked.push(turn.text);
        answer = said;
        step('thinking');
        turn = await a.chat.ask(said);
        continue;
      }
      if (!wanted || same(out.scene, reviewed) || out.reviews.length >= MOST_REVIEWS || out.turns >= MOST_TURNS) break;
      step('checking');
      if (out.reviews.length) out.reviews[out.reviews.length - 1].changed = true;
      reviewed = out.scene;
      out.first ??= out.scene;
      const { facts, picture } = await a.work({ do: 'review', scene: out.scene, draw: !a.model.blind });
      out.reviews.push({ facts, changed: false });
      turn = await a.chat.ask(
        `Review by the app, before the user sees it.\n${facts.map((f) => `- ${f}${old.has(f) ? ' (It was so before the request: leave it.)' : ''}`).join('\n')}\n${picture ? `${VIEWS}\n` : ''}Compare this with the request: "${a.prompt}"${answer ? ` and the answer: "${answer}"` : ''}. Assume there is a fault and look for it: does every part do its job, is anything missing, does it stand, is it the right way round? If something real has to fit, measure its slot, bore or gap with probe and compare. Correct what is wrong now. Only when you have looked and found nothing, change nothing and give your closing words to the user, about the object and not about this review.`,
        picture ? base64(picture) : undefined,
      );
      continue;
    }
    if (out.turns >= MOST_TURNS) {
      out.fault = 'turns';
      break;
    }
    step('working');
    const done = await a.work({ do: 'run', scene: out.scene, selection: a.selection, calls: turn.calls });
    out.scene = done.scene;
    const results: ({ call: (typeof turn.calls)[number] } & Outcome)[] = [];
    let silent = false;
    for (const [i, call] of turn.calls.entries()) {
      let { ok, result } = done.outcomes[i];
      out.commands.push({ name: call.name, args: call.args, ok, ...(ok ? {} : { error: result }) });
      if (ok && call.name === 'show_control') out.shown.push(String(call.args.control));
      if (ok && call.name === 'ask_user') {
        const question = questionOf(call.args);
        const said = await a.ask(question);
        out.asked.push(question.text);
        if (said === null) silent = true;
        else {
          answer = said;
          result = { answer: said };
        }
      }
      results.push({ call, ok, result });
    }
    if (silent) break;
    step('thinking');
    turn = await a.chat.answer(results);
  }
  if (out.reviews.length) out.reviews[out.reviews.length - 1].changed = !same(out.scene, reviewed);
  return out;
}
