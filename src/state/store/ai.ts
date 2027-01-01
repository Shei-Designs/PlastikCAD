// The assistant: a request in words, worked on by a language model with the app's own commands (see src/ai).
//
// What it makes stays beside the design, in `ai.preview`, until it is accepted: nothing is saved, synced or put on the
// undo stack before that, and dropping it is letting go of it. While it works or shows a preview the design is held
// still; should it change all the same (a sync from another device, a file dropped on the window), the request is
// dropped, since what it made was made of something else.
import { MODELS, Refused, SERVICES, chatWith } from '../../ai/providers';
import type { Model, Send, Service } from '../../ai/providers';
import { cost } from '../../ai/prices';
import { Conversation } from '../../ai/session';
import type { Question, Step } from '../../ai/session';
import type { AiDone, AiJob } from '../../ai/types';
import { asError } from '../../errors';
import { language, tr } from '../../i18n';
import type { Scene } from '../../model/types';
import { assistant } from '../../platform';
import { holdsKey, withoutKeys } from '../../secrets';
import { pruned } from '../../robot/model';
import { Cancelled } from '../../worker/client';
import { geometry } from '../geometry';
import { commit, getState, set, setPrefs, subscribe } from './core';
import { cancelMate } from './parts';
import { cancelPlacing } from './placing';

export interface AiState {
  /**
   * `idle` to begin with, `working` on a request, `asking` the user something, `preview` of what was made, `said` for an
   * answer that changes nothing, and `failed`.
   */
  phase: 'idle' | 'working' | 'asking' | 'preview' | 'said' | 'failed';
  /** What was asked, and the last reply to what came of it. */
  request: string;
  reply: string;
  step: Step;
  question: Question | null;
  /** What the model says at the end, or what went wrong. */
  text: string;
  /** Why the last reply came to nothing; the preview is as it was before. */
  wrong: string;
  /** What the request has cost so far with its replies, in dollars, by the prices listed; null before anything was sent. */
  cost: number | null;
  /** Something to know before accepting. */
  notes: string[];
  /** The design as it would be, and the objects in it that are new or changed. */
  preview: Scene | null;
  changed: string[];
  /** The controls of the app it points at. */
  shown: string[];
  /** Whether there is a key for the service chosen; null until that is known. */
  key: boolean | null;
}

const IDLE: AiState = { phase: 'idle', request: '', reply: '', step: 'thinking', question: null, text: '', wrong: '', cost: null, notes: [], preview: null, changed: [], shown: [], key: null };

/** The request under way or on show, and the design it was made for. */
interface Run {
  scene: Scene;
  epoch: number;
  stop: AbortController;
  /** The geometry worker is at a job of it. */
  inWorker: boolean;
  answer: ((said: string | null) => void) | null;
  talk: Conversation | null;
  /** For a reply: the preview it was made to, to go back to when it comes to nothing. */
  back: { run: Run; ai: AiState } | null;
}
const KEY_IN_WORDS = tr('That holds an API key, so it was not sent. Keys go in the settings only.');
let run: Run | null = null;
let lastId = 0;

/** The last thing sent to a service, word for word, for the user to look at. Kept in memory alone. */
export interface Sent {
  service: Service;
  model: string;
  body: string;
}
let sent: Sent | null = null;
export const lastSent = (): Sent | null => sent;

/** What the assistant has cost since the app started, in dollars. */
let spent = 0;
export const spentSoFar = (): number => spent;

const patch = (ai: Partial<AiState>): void => {
  const now = getState().ai;
  if (now) set({ ai: { ...now, ...ai } });
};

/** Whether the design is held still for the assistant. */
export const assistantHolds = (s = getState()): boolean => s.ai !== null && (s.ai.phase === 'working' || s.ai.phase === 'asking' || s.ai.phase === 'preview');

export const serviceName = (service: Service): string => SERVICES.find((s) => s.id === service)!.name;

/** The model asked at a service: the one picked, or its first. */
export function chosenModel(ai = getState().prefs.ai, service: Service = ai.service): Model {
  return MODELS.find((m) => m.service === service && m.id === ai.models[service]) ?? MODELS.find((m) => m.service === service)!;
}

/** Looks whether there is a key for the service chosen. */
export async function checkKey(): Promise<void> {
  const { service } = getState().prefs.ai;
  const there = await assistant()
    .hasKey(service)
    .catch(() => false);
  if (getState().prefs.ai.service === service) patch({ key: there });
}

/** Keeps the key of a service. False when it lasts only until the app closes, for want of a keychain. */
export async function setKey(service: Service, key: string): Promise<boolean> {
  const kept = await assistant().setKey(service, key);
  await checkKey();
  return kept;
}

export async function removeKey(service: Service): Promise<void> {
  await assistant().removeKey(service);
  await checkKey();
}

export function openAssistant(): void {
  const s = getState();
  if (s.robot || s.ai) return;
  if (s.mating) cancelMate();
  set({ ai: IDLE });
  void checkKey();
}

export function closeAssistant(): void {
  drop();
  set({ ai: null });
}

/** Lets go of the request: what is under way is called off, and what was made is forgotten. */
function drop(): void {
  const r = run;
  run = null;
  if (!r) return;
  r.stop.abort();
  r.answer?.(null);
  if (r.inWorker) geometry.cancel();
}

subscribe(() => {
  if (!run) return;
  const s = getState();
  if (!s.ai) drop();
  else if (s.doc.scene !== run.scene || s.epoch !== run.epoch) {
    drop();
    patch({ ...IDLE, key: s.ai.key, request: s.ai.request, phase: 'failed', text: tr('The design changed meanwhile, so the request was dropped. Ask again.') });
  }
});

/** What went wrong, in words for the user. */
function inWords(e: unknown, model: Model): string {
  const service = serviceName(model.service);
  const reason = e instanceof Refused ? e.reason : null;
  switch (reason) {
    case 'key':
      return tr('{service} refused the key. Check it in the settings.', { service });
    case 'credit':
      return tr('Your account at {service} has no credit left.', { service });
    case 'model':
      return tr('{service} does not offer {model} to your account. Pick another model in the settings.', { service, model: model.name });
    case 'busy':
      return tr('{service} is busy, or your limit there is reached. Try again in a moment.', { service });
    case 'down':
      return tr('{service} is out of order. Try again later.', { service });
    case 'network':
      return tr('No answer from {service}. Check your connection and try again.', { service });
    default:
      // The service's own words are all there is to go by.
      return tr('The request failed: {message}', { message: withoutKeys(/"message"\s*:\s*"([^"]{1,300})/.exec(asError(e).message)?.[1] ?? asError(e).message.slice(0, 300)) });
  }
}

/** Why a model stopped short, from the word each service has for it. */
function stoppedShort(fault: string, model: Model): string {
  const service = serviceName(model.service);
  if (/length|max_|MAX_/.test(fault)) return tr('The answer was cut off for being too long. Ask for less at a time.');
  if (/refusal|safety|filter|prohibited|blocklist|recitation/i.test(fault)) return tr('{service} declined this request.', { service });
  return tr('{service} stopped before the end. Try again.', { service });
}

/** What the model writes, without the marks it may put round words. */
const plain = (text: string): string => text.replace(/\*\*|`/g, '').trim();

/** Asks for something: of the objects selected, or of the whole design when none is. */
export async function askAssistant(request: string): Promise<void> {
  const s = getState();
  if (!s.ai || assistantHolds(s) || !request.trim()) return;
  const clean = { ...IDLE, key: s.ai.key, request };
  // A key pasted in the wrong box would be sent along with the words.
  if (holdsKey(request)) return patch({ ...clean, request: '', phase: 'failed', text: KEY_IN_WORDS });
  if (s.editing) return patch({ ...clean, phase: 'failed', text: tr('Finish editing the group first.') });
  if (s.placing) cancelPlacing();
  const { scene, assets } = s.doc;
  const model = chosenModel(s.prefs.ai);
  set({ aligning: null, measuring: null, edging: null, repairing: null, ai: { ...clean, phase: 'working' } });

  // Each of these is about the run under way when it is called: the request's, or that of a reply to it.
  const going = (): Run => {
    if (!run) throw new Cancelled();
    return run;
  };
  const send: Send = async (service, id, body) => {
    const me = going();
    sent = { service, model: id, body };
    const number = ++lastId;
    const off = (): void => void assistant().cancel(number);
    me.stop.signal.addEventListener('abort', off);
    try {
      const answer = await assistant().request(number, service, id, body);
      if (run !== me) throw new Cancelled();
      return answer;
    } finally {
      me.stop.signal.removeEventListener('abort', off);
    }
  };
  const work = async (job: AiJob): Promise<AiDone> => {
    const me = going();
    const worker = await geometry.prepare([], assets);
    if (run !== me) throw new Cancelled();
    me.inWorker = true;
    try {
      return await worker.ai(job);
    } finally {
      me.inWorker = false;
    }
  };
  const talk = new Conversation({
    model,
    chat: chatWith(model, send),
    work,
    scene,
    selection: s.selection,
    language: { en: 'English', fr: 'French' }[language],
    onStep: (step) => run && patch({ phase: 'working', step }),
    onUsage: (usage) => {
      const dollars = cost(model, usage);
      spent += dollars;
      patch({ cost: (getState().ai?.cost ?? 0) + dollars });
    },
    ask: (question) =>
      new Promise((resolve) => {
        if (!run) return resolve(null);
        run.answer = resolve;
        patch({ phase: 'asking', question: { text: plain(question.text), options: question.options } });
      }),
  });
  await follow({ scene, epoch: s.epoch, stop: new AbortController(), inWorker: false, answer: null, talk, back: null }, request, model);
}

/** Says what to change about the preview: the model carries on from it. */
export async function replyToAnswer(reply: string): Promise<void> {
  const { ai } = getState();
  if (ai?.phase !== 'preview' || !run?.talk || !reply.trim()) return;
  if (holdsKey(reply)) return patch({ wrong: KEY_IN_WORDS, reply: '' });
  const was = run;
  const next: Run = { ...was, stop: new AbortController(), inWorker: false, answer: null, back: { run: was, ai: { ...ai, wrong: '', reply } } };
  patch({ phase: 'working', step: 'thinking', reply, text: '', wrong: '', shown: [] });
  await follow(next, reply, chosenModel());
}

/** Sends a request or a reply, and shows what comes of it. */
async function follow(me: Run, words: string, model: Model): Promise<void> {
  run = me;
  const gone = (): boolean => run !== me;
  const { scene } = me;
  /** It came to nothing: a reply leaves the preview as it was, a request leaves nothing. */
  const failed = (text: string): void => {
    if (me.back) return goBack(me.back, text);
    run = null;
    endWith({ phase: 'failed', text });
  };
  const endWith = (end: Partial<AiState>): void => {
    const ai = getState().ai;
    if (ai) patch({ ...IDLE, key: ai.key, request: ai.request, cost: ai.cost, ...end });
  };
  try {
    const done = await me.talk!.say(words);
    if (gone()) return;
    if (done.fault && done.fault !== 'turns') return failed(stoppedShort(done.fault, model));
    me.talk!.keep();
    const before = new Map(scene.map((n) => [n.id, JSON.stringify(n)]));
    const changed = done.scene.filter((n) => before.get(n.id) !== JSON.stringify(n)).map((n) => n.id);
    const same = changed.length === 0 && done.scene.length === scene.length;
    const text = plain(done.reply);
    if (same) {
      run = null;
      return endWith({ phase: done.fault ? 'failed' : 'said', text: done.fault ? tr('It did not get there. Ask in other words, or for less at a time.') : text || tr('Nothing to change.'), shown: done.shown });
    }
    const robot = getState().doc.robot;
    me.back = null;
    endWith({
      phase: 'preview',
      text,
      notes: [
        ...(done.fault ? [tr('It was stopped before it was done: look it over.')] : []),
        ...(robot && pruned(robot, done.scene) !== robot ? [tr('Accepting removes joints or sensors of the robot.')] : []),
      ],
      preview: done.scene,
      changed,
      shown: done.shown,
    });
  } catch (e) {
    if (gone()) return;
    // Called off along with other work of the geometry worker.
    if (!(e instanceof Cancelled)) return failed(inWords(e, model));
    if (me.back) return goBack(me.back);
    run = null;
    endWith({});
  }
}

/** Back to the preview a reply was made to, with the reply in its box to say it better. */
function goBack(back: NonNullable<Run['back']>, wrong = ''): void {
  run = back.run;
  // What the reply cost is spent all the same.
  patch({ ...back.ai, wrong, cost: getState().ai?.cost ?? null });
}

/** Answers what the model asked. */
export function answerAssistant(said: string): void {
  const answer = run?.answer;
  if (!answer || !said.trim()) return;
  if (holdsKey(said)) return patch({ text: KEY_IN_WORDS });
  run!.answer = null;
  patch({ phase: 'working', step: 'thinking', question: null, text: '' });
  answer(said.trim());
}

/** Calls the request off; the design is as it was. */
export function stopAssistant(): void {
  const ai = getState().ai;
  if (!ai) return;
  const back = run?.back;
  drop();
  // Calling a reply off goes back to the preview it was made to.
  if (back) return goBack(back);
  patch({ ...IDLE, key: ai.key, request: ai.request, cost: ai.cost });
}

/** Puts what was made in the design, as one step to undo, with what is new or changed selected. */
export function acceptAnswer(): void {
  const { ai } = getState();
  if (!ai?.preview || !run) return;
  run = null;
  set({ ai: { ...IDLE, key: ai.key, cost: ai.cost } });
  commit(ai.preview, { selection: ai.changed });
}

export const discardAnswer = stopAssistant;

/** Picks the service asked, or the model at one. */
export function setAssistant(next: { service?: Service; model?: Model }): void {
  const { ai } = getState().prefs;
  setPrefs({ ai: { service: next.service ?? ai.service, models: next.model ? { ...ai.models, [next.model.service]: next.model.id } : ai.models } });
  patch({ key: null });
  void checkKey();
}
