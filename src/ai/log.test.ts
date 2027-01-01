import { expect, it } from 'vitest';
import { SentLog } from './log';

const PNG = `iVBORw0KGgo${'A'.repeat(40)}==`;

it('reports all that was sent to every service, each picture once', () => {
  const log = new SentLog();
  log.add('anthropic', 'm-1', JSON.stringify({ text: 'Make a slab\nof 2 mm', data: PNG }))({ status: 200, text: '' } as never);
  log.add('openai', 'm-2', JSON.stringify({ text: 'Again', url: `data:image/png;base64,${PNG}` }));
  expect(log.size).toBe(2);
  const html = log.report();
  expect(html).toContain('1. Anthropic · m-1');
  expect(html).toContain('2. OpenAI · m-2');
  expect(html).toContain('Make a slab\nof 2 mm');
  expect(html).toContain('Answered with status 200');
  expect(html).toContain('No answer');
  expect(html.split(PNG)).toHaveLength(2);
  expect(html.split('href="#picture-1"')).toHaveLength(3);
});

it('runs nothing that was in a request, and holds no key', () => {
  const log = new SentLog();
  const key = `sk-ant-${'Ab1_'.repeat(10)}`;
  log.add('mistral', 'm', JSON.stringify({ text: `<script>alert(1)</script><img src=x onerror=y> ${key}` }));
  const html = log.report();
  expect(html).not.toMatch(/<script|<img src=x/);
  expect(html).not.toContain(key);
});
