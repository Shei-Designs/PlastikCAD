// One request to a model, from the words to a changed design: the model gives commands, they are run and answered,
// what came out is measured and shown to it, and it puts right what it finds wrong. The app and the trial in tools/ai
// both go through here; what differs is where the commands run and who answers a question.
import { uniqueName } from '../model/ops';
import type { Scene } from '../model/types';
import type { Chat, Model, Result, Turn, Usage } from './providers';
import type { AiDone, AiJob } from './types';
import { CLOSE, VIEWS } from './views';

/** Requests to the service before a model that goes round in circles is stopped. */
export const MOST_TURNS = 24;
const MOST_REVIEWS = 2;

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
  /** The objects it is about: nothing else is sent or changed. None for the whole design. */
  selection: string[];
  /** The language the model writes to the user in, in English; the user's own when left out. */
  language?: string;
  /** Off, the model's first answer stands. */
  reviews?: boolean;
  /** Puts a question to the user; null when there is nobody to answer, which ends the request. */
  ask: (question: Question) => Promise<string | null>;
  onStep?: (step: Step) => void;
  /** Told of the tokens of each answer as it comes, so that one called off later is counted too. */
  onUsage?: (usage: Usage) => void;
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

/** The design with what became of the objects a request was about put back among the others. */
export function joined(whole: Scene, about: Set<string>, made: Scene): Scene {
  const left = new Map(made.map((n) => [n.id, n]));
  const out: Scene = [];
  let at = -1;
  for (const n of whole) {
    if (!about.has(n.id)) out.push(n);
    else {
      const now = left.get(n.id);
      if (now) out.push(now);
      else if (at < 0) at = out.length;
      left.delete(n.id);
    }
  }
  // What is new takes the place of the first that is gone, as a group does of its members, or comes last; its name is one
  // no other object has.
  const fresh: Scene = [];
  for (const n of left.values()) fresh.push({ ...n, name: uniqueName([...out, ...fresh], n.name) });
  return at < 0 ? [...out, ...fresh] : [...out.slice(0, at), ...fresh, ...out.slice(at)];
}

/**
 * A request and the replies to what came of it. A model works on the objects selected, and on those alone, or on the
 * whole design when there are none; a reply carries on from the design it made.
 *
 * What `say` gives counts only once it is kept (`keep`): one that failed or was called off leaves no trace, and the next
 * carries on from before it.
 */
export class Conversation {
  private readonly about: Set<string>;
  private readonly around: Scene;
  /** What the request is about as it stands, and how much of the conversation led there. */
  private scene: Scene;
  private mark: number;
  private said: string[] = [];
  /** The last one was stopped halfway: the model has to be told how the design stands. */
  private adrift = false;
  private last: { prompt: string; scene: Scene; fault?: string } | null = null;

  constructor(private readonly a: Asking) {
    this.about = new Set(a.scene.filter((n) => a.selection.includes(n.id)).map((n) => n.id));
    this.around = this.about.size ? a.scene.filter((n) => !this.about.has(n.id)) : [];
    this.scene = this.about.size ? a.scene.filter((n) => this.about.has(n.id)) : a.scene;
    this.mark = a.chat.mark();
  }

  async say(prompt: string): Promise<Answered> {
    const { a, scene, around } = this;
    a.chat.cut(this.mark);
    this.last = null;
    const language = a.language ? `\n\nWrite to the user in ${a.language}, questions and their options too.` : '';
    a.onStep?.('thinking');
    let words = '';
    if (!this.said.length || this.adrift) {
      const rest = around.length ? ` (${around.length} more in the design ${around.length === 1 ? 'is' : 'are'} not shown, and no command finds ${around.length === 1 ? 'it' : 'them'})` : '';
      const said = this.said.length ? `The user asked: ${this.said.join('\nThen: ')}\n\nYou worked on that and were stopped before you were done. ` : '';
      words = `${said}${this.about.size ? `The objects selected${rest}${this.said.length ? ' as they stand now' : ''}` : `The design${this.said.length ? ' as it stands now' : ''}`}: ${(await a.work({ do: 'describe', scene })).words}\n\n`;
    }
    const opening = this.said.length ? `${words}The user has seen a preview of what you made and replies: ${prompt}\n\nCarry on from the design as you left it: change what the reply asks for and keep the rest.${language}` : `${words}The request: ${prompt}${language}`;
    const done = await talk({ ...a, scene, prompt: [...this.said, prompt].join('", then "') }, around, opening);
    this.last = { prompt, scene: done.scene, ...(done.fault ? { fault: done.fault } : {}) };
    const whole = (made: Scene): Scene => (!this.about.size ? made : made === scene && !this.said.length ? a.scene : joined(a.scene, this.about, made));
    return { ...done, scene: whole(done.scene), ...(done.first ? { first: whole(done.first) } : {}) };
  }

  /** Takes what was said last for good: a reply carries on from it. */
  keep(): void {
    if (!this.last) return;
    this.said.push(this.last.prompt);
    this.scene = this.last.scene;
    // Stopped halfway, commands are left that were never answered, which no service takes: the model is told anew instead.
    this.adrift = this.last.fault !== undefined;
    if (!this.adrift) this.mark = this.a.chat.mark();
    this.last = null;
  }
}

/** One request, without replies. */
export const converse = (a: Asking & { prompt: string }): Promise<Answered> => new Conversation(a).say(a.prompt);

async function talk(a: Asking & { prompt: string }, around: Scene, opening: string): Promise<Answered> {
  const out: Answered = { scene: a.scene, reply: '', asked: [], shown: [], commands: [], turns: 0, usage: { input: 0, cached: 0, written: 0, output: 0 }, reviews: [] };
  const step = (s: Step): void => a.onStep?.(s);
  const wanted = a.reviews !== false;
  let reviewed = a.scene;
  let answer = '';
  let turn: Turn = await a.chat.ask(opening);
  for (;;) {
    out.turns++;
    for (const k of Object.keys(out.usage) as (keyof Usage)[]) out.usage[k] += turn.usage[k];
    a.onUsage?.(turn.usage);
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
      const { facts, picture, close } = await a.work({ do: 'review', scene: out.scene, before: a.scene, around, draw: !a.model.blind });
      out.reviews.push({ facts, changed: false });
      turn = await a.chat.ask(
        `Review by the app, before the user sees it.\n${facts.map((f) => `- ${f}`).join('\n')}\n${picture ? `The picture shows it. ${close ? CLOSE : VIEWS}\n` : ''}Compare this with the request: "${a.prompt}"${answer ? ` and the answer: "${answer}"` : ''}. Assume there is a fault and look for it: does every part do its job, is anything missing, does it stand, is it the right way round? If something real has to fit, measure its slot, bore or gap with probe and compare. Correct what is wrong now. Only when you have looked and found nothing, change nothing and give your closing words to the user, about the object and not about this review.`,
        picture ? base64(picture) : undefined,
      );
      continue;
    }
    if (out.turns >= MOST_TURNS) {
      out.fault = 'turns';
      break;
    }
    step('working');
    const done = await a.work({ do: 'run', scene: out.scene, calls: turn.calls });
    out.scene = done.scene;
    const results: Result[] = [];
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
      const { picture } = done.outcomes[i];
      results.push({ call, ok, result, ...(picture ? { picture: base64(picture) } : {}) });
    }
    if (silent) break;
    step('thinking');
    turn = await a.chat.answer(results);
  }
  if (out.reviews.length) out.reviews[out.reviews.length - 1].changed = !same(out.scene, reviewed);
  return out;
}
