// A conversation with a model, and each request in it from the words to a changed design: the model gives commands, they are run and answered,
// what came out is measured and shown to it, and it puts right what it finds wrong. The app and the trial in tools/ai
// both go through here; what differs is where the commands run and who answers a question.
import { uniqueName } from '../model/ops';
import type { Scene } from '../model/types';
import { linkNodes } from '../robot/model';
import type { Robot } from '../robot/types';
import type { Chat, Model, Result, Turn, Usage } from './providers';
import type { AiDone, AiJob, Rig } from './types';
import { CLOSE, MARKS, VIEWS } from './views';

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

/** What was said earlier, by the words alone: all that is left of a conversation once the app was closed or the model changed. */
export interface Said {
  by: 'user' | 'assistant';
  text: string;
  /** What the user did with what was made. */
  outcome?: 'accepted' | 'discarded';
}

export interface Request {
  prompt: string;
  /** The design as it stands, or for a reply the preview it is made to. */
  scene: Scene;
  /** The objects it is about: nothing else is sent or changed. None for the whole design. */
  selection: string[];
  /** In Robot mode, the robot as it stands: what is changed is the robot, and never the design. */
  robot?: Robot;
  /** The joints or sensors it is about, where those are selected and no links. */
  picked?: { joints: string[]; sensors: string[] };
  /** What became of what the model made last. */
  last?: 'preview' | 'accepted' | 'discarded';
}

export interface Review {
  facts: string[];
  /** Whether the model went on to change the design. */
  changed: boolean;
}

export interface Answered {
  scene: Scene;
  /** The robot as the model left it, of a request in Robot mode. */
  robot?: Robot;
  /** What the model says at the end. */
  reply: string;
  asked: string[];
  /** The controls it points at, in order. */
  shown: string[];
  commands: { name: string; args: unknown; ok: boolean; error?: unknown }[];
  turns: number;
  usage: Usage;
  /** Tokens the whole conversation has come to, as the last answer counted them. */
  size: number;
  reviews: Review[];
  /** The design as it was before the first review. */
  first?: Scene;
  firstRobot?: Robot;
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

/** How much of what was said earlier is told again: so many messages, and so many characters of each. */
const TOLD = 16;
const TOLD_OF_EACH = 800;

function toldAgain(history: Said[]): string {
  if (!history.length) return '';
  const lines = history.slice(-TOLD).map(({ by, text, outcome }) => `${by === 'user' ? 'The user' : 'You'}: ${text.slice(0, TOLD_OF_EACH)}${outcome ? ` (The user ${outcome} what you made.)` : ''}`);
  return `Earlier in this conversation:\n${lines.join('\n')}\n\n`;
}

const LAST = {
  preview: '',
  accepted: 'The user accepted what you made; it is in the design.\n\n',
  discarded: 'The user discarded what you made; none of it is in the design.\n\n',
};

/**
 * Requests one after the other, with what was said before them behind each. A model works on the objects selected, and on
 * those alone, or on the whole design when there are none. It is told how they stand when that is not as it left them.
 *
 * What `say` gives counts only once it is kept (`keep`): one that failed or was called off leaves no trace, and the next
 * carries on from before it.
 */
export class Conversation {
  /** Tokens it has come to; each request sends them all again. */
  size = 0;
  private readonly start: number;
  private mark: number;
  /** What the model knows of the design, as `standing` has it; null when it has to be told. */
  private known: string | null = null;
  /** What was asked for since the design last changed for good: a review holds the preview against all of it. */
  private asked: string[] = [];
  /** Requests whose working was lost, since it was stopped halfway: the model is told of them in words. */
  private lost: string[] = [];
  private pending: { prompt: string; asked: string[]; known: string; size: number; fault?: string } | null = null;

  constructor(
    private readonly a: Asking,
    private readonly history: Said[] = [],
  ) {
    this.start = this.mark = a.chat.mark();
  }

  async say({ prompt, scene, selection, robot, picked, last }: Request): Promise<Answered> {
    const { a } = this;
    a.chat.cut(this.mark);
    this.pending = null;
    a.onStep?.('thinking');
    const all = robot ? linkNodes(scene) : scene;
    // A joint or sensor is shown with the links it is on.
    const on = robot && picked ? [...robot.joints.filter((j) => picked.joints.includes(j.id)).flatMap((j) => [j.parent, j.child]), ...robot.sensors.filter((x) => picked.sensors.includes(x.id)).map((x) => x.link)] : [];
    const about = new Set(all.filter((n) => selection.includes(n.id) || on.includes(n.id)).map((n) => n.id));
    const part = about.size ? all.filter((n) => about.has(n.id)) : all;
    const around = about.size ? all.filter((n) => !about.has(n.id)) : [];
    const only: Rig['only'] = about.size ? { links: selection.filter((id) => about.has(id)), joints: picked?.joints ?? [], sensors: picked?.sensors ?? [] } : null;
    const rig = robot && { robot, around, only };
    const standing = (now: Scene, as?: Robot): string => `${around.length} ${JSON.stringify([now, as, robot && only])}`;
    const what = !robot ? ['The objects selected', 'The design'] : [picked?.joints.length ? 'The joints selected' : picked?.sensors.length ? 'The sensor selected' : 'The links selected', 'The robot'];

    const fresh = this.mark === this.start;
    let opening = fresh ? toldAgain(this.history) : '';
    if (this.lost.length) opening += `The user asked: ${this.lost.join('\nThen: ')}\n\nYou worked on that and were stopped before you were done.\n\n`;
    else if (last && (!fresh || this.history.length)) opening += LAST[last];
    const told = this.known === standing(part, robot);
    if (!told) {
      const rest = around.length ? ` (${around.length} more in the ${robot ? 'robot' : 'design'} ${around.length === 1 ? 'is' : 'are'} not shown, and no command finds ${around.length === 1 ? 'it' : 'them'})` : '';
      const now = opening || !fresh;
      const { words } = await a.work({ do: 'describe', scene: part, ...(rig ? { rig } : {}) });
      opening += `${about.size ? `${what[0]}${rest}${now ? ' as they stand now' : ''}` : `${what[1]}${now ? ' as it stands now' : ''}`}: ${words}\n\n`;
    }
    opening += last === 'preview' ? `The user has seen a preview of what you made and replies: ${prompt}\n\nCarry on from ${robot ? 'the robot' : 'the design'} as you left it: change what the reply asks for and keep the rest.` : `The request: ${prompt}`;
    if (a.language) opening += `\n\nWrite to the user in ${a.language}, questions and their options too.`;

    const asked = last === 'preview' ? [...this.asked, prompt] : [prompt];
    const done = await talk({ ...a, scene: part, prompt: asked.join('", then "'), ...(rig ? { rig } : {}) }, around, opening);
    this.pending = { prompt, asked, known: standing(done.scene, done.robot), size: done.size, ...(done.fault ? { fault: done.fault } : {}) };
    if (robot) return { ...done, scene };
    const whole = (made: Scene): Scene => (!about.size ? made : made === part ? scene : joined(scene, about, made));
    return { ...done, scene: whole(done.scene), ...(done.first ? { first: whole(done.first) } : {}) };
  }

  /** Takes what was said last for good: the next request carries on from it. */
  keep(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.asked = p.asked;
    if (p.fault !== undefined) {
      // Stopped halfway, commands are left that were never answered, which no service takes: the model is told anew instead.
      this.lost.push(p.prompt);
      this.known = null;
      return;
    }
    this.lost = [];
    this.known = p.known;
    this.size = p.size;
    this.mark = this.a.chat.mark();
  }
}

/** One request, without replies. */
export const converse = ({ prompt, scene, selection, robot, picked, ...a }: Asking & Request): Promise<Answered> => new Conversation(a).say({ prompt, scene, selection, ...(robot ? { robot } : {}), ...(picked ? { picked } : {}) });

const LOOK_FOR = {
  design: 'does every part do its job, is anything missing, does it stand, is it the right way round? If something real has to fit, measure its slot, bore or gap with probe and compare.',
  robot: 'does every joint sit on its axle and turn the right way, are its limits right, is anything left unjoined that belongs to it, is a link where it should not be at the end of its way? Where you are not sure which way a joint goes, move it with try_joints.',
};

async function talk(a: Asking & { prompt: string; scene: Scene; rig?: Rig }, around: Scene, opening: string): Promise<Answered> {
  const { rig } = a;
  const out: Answered = { scene: a.scene, ...(rig ? { robot: rig.robot } : {}), reply: '', asked: [], shown: [], commands: [], turns: 0, usage: { input: 0, cached: 0, written: 0, output: 0 }, size: 0, reviews: [] };
  const step = (s: Step): void => a.onStep?.(s);
  const wanted = a.reviews !== false;
  // What the commands change: the robot in Robot mode, or else the design.
  const unchanged = (since: { scene: Scene; robot?: Robot }): boolean => (rig ? JSON.stringify(out.robot) === JSON.stringify(since.robot) : same(out.scene, since.scene));
  let reviewed: { scene: Scene; robot?: Robot } = { scene: a.scene, robot: rig?.robot };
  let answer = '';
  let turn: Turn = await a.chat.ask(opening);
  for (;;) {
    out.turns++;
    for (const k of Object.keys(out.usage) as (keyof Usage)[]) out.usage[k] += turn.usage[k];
    out.size = turn.usage.input + turn.usage.cached + turn.usage.written + turn.usage.output;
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
      if (!wanted || unchanged(reviewed) || out.reviews.length >= MOST_REVIEWS || out.turns >= MOST_TURNS) break;
      step('checking');
      if (out.reviews.length) out.reviews[out.reviews.length - 1].changed = true;
      reviewed = { scene: out.scene, robot: out.robot };
      out.first ??= out.scene;
      out.firstRobot ??= out.robot;
      const { facts, picture, close } = await a.work(rig ? { do: 'review-robot', scene: out.scene, rig: { ...rig, robot: out.robot! }, before: rig.robot, draw: !a.model.blind } : { do: 'review', scene: out.scene, before: a.scene, around, draw: !a.model.blind });
      out.reviews.push({ facts, changed: false });
      turn = await a.chat.ask(
        `Review by the app, before the user sees it.\n${facts.map((f) => `- ${f}`).join('\n')}\n${picture ? `The picture shows it. ${close ? CLOSE : VIEWS}${rig ? ` ${MARKS}` : ''}\n` : ''}Compare this with the request: "${a.prompt}"${answer ? ` and the answer: "${answer}"` : ''}. Assume there is a fault and look for it: ${LOOK_FOR[rig ? 'robot' : 'design']} Correct what is wrong now. Only when you have looked and found nothing, change nothing and give your closing words. The user has read neither this review nor what you wrote so far: tell them in one or two sentences what you ${rig ? 'set up on the robot' : 'made or changed'} for their request, and what you chose yourself. Say nothing of a review, or of having looked and left things as they are.`,
        picture ? base64(picture) : undefined,
      );
      continue;
    }
    if (out.turns >= MOST_TURNS) {
      out.fault = 'turns';
      break;
    }
    step('working');
    const done = await a.work({ do: 'run', scene: out.scene, calls: turn.calls, ...(rig ? { rig: { ...rig, robot: out.robot! } } : {}) });
    out.scene = done.scene;
    if (rig) out.robot = done.robot;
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
      results.push({ call, ok, result, ...(picture && !a.model.blind ? { picture: base64(picture) } : {}) });
    }
    if (silent) break;
    step('thinking');
    turn = await a.chat.answer(results);
  }
  if (out.reviews.length) out.reviews[out.reviews.length - 1].changed = !unchanged(reviewed);
  return out;
}
