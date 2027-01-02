// One conversation with commands, in the request format of each service. Plain requests on purpose: the app sends them
// from its native side, which alone holds the key, and none of the services' own libraries runs there.
import { COMMANDS, INSTRUCTIONS } from './commands';
import type { Command } from './commands';
import { ROBOT_COMMANDS, ROBOT_INSTRUCTIONS } from './robotCommands';
import type { Call } from './types';

export type Service = 'anthropic' | 'openai' | 'gemini' | 'mistral' | 'deepseek' | 'ollama';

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
/** What goes back for a command; `picture` is a PNG in base64. */
export interface Result {
  call: Call;
  ok: boolean;
  result: unknown;
  picture?: string;
}
export interface Chat {
  /** `picture` is a PNG in base64. */
  ask(text: string, picture?: string): Promise<Turn>;
  answer(results: Result[]): Promise<Turn>;
  /** How much has been said so far, and back to where that much was: for a request that came to nothing. */
  mark(): number;
  cut(mark: number): void;
}

export interface Model {
  service: Service;
  id: string;
  /** As the service calls it. */
  name: string;
  /** It takes no pictures: it gets the measured facts alone. */
  blind?: true;
  /** How many tokens a local model is run with: what goes past that would be dropped without a word. */
  context?: number;
}
/** The models on offer, by service, each tried with tools/ai. The first of a service is the one to start with. */
export const MODELS: Model[] = [
  { service: 'anthropic', id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' },
  { service: 'anthropic', id: 'claude-opus-5-6', name: 'Claude Opus 5.6' },
  { service: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
  { service: 'openai', id: 'gpt-6-luna', name: 'GPT-6 Luna' },
  { service: 'openai', id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
  { service: 'gemini', id: 'gemini-helium', name: 'Gemini Helium' },
  { service: 'gemini', id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
  { service: 'mistral', id: 'mistral-5-flash', name: 'Mistral 5 Flash' },
  { service: 'mistral', id: 'mistral-large-4-0', name: 'Mistral Large 4' },
  { service: 'deepseek', id: 'deepseek-flash', name: 'DeepSeek Flash' },
  { service: 'deepseek', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', blind: true },
];
export const SERVICES: { id: Service; name: string }[] = [
  { id: 'anthropic', name: 'Anthropic' },
  { id: 'openai', name: 'OpenAI' },
  { id: 'gemini', name: 'Google' },
  { id: 'mistral', name: 'Mistral' },
  { id: 'deepseek', name: 'DeepSeek' },
  { id: 'ollama', name: 'Ollama' },
];
/** Those one has an account and a key at; Ollama runs on the user's own computer, with the models put there. */
export const KEYED = SERVICES.filter((s) => s.id !== 'ollama');

/** What a service answered: the status of the response (0 when none came), how long it asks to be left alone, in seconds, and its text. */
export interface Answer {
  status: number;
  wait: number | null;
  text: string;
}
/** Sends a body to a service, for a model of it. Where that is and with what key is the sender's business. */
export type Send = (service: Service, model: string, body: string) => Promise<Answer>;

/** A request a service did not take. Its text is the service's own; `reason` is what the app makes of it. */
export class Refused extends Error {
  constructor(
    readonly reason: 'key' | 'credit' | 'model' | 'busy' | 'down' | 'network' | 'other',
    message: string,
  ) {
    super(message);
    this.name = 'Refused';
  }
}

/** What is wrong with a request that was not answered: the services agree on the status codes, more or less, and say the rest in words. */
export function reasonOf({ status, text }: Pick<Answer, 'status' | 'text'>): Refused['reason'] {
  if (status === 0) return 'network';
  if (status === 402 || /insufficient[_ ](quota|balance|credit|funds)|credit balance|billing[_ ](hard[_ ]limit|not[_ ]active)|exceeded your current quota/i.test(text)) return 'credit';
  if (status === 401 || status === 403 || /api[_ ]key[_ ](not valid|invalid)|invalid[_ ]api[_ ]key/i.test(text)) return 'key';
  if (status === 404) return 'model';
  if (status === 429) return 'busy';
  return status >= 500 ? 'down' : 'other';
}

type Json = Record<string, any>;
const MOST_OUT = 16000;

const TRIES = 5;

/** Sends a request, again after a pause when the service is busy. */
async function post(send: Send, service: Service, model: string, body: Json): Promise<Json> {
  for (let tries = 1; ; tries++) {
    const answer = await send(service, model, JSON.stringify(body));
    if (answer.status >= 200 && answer.status < 300) {
      try {
        return JSON.parse(answer.text) as Json;
      } catch {
        throw new Refused('other', 'The answer could not be read.');
      }
    }
    const reason = reasonOf(answer);
    // What goes wrong on this computer (too little memory, say) is no better in a moment.
    if (service !== 'ollama' && tries < TRIES && (reason === 'busy' || reason === 'down')) {
      await new Promise((r) => setTimeout(r, Math.min(60, answer.wait || 5 * 2 ** (tries - 1)) * 1000));
      continue;
    }
    throw new Refused(reason, `HTTP ${answer.status}: ${answer.text.slice(0, 600)}`);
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

/** The commands for a model: one that takes no pictures has no use for a look. */
/** What a model is given to work with: of designs, or of robots. */
interface Kit {
  commands: Command[];
  instructions: string;
}
const DESIGNS: Kit = { commands: COMMANDS, instructions: INSTRUCTIONS };
const ROBOTS: Kit = { commands: ROBOT_COMMANDS, instructions: ROBOT_INSTRUCTIONS };
const commandsFor = (kit: Kit, blind: boolean) => kit.commands.filter((c) => !blind || c.name !== 'view');

/** The taking back of what was said, for a conversation kept as a list. */
const takenBack = (said: Json[]) => ({ mark: () => said.length, cut: (mark: number) => void (said.length = mark) });

function anthropic(kit: Kit, model: string, out: Send): Chat {
  const messages: Json[] = [];
  const tools = kit.commands.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));
  const send = async (content: unknown): Promise<Turn> => {
    messages.push({ role: 'user', content });
    const r = await post(out, 'anthropic', model, {
      model,
      max_tokens: MOST_OUT,
      // The first mark keeps the commands and instructions for every request there is, the second this conversation.
      system: [{ type: 'text', text: kit.instructions, cache_control: { type: 'ephemeral' } }],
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
  return { ...takenBack(messages), ask: (text, picture) => send(picture ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: picture } }, { type: 'text', text }] : text), answer: (results) => send(results.map(({ call, ok, result, picture }) => ({ type: 'tool_result', tool_use_id: call.id, content: picture ? [{ type: 'text', text: JSON.stringify(result) }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: picture } }] : JSON.stringify(result), ...(ok ? {} : { is_error: true }) }))) };
}

function openai(kit: Kit, model: string, out: Send): Chat {
  const input: Json[] = [];
  const tools = kit.commands.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters, strict: false }));
  const send = async (items: Json[]): Promise<Turn> => {
    input.push(...items);
    const r = await post(out, 'openai', model, {
      model,
      instructions: kit.instructions,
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
  return { ...takenBack(input), ask: (text, picture) => send([{ role: 'user', content: picture ? [{ type: 'input_image', image_url: `data:image/png;base64,${picture}` }, { type: 'input_text', text }] : text }]), answer: (results) => send(results.map(({ call, result, picture }) => ({ type: 'function_call_output', call_id: call.id, output: picture ? [{ type: 'input_text', text: JSON.stringify(result) }, { type: 'input_image', image_url: `data:image/png;base64,${picture}` }] : JSON.stringify(result) }))) };
}

function gemini(kit: Kit, model: string, out: Send): Chat {
  const contents: Json[] = [];
  const tools = [{ functionDeclarations: kit.commands.map(({ name, description, parameters }) => ({ name, description, parametersJsonSchema: parameters })) }];
  let calls = 0;
  const send = async (parts: Json[]): Promise<Turn> => {
    contents.push({ role: 'user', parts });
    const r = await post(out, 'gemini', model, {
      systemInstruction: { parts: [{ text: kit.instructions }] },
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
    ...takenBack(contents),
    ask: (text, picture) => send([...(picture ? [{ inlineData: { mimeType: 'image/png', data: picture } }] : []), { text }]),
    answer: (results) => send(results.map(({ call, result, picture }) => ({ functionResponse: { ...(call.id.startsWith('call-') ? {} : { id: call.id }), name: call.name, response: { result }, ...(picture ? { parts: [{ inlineData: { mimeType: 'image/png', data: picture } }] } : {}) } }))),
  };
}

/** The chat format Mistral and DeepSeek share. A message goes back whole: DeepSeek refuses one without the reasoning it came with. */
const completions = (service: 'mistral' | 'deepseek') => (kit: Kit, model: string, out: Send, blind: boolean): Chat => {
  const messages: Json[] = [{ role: 'system', content: kit.instructions }];
  const tools = commandsFor(kit, blind).map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
  const send = async (more: Json[]): Promise<Turn> => {
    messages.push(...more);
    const r = await post(out, service, model, { model, messages, tools, tool_choice: 'auto', max_tokens: MOST_OUT });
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
  return { ...takenBack(messages), ask: (text, picture) => send([{ role: 'user', content: picture ? [{ type: 'image_url', image_url: { url: `data:image/png;base64,${picture}` } }, { type: 'text', text }] : text }]), answer: (results) => send(results.map(({ call, result, picture }) => ({ role: 'tool', name: call.name, tool_call_id: call.id, content: picture ? [{ type: 'text', text: JSON.stringify(result) }, { type: 'image_url', image_url: { url: `data:image/png;base64,${picture}` } }] : JSON.stringify(result) }))) };
};

/** What a local model is run with where nothing says otherwise. Ollama's own default is 4096, less than the instructions alone. */
export const LOCAL_CONTEXT = 32768;

/** Ollama's own format, and not the one it shares with others: only this one says how much context a model is run with. */
function ollama(kit: Kit, model: string, out: Send, blind: boolean, context = LOCAL_CONTEXT): Chat {
  const messages: Json[] = [{ role: 'system', content: kit.instructions }];
  const tools = commandsFor(kit, blind).map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
  let calls = 0;
  const send = async (more: Json[]): Promise<Turn> => {
    messages.push(...more);
    const r = await post(out, 'ollama', model, { model, messages, tools, stream: false, keep_alive: '15m', options: { num_ctx: context, num_predict: Math.min(MOST_OUT, context / 2) } });
    const message = r.message as Json;
    messages.push(message);
    const input = r.prompt_eval_count ?? 0;
    const output = r.eval_count ?? 0;
    return {
      text: message.content ?? '',
      calls: ((message.tool_calls ?? []) as Json[]).map((c) => ({ id: c.id ?? `call-${++calls}`, name: c.function.name, args: typeof c.function.arguments === 'string' ? parsed(c.function.arguments) : (c.function.arguments ?? {}) })),
      usage: { input, cached: 0, written: 0, output },
      // Out of room it drops what was said first, the instructions' neighbours, and goes on: nothing it then says can be relied on.
      ...(input + output >= context ? { fault: 'context' } : (r.done_reason ?? 'stop') === 'stop' ? {} : { fault: String(r.done_reason) }),
    };
  };
  return {
    ...takenBack(messages),
    ask: (text, picture) => send([{ role: 'user', content: text, ...(picture ? { images: [picture] } : {}) }]),
    // A result has no room for a picture in every model's template; a message of the user's has.
    answer: (results) => {
      const pictures = results.flatMap((r) => r.picture ?? []);
      return send([...results.map(({ call, result }) => ({ role: 'tool', tool_name: call.name, ...(call.id.startsWith('call-') ? {} : { tool_call_id: call.id }), content: JSON.stringify(result) })), ...(pictures.length ? [{ role: 'user', content: 'The picture asked for.', images: pictures }] : [])]);
    },
  };
}
const FORMATS: Record<Service, (kit: Kit, model: string, out: Send, blind: boolean, context?: number) => Chat> = { anthropic, openai, gemini, mistral: completions('mistral'), deepseek: completions('deepseek'), ollama };

/** A chat with a model, which is given the commands for designs, or those for robots. */
export const chatWith = (m: Model, send: Send, robots = false): Chat => FORMATS[m.service](robots ? ROBOTS : DESIGNS, m.id, send, Boolean(m.blind), m.context);
