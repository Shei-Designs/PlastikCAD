import { beforeEach, expect, it, vi } from 'vitest';
import { chatsOf, deleteChat, deleteChats, hasChats, keepChat, newChat } from './chats';

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
});
const chat = (project: string, text: string, at = 1) => ({ ...newChat(project), at, messages: [{ by: 'user' as const, text }] });

it('gives the chats of a design, the last one first', () => {
  const [a, b] = [chat('p', 'first', 1), chat('p', 'second', 2)];
  for (const c of [a, b, chat('q', 'elsewhere', 3), newChat('p')]) keepChat(c);
  expect(chatsOf('p').map((c) => c.messages[0].text)).toEqual(['second', 'first']);
  keepChat({ ...a, at: 5 });
  expect(chatsOf('p').map((c) => c.id)).toEqual([a.id, b.id]);
  deleteChat(a.id);
  expect(chatsOf('p')).toHaveLength(1);
  deleteChats();
  expect([chatsOf('p').length, chatsOf('q').length, hasChats()]).toEqual([0, 0, false]);
});

it('lets the oldest go first', () => {
  for (let i = 0; i < 105; i++) keepChat(chat('p', `${i}`, i));
  expect(chatsOf('p')).toHaveLength(100);
  expect(chatsOf('p')[99].messages[0].text).toBe('5');
  keepChat(chat('p', 'x'.repeat(1_490_000), 200));
  keepChat(chat('p', 'y'.repeat(20_000), 201));
  expect(chatsOf('p')).toHaveLength(1);
});

it('never writes a key down, and is not put off by what it cannot read', () => {
  keepChat(chat('p', `use sk-ant-${'a1'.repeat(20)}`));
  expect([...kept.values()].join()).not.toContain('sk-ant');
  for (const odd of ['{', '{"a":1}', '[1,null,{"id":"x"}]']) {
    kept.set('plastikcad-chats', odd);
    expect(chatsOf('p')).toEqual([]);
  }
});
