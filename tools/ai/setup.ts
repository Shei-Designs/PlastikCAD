import { readFileSync } from 'node:fs';
import { initKernel } from '../../src/geometry/kernel';

// The parts are described in the language of the machine, as in the app: a trial in two languages would measure that instead.
if (!navigator.language.startsWith('en')) throw new Error('Run this in English: LC_ALL=en_US.UTF-8');

/** The kernel, and the built-in fonts, which the app fetches by address and which here are files. */
export async function ready(): Promise<void> {
  await initKernel();
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    if (typeof url === 'string' && url.startsWith('/')) {
      const path = url.replace(/^\/@fs/, '').replace(/\?.*$/, '');
      return Promise.resolve(new Response(readFileSync(path.startsWith(process.cwd()) || url.startsWith('/@fs') ? path : `${process.cwd()}${path}`)));
    }
    return real(url, init);
  }) as typeof fetch;
}
