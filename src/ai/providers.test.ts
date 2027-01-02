// Each service's format, against a stand-in that answers with a command and then with words.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODELS, SERVICES, chatWith, reasonOf } from './providers';
import type { Answer, Model, Service } from './providers';

type Json = Record<string, any>;
const args = { ids: ['a'] };
const ANSWERS: Record<Service, Json[]> = {
  anthropic: [
    { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 'sealed' }, { type: 'tool_use', id: 'c1', name: 'look', input: args }], usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 } },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 10, output_tokens: 5 } },
  ],
  openai: [
    { status: 'completed', output: [{ type: 'reasoning', encrypted_content: 'sealed' }, { type: 'function_call', call_id: 'c1', name: 'look', arguments: JSON.stringify(args) }], usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 90 }, output_tokens: 5 } },
    { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done.' }] }], usage: { input_tokens: 10, output_tokens: 5 } },
  ],
  gemini: [
    { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'look', args }, thoughtSignature: 'sealed' }] } }], usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 90, candidatesTokenCount: 2, thoughtsTokenCount: 3 } },
    { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'Done.' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } },
  ],
  mistral: [
    { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'sealed' }], tool_calls: [{ id: 'c1', type: 'function', function: { name: 'look', arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 90 }, completion_tokens: 5 } },
    { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Done.' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ],
  deepseek: [
    { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', reasoning_content: 'sealed', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'look', arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 90, completion_tokens: 5 } },
    { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Done.' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ],
  ollama: [
    { done_reason: 'stop', message: { role: 'assistant', content: '', thinking: 'sealed', tool_calls: [{ id: 'c1', function: { name: 'look', arguments: args } }] }, prompt_eval_count: 100, eval_count: 5 },
    { done_reason: 'stop', message: { role: 'assistant', content: 'Done.' }, prompt_eval_count: 10, eval_count: 5 },
  ],
};
const LOCAL: Model = { service: 'ollama', id: 'gemma4:12b', name: 'gemma4:12b', context: 40_000 };
const firstOf = (service: Service): Model => (service === 'ollama' ? LOCAL : MODELS.find((m) => m.service === service)!);

for (const { id: service } of SERVICES) {
  it(service, async () => {
    const sent: string[] = [];
    const chat = chatWith(firstOf(service), async (to, _, body) => {
      expect(to).toBe(service);
      sent.push(body);
      return { status: 200, wait: null, text: JSON.stringify(ANSWERS[service][Math.min(sent.length, 2) - 1]) };
    });
    const start = chat.mark();
    const first = await chat.ask('Look.');
    expect(first.calls).toEqual([{ id: 'c1', name: 'look', args }]);
    // Ollama does not say what it had already read.
    expect(first.usage).toEqual(service === 'ollama' ? { input: 100, cached: 0, written: 0, output: 5 } : { input: 10, cached: 90, written: 0, output: 5 });
    expect(first.fault).toBeUndefined();
    const last = await chat.answer([{ call: first.calls[0], ok: true, result: { seen: 'a cube' }, picture: 'UE5H' }]);
    expect(last).toMatchObject({ text: 'Done.', calls: [] });
    // The model's own reasoning goes back with the result, once.
    expect(sent[1].split('sealed')).toHaveLength(2);
    expect(sent[1]).toContain('a cube');
    expect(sent[1]).toContain('UE5H');
    expect(sent[0].includes('"view"')).toBe(true);
    // Taken back to the start, nothing of it is sent again.
    chat.cut(start);
    await chat.ask('Anew.');
    expect(sent[2]).toContain('Anew.');
    expect(sent[2]).not.toMatch(/sealed|Look\.|a cube/);
  });
}

it('a local model is run with the context it was given, and stops when that is full', async () => {
  let sent: Json = {};
  const chat = chatWith(LOCAL, async (_, __, body) => ((sent = JSON.parse(body)), { status: 200, wait: null, text: JSON.stringify({ done_reason: 'stop', message: { role: 'assistant', content: 'Done.' }, prompt_eval_count: 39_990, eval_count: 10 }) }));
  expect((await chat.ask('Look.')).fault).toBe('context');
  expect(sent).toMatchObject({ model: 'gemma4:12b', stream: false, options: { num_ctx: 40_000 } });
});

it('what goes wrong on this computer is not tried again', async () => {
  let asked = 0;
  await expect(chatWith(LOCAL, async () => ({ status: 500, wait: null, text: String(asked++) })).ask('Look.')).rejects.toMatchObject({ reason: 'down' });
  expect(asked).toBe(1);
});

it('a model that takes no pictures is not offered a look', async () => {
  let sent = '';
  await chatWith({ ...MODELS.find((m) => m.service === 'deepseek')!, blind: true }, async (_, __, body) => ((sent = body), { status: 200, wait: null, text: JSON.stringify(ANSWERS.deepseek[1]) })).ask('Look.');
  expect(sent).not.toContain('"view"');
});

describe('a request that is not taken', () => {
  afterEach(() => vi.useRealTimers());

  it.each<[number, string, string]>([
    [0, '', 'network'],
    [401, '{"error":{"type":"authentication_error"}}', 'key'],
    [400, 'API key not valid. Please pass a valid API key.', 'key'],
    [400, 'Your credit balance is too low to access the API.', 'credit'],
    [429, '{"error":{"code":"insufficient_quota"}}', 'credit'],
    [402, 'Insufficient Balance', 'credit'],
    [429, 'Rate limit reached', 'busy'],
    [404, 'model not found', 'model'],
    [529, 'Overloaded', 'down'],
    [400, 'messages: too long', 'other'],
  ])('%i %s is for want of: %s', (status, text, reason) => {
    expect(reasonOf({ status, text })).toBe(reason);
  });

  it('goes again when the service is busy, after as long as it asks for, and not when the key is refused', async () => {
    vi.useFakeTimers();
    const answers: Answer[] = [{ status: 429, wait: 7, text: '' }, { status: 200, wait: null, text: JSON.stringify(ANSWERS.anthropic[1]) }];
    let asked = 0;
    const chat = chatWith(MODELS[0], async () => answers[asked++]);
    const said = chat.ask('Look.');
    await vi.advanceTimersByTimeAsync(6900);
    expect(asked).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect((await said).text).toBe('Done.');

    asked = 0;
    const refused = chatWith(MODELS[0], async () => ({ status: 401, wait: null, text: String(asked++) }));
    await expect(refused.ask('Look.')).rejects.toMatchObject({ reason: 'key' });
    expect(asked).toBe(1);
  });
});
