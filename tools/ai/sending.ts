// What the trial needs besides the app's own code: the prices of the models, and requests sent from here, where the app
// sends them from its native side.
import { MODELS } from '../../src/ai/providers';
import type { Model, Send, Service, Usage } from '../../src/ai/providers';

const p = (input: number, cached: number, written: number, output: number): Usage => ({ input, cached, written, output });
/** Dollars per million tokens: read, read from the cache, written to the cache, written by the model. As listed on 2026-12-31. */
const PRICES: Record<string, Usage> = {
  'claude-opus-5-6': p(4, 0.2, 5, 20),
  'claude-sonnet-5-6': p(2, 0.1, 2.5, 10),
  'claude-haiku-5-5': p(0.1, 0.01, 0.125, 0.5),
  'gpt-6.2-sol': p(2, 0.1, 2, 10),
  'gpt-6-luna': p(0.1, 0.01, 0.1, 0.5),
  'gemini-4-carbon': p(4, 4, 4, 20),
  'gemini-helium': p(1.5, 1.5, 1.5, 7.5),
  'gemini-3.5-flash-lite': p(0.3, 0.3, 0.3, 2.5),
  'mistral-large-4-0': p(0.7, 0.07, 0.7, 2.1),
  'mistral-5-flash': p(0.21, 0.21, 0.21, 0.6),
  // At the hours it is busy (01-04 and 06-10 UTC on working days in China); half that at others.
  'deepseek-v4-pro': p(1.32, 0.044, 1.32, 3.96),
  'deepseek-flash': p(0.3, 0.006, 0.3, 1.2),
};
/** The models of the app, and one that was tried and left out of it. */
export const TRIED: Model[] = [...MODELS, { service: 'gemini', id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite' }];

export const cost = (m: Model, u: Usage): number => {
  const price = PRICES[m.id];
  return (u.input * price.input + u.cached * price.cached + u.written * price.written + u.output * price.output) / 1e6;
};

export const KEYS: Record<Service, string> = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', mistral: 'MISTRAL_API_KEY', deepseek: 'DEEPSEEK_API_KEY' };

/** The addresses and headers of src-tauri/src/ai.rs, which is what the app sends with. */
export const sendWith = (key: string): Send => async (service, model, body) => {
  const [url, headers] = ({
    anthropic: ['https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }],
    openai: ['https://api.openai.com/v1/responses', { authorization: `Bearer ${key}` }],
    gemini: [`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': key }],
    mistral: ['https://api.mistral.ai/v1/chat/completions', { authorization: `Bearer ${key}` }],
    deepseek: ['https://api.deepseek.com/chat/completions', { authorization: `Bearer ${key}` }],
  } as const)[service];
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, signal: AbortSignal.timeout(300_000) });
  return { status: response.status, wait: Number(response.headers.get('retry-after')) || null, text: await response.text() };
};
