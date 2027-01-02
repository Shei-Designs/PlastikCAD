// What a request costs, by the prices the services list. They change: what is shown is said to be about right, and the bill is
// the service's.
import type { Model, Usage } from './providers';

const p = (input: number, cached: number, written: number, output: number): Usage => ({ input, cached, written, output });
/** Dollars per million tokens: read, read from the cache, written to the cache, written by the model. As listed on 2027-01-01. */
const PRICES: Record<string, Usage> = {
  'claude-opus-5-6': p(4, 0.2, 5, 20),
  'claude-sonnet-5-6': p(2, 0.1, 2.5, 10),
  'claude-haiku-5-5': p(0.1, 0.01, 0.125, 0.5),
  'gpt-6.2-sol': p(2, 0.1, 2, 10),
  'gpt-6-luna': p(0.1, 0.01, 0.1, 0.5),
  // From 2027-01-12 what Gemini 4 models write to the cache costs a quarter more than what they read.
  'gemini-4-carbon': p(4, 0.2, 4, 20),
  'gemini-helium': p(1.5, 0.075, 1.5, 7.5),
  'gemini-3.5-flash-lite': p(0.3, 0.3, 0.3, 2.5),
  'mistral-large-4-0': p(0.7, 0.07, 0.7, 2.1),
  'mistral-5-flash': p(0.21, 0.025, 0.21, 0.6),
  // At the hours it is busy (01-04 and 06-10 UTC on working days in China); half that at others.
  'deepseek-v4-pro': p(1.32, 0.044, 1.32, 3.96),
  'deepseek-flash': p(0.3, 0.006, 0.3, 1.2),
};

/** Dollars for the tokens of a request. */
export const cost = (m: Model, u: Usage): number => {
  if (m.service === 'ollama') return 0;
  const price = PRICES[m.id];
  return (u.input * price.input + u.cached * price.cached + u.written * price.written + u.output * price.output) / 1e6;
};
