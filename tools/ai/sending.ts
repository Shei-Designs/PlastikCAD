// What the trial needs besides the app's own code: requests sent from here, where the app
// sends them from its native side.
import { MODELS } from '../../src/ai/providers';
import type { Model, Send, Service } from '../../src/ai/providers';

/** The models of the app, and one that was tried and left out of it. */
export const TRIED: Model[] = [...MODELS, { service: 'gemini', id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite' }];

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
