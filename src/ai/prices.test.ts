import { expect, it } from 'vitest';
import { cost } from './prices';
import { MODELS } from './providers';

it('has a price for every model of the app', () => {
  for (const m of MODELS) expect(cost(m, { input: 1e6, cached: 0, written: 0, output: 0 }), m.id).toBeGreaterThan(0);
});

it('charges each kind of token at its own price', () => {
  const sonnet = MODELS.find((m) => m.id === 'claude-sonnet-5-6')!;
  expect(cost(sonnet, { input: 1e6, cached: 1e6, written: 1e6, output: 1e6 })).toBeCloseTo(2 + 0.1 + 2.5 + 10, 9);
});

it('charges less for what is read from the cache, at every service', () => {
  for (const m of MODELS) expect(cost(m, { input: 0, cached: 1e6, written: 0, output: 0 }), m.id).toBeLessThan(cost(m, { input: 1e6, cached: 0, written: 0, output: 0 }) / 5);
});
