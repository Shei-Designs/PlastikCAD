// One conversation with commands, in the request format of each service. Plain HTTP on purpose: the app will send
// these requests from its native side, where none of the services' own libraries run.
import { COMMANDS, INSTRUCTIONS } from './commands';

export interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
}
export interface Usage {
  /** Tokens read at the full price, read from the cache, written to the cache, and written by the model. */
  input: number;
  cached: number;
  written: number;
  output: number;
}
export interface Turn {
  text: string;
  calls: Call[];
  usage: Usage;
  /** Why it stopped, where that is neither an answer nor a command. */
  fault?: string;
}
export interface Chat {
  /** `picture` is a PNG in base64. */
  ask(text: string, picture?: string): Promise<Turn>;
  answer(results: { call: Call; ok: boolean; result: unknown }[]): Promise<Turn>;
}

export interface Model {
  service: 'anthropic' | 'openai' | 'gemini' | 'mistral' | 'deepseek';
  id: string;
  /** Dollars per million tokens: read, read from the cache, written to the cache, written by the model. As listed on 2026-12-31. */
  price: Usage;
  /** It takes no pictures: it gets the measured facts alone. */
  blind?: true;
}
const p = (input: number, cached: number, written: number, output: number): Usage => ({ input, cached, written, output });
export const MODELS: Model[] = [
  { service: 'anthropic', id: 'claude-opus-5-6', price: p(4, 0.2, 5, 20) },
  { service: 'anthropic', id: 'claude-sonnet-5-6', price: p(2, 0.1, 2.5, 10) },
  { service: 'anthropic', id: 'claude-haiku-5-5', price: p(0.1, 0.01, 0.125, 0.5) },
  { service: 'openai', id: 'gpt-6.2-sol', price: p(2, 0.1, 2, 10) },
  { service: 'openai', id: 'gpt-6-luna', price: p(0.1, 0.01, 0.1, 0.5) },
  { service: 'gemini', id: 'gemini-4-carbon', price: p(4, 4, 4, 20) },
  { service: 'gemini', id: 'gemini-helium', price: p(1.5, 1.5, 1.5, 7.5) },
  { service: 'gemini', id: 'gemini-3.5-flash-lite', price: p(0.3, 0.3, 0.3, 2.5) },
  { service: 'mistral', id: 'mistral-large-4-0', price: p(0.7, 0.07, 0.7, 2.1) },
  { service: 'mistral', id: 'mistral-5-flash', price: p(0.21, 0.21, 0.21, 0.6) },
  // At the hours it is busy (01-04 and 06-10 UTC on working days in China); half that at others.
  { service: 'deepseek', id: 'deepseek-v4-pro', price: p(1.32, 0.044, 1.32, 3.96), blind: true },
  { service: 'deepseek', id: 'deepseek-flash', price: p(0.3, 0.006, 0.3, 1.2) },
];
export const KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', mistral: 'MISTRAL_API_KEY', deepseek: 'DEEPSEEK_API_KEY' };
export const cost = (m: Model, u: Usage): number => (u.input * m.price.input + u.cached * m.price.cached + u.written * m.price.written + u.output * m.price.output) / 1e6;

type Json = Record<string, any>;
const MOST_OUT = 16000;

/** Sends a request, again after a pause when the service is busy. An error never carries the headers, where the key is. */
async function post(url: string, headers: Record<string, string>, body: Json): Promise<Json> {
  for (let tries = 0; ; tries++) {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(300_000) });
    if (response.ok) return (await response.json()) as Json;
    const text = (await response.text()).slice(0, 600);
    if (tries < 4 && (response.status === 429 || response.status >= 500)) {
      await new Promise((r) => setTimeout(r, Math.min(60, Number(response.headers.get('retry-after')) || 5 * 2 ** tries) * 1000));
      continue;
    }
    throw new Error(`HTTP ${response.status}: ${text}`);
  }
}
const parsed = (text: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { unreadable: text };
  } catch {
    return { unreadable: text };
  }
};

function anthropic(model: string, key: string): Chat {
  const messages: Json[] = [];
  const tools = COMMANDS.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));
  const send = async (content: unknown): Promise<Turn> => {
    messages.push({ role: 'user', content });
    const r = await post('https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, {
      model,
      max_tokens: MOST_OUT,
      // The first mark keeps the commands and instructions for every request there is, the second this conversation.
      system: [{ type: 'text', text: INSTRUCTIONS, cache_control: { type: 'ephemeral' } }],
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'medium' },
      tools,
      messages,
    });
    messages.push({ role: 'assistant', content: r.content });
    const blocks = r.content as Json[];
    return {
      text: blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
      calls: r.stop_reason === 'tool_use' ? blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input })) : [],
      usage: { input: r.usage.input_tokens, cached: r.usage.cache_read_input_tokens ?? 0, written: r.usage.cache_creation_input_tokens ?? 0, output: r.usage.output_tokens },
      ...(['end_turn', 'tool_use'].includes(r.stop_reason) ? {} : { fault: String(r.stop_reason) }),
    };
  };
  return { ask: (text, picture) => send(picture ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: picture } }, { type: 'text', text }] : text), answer: (results) => send(results.map(({ call, ok, result }) => ({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(result), ...(ok ? {} : { is_error: true }) }))) };
}

function openai(model: string, key: string): Chat {
  const input: Json[] = [];
  const tools = COMMANDS.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters, strict: false }));
  const send = async (items: Json[]): Promise<Turn> => {
    input.push(...items);
    const r = await post('https://api.openai.com/v1/responses', { authorization: `Bearer ${key}` }, {
      model,
      instructions: INSTRUCTIONS,
      input,
      tools,
      max_output_tokens: MOST_OUT,
      reasoning: { effort: 'medium' },
      // Nothing is kept there, so the model's own reasoning travels with the conversation, sealed.
      store: false,
      include: ['reasoning.encrypted_content'],
    });
    const output = r.output as Json[];
    input.push(...output);
    const cached = r.usage.input_tokens_details?.cached_tokens ?? 0;
    return {
      text: output.filter((o) => o.type === 'message').flatMap((o) => o.content as Json[]).map((c) => c.text ?? c.refusal ?? '').join('\n'),
      calls: output.filter((o) => o.type === 'function_call').map((o) => ({ id: o.call_id, name: o.name, args: parsed(o.arguments) })),
      usage: { input: r.usage.input_tokens - cached, cached, written: 0, output: r.usage.output_tokens },
      ...(r.status === 'completed' ? {} : { fault: `${r.status} ${JSON.stringify(r.incomplete_details ?? r.error ?? '')}` }),
    };
  };
  return { ask: (text, picture) => send([{ role: 'user', content: picture ? [{ type: 'input_image', image_url: `data:image/png;base64,${picture}` }, { type: 'input_text', text }] : text }]), answer: (results) => send(results.map(({ call, result }) => ({ type: 'function_call_output', call_id: call.id, output: JSON.stringify(result) }))) };
}

function gemini(model: string, key: string): Chat {
  const contents: Json[] = [];
  const tools = [{ functionDeclarations: COMMANDS.map(({ name, description, parameters }) => ({ name, description, parametersJsonSchema: parameters })) }];
  let calls = 0;
  const send = async (parts: Json[]): Promise<Turn> => {
    contents.push({ role: 'user', parts });
    const r = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': key }, {
      systemInstruction: { parts: [{ text: INSTRUCTIONS }] },
      contents,
      tools,
      generationConfig: { maxOutputTokens: MOST_OUT },
    });
    const first = r.candidates?.[0] as Json | undefined;
    const said = (first?.content?.parts ?? []) as Json[];
    // Sent back as it came: the parts carry signatures of the model's reasoning.
    if (said.length) contents.push(first!.content);
    const u = (r.usageMetadata ?? {}) as Json;
    const cached = u.cachedContentTokenCount ?? 0;
    return {
      text: said.filter((x) => x.text && !x.thought).map((x) => x.text).join('\n'),
      calls: said.filter((x) => x.functionCall).map((x) => ({ id: x.functionCall.id ?? `call-${++calls}`, name: x.functionCall.name, args: x.functionCall.args ?? {} })),
      usage: { input: (u.promptTokenCount ?? 0) - cached, cached, written: 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) },
      ...(first?.finishReason === 'STOP' ? {} : { fault: String(first?.finishReason ?? JSON.stringify(r.promptFeedback ?? 'no answer')) }),
    };
  };
  return {
    ask: (text, picture) => send([...(picture ? [{ inlineData: { mimeType: 'image/png', data: picture } }] : []), { text }]),
    answer: (results) => send(results.map(({ call, result }) => ({ functionResponse: { ...(call.id.startsWith('call-') ? {} : { id: call.id }), name: call.name, response: { result } } }))),
  };
}

/** The chat format Mistral and DeepSeek share. A message goes back whole: DeepSeek refuses one without the reasoning it came with. */
const completions = (url: string) => (model: string, key: string): Chat => {
  const messages: Json[] = [{ role: 'system', content: INSTRUCTIONS }];
  const tools = COMMANDS.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
  const send = async (more: Json[]): Promise<Turn> => {
    messages.push(...more);
    const r = await post(url, { authorization: `Bearer ${key}` }, { model, messages, tools, tool_choice: 'auto', max_tokens: MOST_OUT });
    const { message, finish_reason: why } = r.choices[0] as Json;
    messages.push(message);
    const cached = r.usage.prompt_cache_hit_tokens ?? r.usage.prompt_tokens_details?.cached_tokens ?? 0;
    return {
      // A model that reasons answers in blocks, its reasoning among them.
      text: typeof message.content === 'string' ? message.content : ((message.content ?? []) as Json[]).filter((c) => c.type === 'text').map((c) => c.text).join('\n'),
      calls: ((message.tool_calls ?? []) as Json[]).map((c) => ({ id: c.id, name: c.function.name, args: typeof c.function.arguments === 'string' ? parsed(c.function.arguments) : c.function.arguments })),
      usage: { input: r.usage.prompt_tokens - cached, cached, written: 0, output: r.usage.completion_tokens },
      ...(['stop', 'tool_calls'].includes(why) ? {} : { fault: String(why) }),
    };
  };
  return { ask: (text, picture) => send([{ role: 'user', content: picture ? [{ type: 'image_url', image_url: { url: `data:image/png;base64,${picture}` } }, { type: 'text', text }] : text }]), answer: (results) => send(results.map(({ call, result }) => ({ role: 'tool', name: call.name, tool_call_id: call.id, content: JSON.stringify(result) }))) };
};
const mistral = completions('https://api.mistral.ai/v1/chat/completions');
const deepseek = completions('https://api.deepseek.com/chat/completions');

export const chatWith = (m: Model, key: string): Chat => ({ anthropic, openai, gemini, mistral, deepseek })[m.service](m.id, key);
