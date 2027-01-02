// The assistant: a chat with a language model, which works on the design with the app's own commands (see src/ai).
//
// What it makes stays beside the design, in `ai.preview`, until it is accepted: nothing is saved, synced or put on the
// undo stack before that, and dropping it is letting go of it. While it works or shows a preview the design is held
// still; should it change all the same (a sync from another device, a file dropped on the window), what it made is
// dropped, since it was made of something else.
import { KEYED, LOCAL_CONTEXT, MODELS, Refused, SERVICES, chatWith } from '../../ai/providers';
import type { Model, Send, Service } from '../../ai/providers';
import { cost } from '../../ai/prices';
import { Conversation } from '../../ai/session';
import type { Step } from '../../ai/session';
import type { AiDone, AiJob } from '../../ai/types';
import { asError } from '../../errors';
import { language, tr } from '../../i18n';
import type { Scene } from '../../model/types';
import { assistant } from '../../platform';
import { SentLog } from '../../ai/log';
import { holdsKey, withoutKeys } from '../../secrets';
import { linkNodes, pruned, robotOf, wholeRobot } from '../../robot/model';
import type { Robot } from '../../robot/types';
import { Cancelled } from '../../worker/client';
import { chatsOf, deleteChat, deleteChats, keepChat, newChat } from '../chats';
import type { ChatLog, Message } from '../chats';
import { geometry } from '../geometry';
import { commit, getState, set, setPrefs, subscribe } from './core';
import type { EditorState } from './core';
import { sim } from '../sim';
import { cancelMate } from './parts';
import { cancelPlacing } from './placing';
import { commitRobot, stopJointPick } from './robot';
import { cancelArray } from './tools';

export interface AiState {
  /** `idle`, `working` on a request, `asking` the user something, or `preview` of what was made. */
  phase: 'idle' | 'working' | 'asking' | 'preview';
  chat: ChatLog;
  /** What is typed for it, sent or not. */
  draft: string;
  step: Step;
  /** The likely answers to what it asks. */
  options: string[];
  /** Why the last request came to nothing; its words are back in `draft`. */
  wrong: string;
  /** Something to know before accepting. */
  notes: string[];
  /** The design as it would be, and the objects in it that are new or changed. */
  preview: Scene | null;
  changed: string[];
  /** In Robot mode: the robot as it would be, the joints in it that are new or changed, and what is different about it, a line each. */
  robot: Robot | null;
  joints: string[];
  made: string[];
  /** The controls of the app it points at. */
  shown: string[];
  /** The services there is a key for; null until that is known. */
  keys: Service[] | null;
  /** The models on this computer, for the assistant to use; null while Ollama is not there. */
  local: Model[] | null;
}

/** What a request starts from, and goes back to when it comes to nothing. */
type Before = Pick<AiState, 'phase' | 'chat' | 'notes' | 'preview' | 'changed' | 'robot' | 'joints' | 'made'>;
const STILL = { step: 'thinking', options: [], wrong: '', notes: [], preview: null, changed: [], robot: null, joints: [], made: [], shown: [] } satisfies Partial<AiState>;

/** The request under way. */
interface Run {
  stop: AbortController;
  /** The geometry worker is at a job of it. */
  inWorker: boolean;
  answer: ((said: string | null) => void) | null;
  words: string;
  before: Before;
  cost: number;
}
let run: Run | null = null;
/** The design what is under way or on show was made of, and the objects it is about. */
let base: { scene: Scene; epoch: number; selection: string[]; robot: Robot | undefined; picked: { joints: string[]; sensors: string[] } } | null = null;
/** The conversation behind the chat on show, as its model has it; made anew for another model, another chat, or on the way in or out of Robot mode. */
let talk: { conversation: Conversation; model: Model; chat: string; robots: boolean; context: number | undefined } | null = null;
/** Past so many tokens, which each request sends again, a conversation goes on from its words alone. */
const LONG = 60_000;

const KEY_IN_WORDS = tr('That holds an API key, so it was not sent. Keys go in the settings only.');
let lastId = 0;

/** All that was sent to the services since the app started, for the user to save. */
export const sentLog = new SentLog();

/** What the assistant has cost since the app started, in dollars. */
let spent = 0;
export const spentSoFar = (): number => spent;

const patch = (ai: Partial<AiState>): void => {
  const now = getState().ai;
  if (now) set({ ai: { ...now, ...ai } });
};

/** Whether the design is held still for the assistant. */
export const assistantHolds = (s = getState()): boolean => s.ai !== null && s.ai.phase !== 'idle';

export const serviceName = (service: Service): string => SERVICES.find((s) => s.id === service)!.name;

/** A local model by its name alone, for while Ollama is not there to ask. The same one each time. */
const unseen = new Map<string, Model>();
function byName(id: string): Model {
  if (!unseen.has(id)) unseen.set(id, { service: 'ollama', id, name: id });
  return unseen.get(id)!;
}

/** The models there are at a service. */
export const modelsOf = (service: Service): Model[] => (service === 'ollama' ? (getState().ai?.local ?? []) : MODELS.filter((m) => m.service === service));

/** The model asked at a service: the one picked, or its first. */
export function chosenModel(ai = getState().prefs.ai, service: Service = ai.service): Model {
  const all = modelsOf(service);
  const picked = ai.models[service];
  const model = all.find((m) => m.id === picked) ?? (service === 'ollama' && picked && !all.length ? undefined : all[0]);
  return model ?? byName(picked ?? 'Ollama');
}

let lastCheck = 0;
/** Looks which services there is a key for, and which models there are on this computer. */
export async function checkKeys(): Promise<void> {
  const mine = ++lastCheck;
  const [there, found] = await Promise.all([
    Promise.all(KEYED.map(({ id }) => assistant().hasKey(id).catch(() => false))),
    assistant()
      .localModels()
      .catch(() => null),
  ]);
  const { ai } = getState();
  if (mine !== lastCheck || !ai) return;
  const local = found && found.map(({ name, sees, context }): Model => ({ service: 'ollama', id: name, name, ...(sees ? {} : { blind: true }), ...(context ? { context } : {}) }));
  // The same list is kept: a chat goes on with the model it has.
  const same = JSON.stringify(local) === JSON.stringify(ai.local);
  patch({ keys: [...KEYED.filter((_, i) => there[i]).map((s) => s.id), ...(local?.length ? (['ollama'] as const) : [])], ...(same ? {} : { local }) });
  pickFor();
}

/** The model a chat is with: the one picked for it, or the one that answered last. */
export function modelOf(chat: ChatLog): Model | undefined {
  if (chat.service === 'ollama' && chat.model) return modelsOf('ollama').find((m) => m.id === chat.model) ?? byName(chat.model);
  const name = answeredBy(chat);
  return MODELS.find((m) => m.id === chat.model) ?? MODELS.find((m) => m.name === name);
}

/** How much context a local model is run with: as the user set it, or as Ollama gives it on this machine where that is enough to work with. */
const given = new Map<string, number>();
async function contextOf(model: Model): Promise<number> {
  const most = model.context ?? Infinity;
  const set = getState().prefs.ai.context;
  if (set) return Math.min(set, most);
  if (!given.has(model.id)) given.set(model.id, await assistant().localContext(model.id).catch(() => 0));
  return Math.min(Math.max(given.get(model.id)!, LOCAL_CONTEXT), most);
}
/** Sets that context, in tokens; null leaves it to the machine. */
export function setLocalContext(context: number | null): void {
  const { service, models } = getState().prefs.ai;
  setPrefs({ ai: { service, models, ...(context ? { context } : {}) } });
}

const answeredBy = (chat: ChatLog): string | undefined => chat.messages.reduce<string | undefined>((name, m) => m.model ?? name, undefined);

/** Whether the model picked has to be sent the chat on show anew, as another one had it so far. */
export function reloads(s: EditorState): boolean {
  const by = s.ai && answeredBy(s.ai.chat);
  return Boolean(by) && by !== chosenModel(s.prefs.ai).name;
}

/** Picks the model of the chat on show where there is a key for it, or else one that there is a key for. */
function pickFor(): void {
  const { ai, prefs } = getState();
  if (!ai?.keys?.length) return;
  const own = modelOf(ai.chat);
  // A local model is kept to while Ollama is off: another would send elsewhere what was to stay here.
  if (own && (own.service === 'ollama' || ai.keys.includes(own.service))) setPrefs({ ai: { ...prefs.ai, service: own.service, models: { ...prefs.ai.models, [own.service]: own.id } } });
  else if (prefs.ai.service !== 'ollama' && !ai.keys.includes(prefs.ai.service)) setPrefs({ ai: { ...prefs.ai, service: ai.keys[0] } });
}

/** Keeps the key of a service. False when it lasts only until the app closes, for want of a keychain. */
export async function setKey(service: Service, key: string): Promise<boolean> {
  const kept = await assistant().setKey(service, key);
  await checkKeys();
  return kept;
}

export async function removeKey(service: Service): Promise<void> {
  await assistant().removeKey(service);
  await checkKeys();
}

/** The chat about a design that was last on, or a new one. */
const lastChat = (project: string): ChatLog => chatsOf(project)[0] ?? newChat(project);

/** Shows the assistant in the right panel, or what it stands before: the settings of what is selected. */
export function showAssistant(on: boolean): void {
  const s = getState();
  if (!on || s.ai) return set({ assistant: on });
  set({ assistant: true, ai: { ...STILL, phase: 'idle', chat: lastChat(s.doc.id), draft: '', keys: null, local: null } });
  void checkKeys();
}

/** Calls off what is under way. */
function halt(): void {
  const r = run;
  run = null;
  if (!r) return;
  r.stop.abort();
  r.answer?.(null);
  if (r.inWorker) geometry.cancel();
}

/** The chat with something more said in it. */
const plus = (chat: ChatLog, ...said: Message[]): ChatLog => ({ ...chat, at: Date.now(), messages: [...chat.messages, ...said] });
/** The chat with what became of the last thing made. */
const settled = (chat: ChatLog, outcome: Message['outcome']): ChatLog => ({ ...chat, messages: chat.messages.map((m, i) => (i === chat.messages.length - 1 ? { ...m, outcome } : m)) });

subscribe(() => {
  const s = getState();
  if (!s.ai) return;
  if (s.ai.chat.project !== s.doc.id) {
    halt();
    base = null;
    patch({ ...STILL, phase: 'idle', chat: lastChat(s.doc.id), draft: '' });
    return pickFor();
  }
  if (!base || (s.doc.scene === base.scene && s.doc.robot === base.robot && s.epoch === base.epoch)) return;
  const words = run?.words ?? '';
  const before = run?.before ?? s.ai;
  halt();
  base = null;
  const chat = before.phase === 'preview' ? settled(before.chat, 'discarded') : before.chat;
  keepChat(chat);
  patch({ ...STILL, phase: 'idle', chat, draft: words || s.ai.draft, wrong: tr('The design changed meanwhile, so the request was dropped. Ask again.') });
});

/** What went wrong, in words for the user. */
function inWords(e: unknown, model: Model): string {
  const service = serviceName(model.service);
  const reason = e instanceof Refused ? e.reason : null;
  if (model.service === 'ollama') {
    if (reason === 'network') return tr('Ollama does not answer. Start it and try again.');
    if (reason === 'model') return tr('Ollama no longer has {model}. Pick another model.', { model: model.name });
    if (/context length/.test(asError(e).message)) return stoppedShort('context', model);
    return failed(e);
  }
  switch (reason) {
    case 'key':
      return tr('{service} refused the key. Check it in the settings.', { service });
    case 'credit':
      return tr('Your account at {service} has no credit left.', { service });
    case 'model':
      return tr('{service} does not offer {model} to your account. Pick another model.', { service, model: model.name });
    case 'busy':
      return tr('{service} is busy, or your limit there is reached. Try again in a moment.', { service });
    case 'down':
      return tr('{service} is out of order. Try again later.', { service });
    case 'network':
      return tr('No answer from {service}. Check your connection and try again.', { service });
    default:
      return failed(e);
  }
}
/** The service's own words, where they are all there is to go by. */
const failed = (e: unknown): string => tr('The request failed: {message}', { message: withoutKeys(/"(?:message|error)"\s*:\s*"([^"]{1,300})/.exec(asError(e).message)?.[1] ?? asError(e).message.slice(0, 300)) });

/** Why a model stopped short, from the word each service has for it. */
function stoppedShort(fault: string, model: Model): string {
  const service = serviceName(model.service);
  if (fault === 'context') return tr('This no longer fits in the context of {model}. Start a new chat, or give it more context in the settings.', { model: model.name });
  if (/length|max_|MAX_/.test(fault)) return tr('The answer was cut off for being too long. Ask for less at a time.');
  if (/refusal|safety|filter|prohibited|blocklist|recitation/i.test(fault)) return tr('{service} declined this request.', { service });
  return tr('{service} stopped before the end. Try again.', { service });
}

/** What the model writes, without the marks it may put round words. */
const plain = (text: string): string => text.replace(/\*\*|`/g, '').trim();

export function setDraft(draft: string): void {
  patch({ draft });
}

/** The conversation to go on with: the one there is, or one that starts from the words of the chat. */
function conversationWith(model: Model, chat: ChatLog, robots: boolean, context?: number): Conversation {
  if (talk && talk.robots === robots && talk.model === model && talk.context === context && talk.chat === chat.id && talk.conversation.size < Math.min(LONG, (context ?? Infinity) / 2)) return talk.conversation;
  // Each of these is about the request under way when it is called.
  const going = (): Run => {
    if (!run) throw new Cancelled();
    return run;
  };
  const send: Send = async (service, id, body) => {
    const me = going();
    const came = sentLog.add(service, id, body);
    const number = ++lastId;
    const off = (): void => void assistant().cancel(number);
    me.stop.signal.addEventListener('abort', off);
    try {
      const answer = await assistant().request(number, service, id, body);
      came(answer);
      if (run !== me) throw new Cancelled();
      return answer;
    } finally {
      me.stop.signal.removeEventListener('abort', off);
    }
  };
  const work = async (job: AiJob): Promise<AiDone> => {
    const me = going();
    const worker = await geometry.prepare([], getState().doc.assets);
    if (run !== me) throw new Cancelled();
    me.inWorker = true;
    try {
      return await worker.ai(job);
    } finally {
      me.inWorker = false;
    }
  };
  const conversation = new Conversation(
    {
      model,
      chat: chatWith(context ? { ...model, context } : model, send, robots),
      work,
      language: { en: 'English', fr: 'French' }[language],
      onStep: (step) => run && patch({ phase: 'working', step }),
      onUsage: (usage) => {
        const dollars = cost(model, usage);
        spent += dollars;
        if (run) run.cost += dollars;
      },
      ask: (question) =>
        new Promise((resolve) => {
          const { ai } = getState();
          if (!run || !ai) return resolve(null);
          run.answer = resolve;
          patch({ phase: 'asking', chat: plus(ai.chat, { by: 'assistant', text: plain(question.text), model: model.name }), options: question.options });
        }),
    },
    chat.messages,
  );
  talk = { conversation, model, chat: chat.id, robots, context };
  return conversation;
}

/**
 * Asks for something: of the objects selected, or of the whole design when none is. While a preview is on show it is a
 * reply to that, and the preview is changed.
 */
export async function askAssistant(typed: string): Promise<void> {
  const s = getState();
  const { ai } = s;
  const words = typed.trim();
  if (!ai || !words || ai.phase === 'working' || ai.phase === 'asking') return;
  // A key pasted in the wrong box would be sent along with the words.
  if (holdsKey(words)) return patch({ draft: '', wrong: KEY_IN_WORDS });
  if (s.editing) return patch({ wrong: tr('Finish editing the group first.') });
  if (s.placing) cancelPlacing();
  if (s.mating) cancelMate();
  if (s.arraying) cancelArray();
  if (s.robot) {
    sim.stop();
    stopJointPick();
  }

  const { phase, chat, notes, preview, changed, robot: offered, joints, made } = ai;
  const { doc, epoch, selection, robot: robots } = getState();
  const on = base ?? { scene: doc.scene, epoch, selection: robots ? linkNodes(doc.scene).filter((n) => selection.includes(n.id)).map((n) => n.id) : selection, robot: doc.robot, picked: pickedIn(getState()) };
  base = on;
  const model = chosenModel(s.prefs.ai);
  const me: Run = { stop: new AbortController(), inWorker: false, answer: null, words, before: { phase, chat, notes, preview, changed, robot: offered, joints, made }, cost: 0 };
  run = me;
  set({ aligning: null, measuring: null, edging: null, repairing: null, ...(robots ? { pose: null } : {}), ai: { ...ai, phase: 'working', step: 'thinking', chat: { ...plus(chat, { by: 'user', text: words }), model: model.id, service: model.service }, draft: '', wrong: '', shown: [] } });

  const old = new Set(on.scene.map((n) => n.id));
  // A reply is about what the request was about, and what was made since.
  const about = !robots && preview && on.selection.length ? preview.filter((n) => on.selection.includes(n.id) || !old.has(n.id)).map((n) => n.id) : on.selection;
  const last = preview ? 'preview' : chat.messages[chat.messages.length - 1]?.outcome;
  try {
    // What waits inside groups is put aside: the model is told of the robot as it stands.
    const standing = robotOf(doc);
    const context = model.service === 'ollama' ? await contextOf(model) : undefined;
    if (run !== me) throw new Cancelled();
    const conversation = conversationWith(model, chat, robots, context);
    const done = await conversation.say({ prompt: words, scene: preview ?? on.scene, selection: about, ...(robots ? { robot: offered ?? standing, picked: on.picked } : {}), ...(last ? { last } : {}) });
    if (run !== me) return;
    if (done.fault && done.fault !== 'turns') return goBack(stoppedShort(done.fault, model));
    const before = new Map(on.scene.map((n) => [n.id, JSON.stringify(n)]));
    const touched = done.scene.filter((n) => before.get(n.id) !== JSON.stringify(n)).map((n) => n.id);
    const robot = robots && done.robot && JSON.stringify(done.robot) !== JSON.stringify(standing) ? done.robot : null;
    const same = robots ? !robot : touched.length === 0 && done.scene.length === on.scene.length;
    if (same && done.fault) return goBack(tr('It did not get there. Ask in other words, or for less at a time.'));
    conversation.keep();
    run = null;
    const { ai: now } = getState();
    if (!now) return;
    const differs = robot && robotDiffers(on.scene, standing, robot);
    const log = plus(now.chat, { by: 'assistant', text: plain(done.reply) || (same ? tr('Nothing to change.') : tr('Done.')), model: model.name, ...(model.service === 'ollama' ? {} : { cost: me.cost }) });
    keepChat(log);
    if (same) base = null;
    patch({
      ...STILL,
      phase: same ? 'idle' : 'preview',
      chat: log,
      shown: done.shown,
      ...(same
        ? {}
        : {
            notes: [...(done.fault ? [tr('It was stopped before it was done: look it over.')] : []), ...(!robots && doc.robot && pruned(doc.robot, done.scene) !== doc.robot ? [tr('Accepting removes joints or sensors of the robot.')] : [])],
            preview: done.scene,
            changed: differs ? differs.links : touched,
            robot,
            joints: differs ? differs.joints : [],
            made: differs ? differs.lines : [],
          }),
    });
  } catch (e) {
    // Called off along with other work of the geometry worker, there is nothing to say of it.
    if (run === me) goBack(e instanceof Cancelled ? '' : inWords(e, model));
  }
}

/** Back to how things stood before the request under way, with its words in the box to say them better. */
function goBack(wrong = ''): void {
  const me = run;
  const { ai } = getState();
  halt();
  if (!me || !ai) return;
  if (me.before.phase === 'idle') base = null;
  // The model may have been changed meanwhile.
  patch({ ...STILL, ...me.before, chat: { ...me.before.chat, model: ai.chat.model, service: ai.chat.service }, draft: me.words, wrong });
}

/** Answers what the model asked. */
export function answerAssistant(typed: string): void {
  const answer = run?.answer;
  const { ai } = getState();
  const words = typed.trim();
  if (!answer || !ai || !words) return;
  if (holdsKey(words)) return patch({ draft: '', wrong: KEY_IN_WORDS });
  run!.answer = null;
  patch({ phase: 'working', step: 'thinking', options: [], draft: '', wrong: '', chat: plus(ai.chat, { by: 'user', text: words }) });
  answer(words);
}

/** Calls the request under way off; the design is as it was, and so is the preview a reply was made to. */
export const stopAssistant = (): void => goBack();

/** The joints or sensor selected in Robot mode. */
function pickedIn(s: EditorState): { joints: string[]; sensors: string[] } {
  if (!s.robot) return { joints: [], sensors: [] };
  return { joints: s.joints.length ? s.joints : s.joint ? [s.joint] : [], sensors: s.sensor ? [s.sensor] : [] };
}

/** What a request made now is about, by name; nothing when it is about all there is. */
export function askedAbout(s: EditorState): string[] {
  const { joints, sensors } = pickedIn(s);
  const robot = s.robot ? robotOf(s.doc) : null;
  const nodes = s.robot ? linkNodes(s.doc.scene) : s.doc.scene;
  const has = <T extends { id: string; name: string }>(all: T[] = [], ids: string[]): string[] => all.filter((x) => ids.includes(x.id)).map((x) => x.name);
  return [...has(robot?.joints, joints), ...has(robot?.sensors, sensors), ...has(nodes, s.selection)];
}

/** Up to so many names are written out in a line of what is different. */
const NAMED = 6;

/** What is different about a robot, for the user to read before taking it: most of it is not to be seen on the plate. */
function robotDiffers(scene: Scene, was: Robot, is: Robot): { links: string[]; joints: string[]; lines: string[] } {
  const named = (names: string[]): string => (names.length > NAMED ? tr('{names} and {n} more', { names: names.slice(0, NAMED).join(', '), n: names.length - NAMED }) : names.join(', '));
  const nameOf = (id: string): string => scene.find((n) => n.id === id)?.name ?? '';
  const sort = <T>(a: T[], b: T[], key: (x: T) => string) => {
    const [old, now] = [a, b].map((all) => new Map(all.map((x) => [key(x), x])));
    return { added: b.filter((x) => !old.has(key(x))), changed: b.filter((x) => old.has(key(x)) && JSON.stringify(old.get(key(x))) !== JSON.stringify(x)), removed: a.filter((x) => !now.has(key(x))) };
  };
  const joints = sort(was.joints, is.joints, (j) => j.id);
  const sensors = sort(was.sensors, is.sensors, (x) => x.id);
  const links = sort(was.links, is.links, (l) => l.node);
  const set = [...links.added, ...links.changed].map((l) => l.node);
  const lines: string[] = [];
  const line = (what: string, names: string[]): void => void (names.length && lines.push(`${what} ${named(names)}`));
  if (is.root !== was.root && is.root) line(tr('Base link:'), [nameOf(is.root)]);
  line(tr('New joints:'), joints.added.map((j) => j.name));
  line(tr('Changed joints:'), joints.changed.map((j) => j.name));
  line(tr('Deleted joints:'), joints.removed.map((j) => j.name));
  line(tr('New sensors:'), sensors.added.map((x) => x.name));
  line(tr('Changed sensors:'), sensors.changed.map((x) => x.name));
  line(tr('Deleted sensors:'), sensors.removed.map((x) => x.name));
  line(tr('Weight or collisions:'), set.map(nameOf));
  const settings = [is.base !== was.base && tr('Base'), JSON.stringify(is.drive) !== JSON.stringify(was.drive) && tr('Drive'), JSON.stringify(is.faces) !== JSON.stringify(was.faces) && tr('Forward'), is.control !== was.control && tr('Joint controllers')].filter((x): x is string => Boolean(x));
  line(tr('Robot settings:'), settings);
  const moved = [...joints.added, ...joints.changed];
  return { links: [...new Set([...set, ...moved.map((j) => j.child), ...[...sensors.added, ...sensors.changed].map((x) => x.link)])], joints: moved.map((j) => j.id), lines };
}

/** The robot with what of the design's waits inside groups, which the model was told nothing of, left as it is. */
function withWaiting(robot: Robot): Robot {
  const { doc } = getState();
  const [whole, seen] = [wholeRobot(doc), robotOf(doc)];
  if (whole === seen) return robot;
  const rest = <T>(all: T[], shown: T[]): T[] => all.filter((x) => !shown.includes(x));
  const waiting = rest(whole.joints, seen.joints);
  const roles = Object.fromEntries(Object.entries(whole.drive?.roles ?? {}).filter(([id]) => waiting.some((j) => j.id === id)));
  return {
    ...robot,
    root: robot.root ?? whole.root,
    links: [...robot.links, ...rest(whole.links, seen.links)],
    joints: [...robot.joints, ...waiting],
    sensors: [...robot.sensors, ...rest(whole.sensors, seen.sensors)],
    ...(robot.drive ? { drive: { ...robot.drive, roles: robot.drive.kind === whole.drive?.kind ? { ...robot.drive.roles, ...roles } : robot.drive.roles } } : {}),
  };
}

/** Ends a preview: the design is as it was, or has what was made in it. */
function settle(outcome: 'accepted' | 'discarded'): AiState | null {
  const { ai } = getState();
  if (ai?.phase !== 'preview') return null;
  const chat = settled(ai.chat, outcome);
  base = null;
  keepChat(chat);
  patch({ ...STILL, phase: 'idle', chat });
  return ai;
}

/** Puts what was made in the design, as one step to undo, with what is new or changed selected. */
export function acceptAnswer(): void {
  const ai = settle('accepted');
  if (ai?.robot) commitRobot(withWaiting(ai.robot));
  else if (ai?.preview) commit(ai.preview, { selection: ai.changed });
}

export const discardAnswer = (): void => void settle('discarded');

/** Goes on with an earlier chat about this design, or starts one; not while the one on show is at something. */
export function openChat(chat?: ChatLog): void {
  const s = getState();
  if (!s.ai || s.ai.phase !== 'idle') return;
  patch({ ...STILL, chat: chat ?? newChat(s.doc.id), draft: '' });
  pickFor();
}

/** Deletes a chat; the one on show gives way to a new one. */
export function forgetChat(id: string): void {
  deleteChat(id);
  if (getState().ai?.chat.id === id) openChat();
}

/** Deletes every chat, about this design and all others. */
export function clearChats(): void {
  if (getState().ai?.phase !== 'idle') return;
  deleteChats();
  openChat();
}

/** Picks the model asked, for the chat on show and those begun after it. */
export function setAssistant({ service, id }: Model): void {
  const { prefs } = getState();
  setPrefs({ ai: { ...prefs.ai, service, models: { ...prefs.ai.models, [service]: id } } });
  const { ai } = getState();
  if (!ai) return;
  const chat = { ...ai.chat, model: id, service };
  patch({ chat });
  // What is under way is kept once it is answered.
  if (ai.phase === 'idle' || ai.phase === 'preview') keepChat(chat);
}
