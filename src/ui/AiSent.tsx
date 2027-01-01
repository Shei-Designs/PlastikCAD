// What was last sent to a service, word for word: the pictures as they were seen there, and the rest as text. The key is
// not among it, since it is put on by the native side and the page never has it.
import { useMemo } from 'react';
import { tr } from '../i18n';
import { lastSent, serviceName } from '../state/store';
import { Modal } from './Modal';

/** The body laid out to be read, with its pictures taken out of it. */
export function laidOut(body: string): { text: string; pictures: string[] } {
  const pictures: string[] = [];
  const text = JSON.stringify(
    JSON.parse(body),
    (_, value: unknown) => {
      if (typeof value !== 'string') return value;
      const data = /^(?:data:image\/png;base64,)?(iVBORw0KGgo[A-Za-z0-9+/=]+)$/.exec(value)?.[1];
      if (!data) return value;
      pictures.push(`data:image/png;base64,${data}`);
      return `[${tr('picture {n}', { n: pictures.length })}]`;
    },
    2,
  );
  // Line breaks inside a text are shown as such.
  return { text: text.replace(/\\n/g, '\n').replace(/\\"/g, '"'), pictures };
}

export function AiSent({ open, onClose }: { open: boolean; onClose: () => void }) {
  const sent = open ? lastSent() : null;
  const shown = useMemo(() => sent && laidOut(sent.body), [sent]);
  return (
    <Modal open={open} onClose={onClose} className="ask ai-sent" label={tr('What was sent')}>
      <div className="ask-body">
        <h2>{tr('What was sent')}</h2>
        <p>{sent ? tr('The last message to {service}, word for word. It holds the whole conversation of that request, and not your key.', { service: serviceName(sent.service) }) : tr('Nothing has been sent since the app started.')}</p>
        {shown?.pictures.map((src, i) => <img key={i} src={src} alt={tr('picture {n}', { n: i + 1 })} />)}
        {shown && <pre tabIndex={0}>{shown.text}</pre>}
        <div className="ask-buttons">
          <button type="button" className="primary" onClick={onClose}>
            {tr('Close')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
