import { readFileSync } from 'node:fs';
import { initKernel } from '../../src/geometry/kernel';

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
