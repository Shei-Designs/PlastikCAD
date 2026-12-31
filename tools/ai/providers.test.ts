// Each service's format, against a stand-in that answers with a command and then with words.
import { afterEach, expect, it, vi } from 'vitest';
import { KEYS, MODELS, chatWith } from './providers';
import type { Model } from './providers';

type Json = Record<string, any>;
const args = { ids: ['a'] };
const ANSWERS: Record<Model['service'], Json[]> = {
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
};

afterEach(() => vi.unstubAllGlobals());

for (const service of Object.keys(KEYS) as Model['service'][]) {
  it(service, async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      sent.push(String(init.body));
      return Response.json(ANSWERS[service][sent.length - 1]);
    });
    const chat = chatWith(MODELS.find((m) => m.service === service)!, 'key');
    const first = await chat.ask('Look.');
    expect(first.calls).toEqual([{ id: 'c1', name: 'look', args }]);
    expect(first.usage).toEqual({ input: 10, cached: 90, written: 0, output: 5 });
    expect(first.fault).toBeUndefined();
    const last = await chat.answer([{ call: first.calls[0], ok: true, result: { seen: 'a cube' } }]);
    expect(last).toMatchObject({ text: 'Done.', calls: [] });
    // The model's own reasoning goes back with the result, once.
    expect(sent[1].split('sealed')).toHaveLength(2);
    expect(sent[1]).toContain('a cube');
  });
}
