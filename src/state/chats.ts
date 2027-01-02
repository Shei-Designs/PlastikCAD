// The chats with the assistant, kept on this device alone: what was said, and no designs or pictures. They are no part of
// a project's file, so they go neither to Google Drive nor along with a design that is handed on.
import { newId } from '../model/ops';
import type { Service } from '../ai/providers';
import type { Said } from '../ai/session';
import { withoutKeys } from '../secrets';

export interface Message extends Said {
  /** For an answer: the model it came from, and about what it cost in dollars. */
  model?: string;
  cost?: number;
}
export interface ChatLog {
  id: string;
  /** The id of the design it is about. */
  project: string;
  /** When something was last said, ms since the epoch. */
  at: number;
  messages: Message[];
  /** The id of the model picked for it, and the service it is of. */
  model?: string;
  service?: Service;
}

const KEY = 'plastikcad-chats';
/** The most that is kept, of all projects together: the oldest go first. */
const MOST = 100;
const MOST_CHARACTERS = 1_500_000;

export const newChat = (project: string): ChatLog => ({ id: newId(), project, at: Date.now(), messages: [] });

const isChat = (c: unknown): c is ChatLog => {
  const { id, project, at, messages } = (c ?? {}) as Partial<ChatLog>;
  return typeof id === 'string' && typeof project === 'string' && typeof at === 'number' && Array.isArray(messages) && messages.every((m) => typeof m?.text === 'string' && (m.by === 'user' || m.by === 'assistant'));
};

function all(): ChatLog[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter(isChat) : [];
  } catch {
    return [];
  }
}

function write(chats: ChatLog[]): void {
  const kept = chats.sort((a, b) => b.at - a.at).slice(0, MOST);
  let text = JSON.stringify(kept);
  while (kept.length > 1 && text.length > MOST_CHARACTERS) {
    kept.pop();
    text = JSON.stringify(kept);
  }
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // No room, or no storage at all: the chat lasts until the app closes.
  }
}

/** The chats about a design, the last one first. */
export const chatsOf = (project: string): ChatLog[] =>
  all()
    .filter((c) => c.project === project)
    .sort((a, b) => b.at - a.at);

/** Keeps a chat as it stands; one in which nothing was said is not kept. */
export function keepChat(chat: ChatLog): void {
  if (!chat.messages.length) return;
  write([{ ...chat, messages: chat.messages.map((m) => ({ ...m, text: withoutKeys(m.text) })) }, ...all().filter((c) => c.id !== chat.id)]);
}

export const deleteChat = (id: string): void => write(all().filter((c) => c.id !== id));

/** Deletes every chat, about all designs. */
export const deleteChats = (): void => write([]);

export const hasChats = (): boolean => all().length > 0;
