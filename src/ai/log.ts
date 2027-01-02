// Everything sent to the services since the app started, word for word, for the user to save as a report. It is kept in
// memory alone. The key is not among it: the native side puts that on, and the page never has it.
import { APP_NAME } from '../appInfo';
import { tr } from '../i18n';
import { withoutKeys } from '../secrets';
import type { Answer, Service } from './providers';
import { SERVICES } from './providers';

interface Sent {
  at: number;
  service: Service;
  model: string;
  /** The body, with a mark where each picture was. */
  body: string;
  /** What came of it. */
  outcome: string;
}

const PICTURE = /(?:data:image\/png;base64,)?(iVBORw0KGgo[A-Za-z0-9+/=]+)/g;
/** Stands where a picture was, with its number: characters no text has a use for. */
const MARK = /\uE000(\d+)\uE001/g;

export class SentLog {
  private sent: Sent[] = [];
  /** Each picture once, with its number: every request of a chat sends those before it again. */
  private pictures = new Map<string, number>();

  get size(): number {
    return this.sent.length;
  }

  /** Notes what is about to be sent, and gives what to call with what came of it. */
  add(service: Service, model: string, body: string, at = Date.now()): (answer: Answer | null) => void {
    const text = body.replace(PICTURE, (_, data: string) => {
      const n = this.pictures.get(data) ?? this.pictures.size + 1;
      // A copy: a piece of the body would keep all of it in memory.
      if (n > this.pictures.size) this.pictures.set(new TextDecoder().decode(new TextEncoder().encode(data)), n);
      return `\uE000${n}\uE001`;
    });
    const entry: Sent = { at, service, model, body: withoutKeys(text), outcome: tr('No answer') };
    this.sent.push(entry);
    return (answer) => {
      if (answer?.status) entry.outcome = tr('Answered with status {status}', { status: answer.status });
    };
  }

  /** The whole of it as a page that stands on its own: nothing in it is run or loaded from elsewhere. */
  report(now = Date.now()): string {
    const shown = new Set<string>();
    const all = [...this.pictures.keys()];
    const time = (at: number): string => new Date(at).toLocaleString();
    const title = tr('{app} AI log', { app: APP_NAME });
    const counts = SERVICES.map(({ id, name }) => ({ name, n: this.sent.filter((s) => s.service === id).length })).filter((s) => s.n);
    const entries = this.sent.map((s, i) => {
      const first: string[] = [];
      const text = safe(laidOut(s.body)).replace(MARK, (_, n: string) => {
        if (!all[Number(n) - 1]) return '';
        if (!shown.has(n)) first.push(n);
        shown.add(n);
        return `<a href="#picture-${n}">[${safe(tr('picture {n}', { n }))}]</a>`;
      });
      const figures = first.map((n) => `<figure id="picture-${n}"><img src="data:image/png;base64,${all[Number(n) - 1]}" alt=""><figcaption>${safe(tr('picture {n}', { n }))}</figcaption></figure>`).join('');
      const service = SERVICES.find((x) => x.id === s.service)!.name;
      return `<section><h2>${i + 1}. ${safe(service)} · ${safe(s.model)}</h2><p>${safe(time(s.at))} · ${safe(s.outcome)}</p>${figures}<pre>${text}</pre></section>`;
    });
    return `<!doctype html>
<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${safe(title)}</title>
<style>body{max-width:900px;margin:32px auto;padding:0 16px;font:15px/1.5 system-ui,sans-serif;color:#1b2322;background:#fff}h1{font-size:24px}h2{margin:0;font-size:16px}section{margin-top:24px;padding-top:16px;border-top:1px solid #d5dcda}p{margin:4px 0;color:#55615f}pre{padding:12px;border-radius:8px;background:#f1f4f3;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}figure{display:inline-block;margin:8px 8px 0 0}img{max-width:280px;border:1px solid #d5dcda;border-radius:6px}figcaption{font-size:12px;color:#55615f}</style></head>
<body><h1>${safe(title)}</h1><p>${safe(tr('Everything sent to AI providers since the app started, word for word. API keys are left out.'))}</p><p>${safe(tr('Saved {time}', { time: time(now) }))}</p><ul>${counts.map((c) => `<li>${safe(`${c.name}: ${c.n}`)}</li>`).join('')}</ul>
${entries.join('\n')}</body></html>
`;
  }
}

const safe = (text: string): string => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** A body laid out to be read, with the line breaks inside its texts shown as such. */
function laidOut(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2).replace(/\\n/g, '\n').replace(/\\"/g, '"');
  } catch {
    return body;
  }
}
