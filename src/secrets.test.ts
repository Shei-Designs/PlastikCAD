import { expect, it } from 'vitest';
import { clearDiagnostics, diagnosticsReport, noteDiagnostic } from './diagnostics';
import { holdsKey, withoutKeys } from './secrets';

// Put together here, so that no whole one stands in the repository.
const made = ['sk-ant-api03-', 'sk-proj-', 'sk-', 'AIza', 'AQ.'].map((start) => start + 'Ab1_'.repeat(10));

it('knows a key from ordinary words', () => {
  for (const key of made) {
    expect(holdsKey(`my key is ${key}, use it`), key).toBe(true);
    expect(withoutKeys(`my key is ${key}, use it`)).toBe('my key is [key], use it');
  }
  for (const text of ['A risk-free desk-organizer', 'task-management-board-for-the-wall', 'sk-8 connector', 'AIza']) expect(holdsKey(text), text).toBe(false);
});

it('a key never gets into the report a user may paste somewhere', () => {
  clearDiagnostics();
  for (const key of made) noteDiagnostic('error', `The request failed: bad key ${key}`);
  const report = diagnosticsReport([`note ${made[0]}`]);
  for (const key of made) expect(report).not.toContain(key);
  clearDiagnostics();
});
