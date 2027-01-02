// The assistant's settings: the services it can be connected to, each with a link to what it says it does
// with what it is sent, and what the app shares and keeps. A key is typed here and handed on; it is never shown again, only whether there is one.
import { useEffect, useState } from 'react';
import { SERVICES } from '../ai/providers';
import type { Service } from '../ai/providers';
import { APP_NAME } from '../appInfo';
import { asError } from '../errors';
import { tr } from '../i18n';
import { hasChats } from '../state/chats';
import { clearChats, removeKey, sentLog, setKey, spentSoFar, useEditor } from '../state/store';
import { assistant, confirm, saveAs } from '../platform';
import { dollars } from './dollars';
import { Modal } from './Modal';

interface Note {
  /** The service it is about, or what is below them. */
  at: Service | 'data';
  text: string;
  wrong?: boolean;
}

export function AiSettings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const keys = useEditor((s) => s.ai?.keys);
  // While a request is under way or a preview waits, the chat on show stays.
  const idle = useEditor((s) => s.ai?.phase === 'idle');
  /** The service a key is being typed for. */
  const [adding, setAdding] = useState<Service | null>(null);
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState<Note | null>(null);
  // What was typed is not left lying in a closed box.
  useEffect(() => {
    setAdding(null);
    setTyped('');
    setNote(null);
  }, [open]);

  const attempt = async (at: Note['at'], what: () => Promise<string | null>): Promise<void> => {
    try {
      const text = await what();
      setNote(text ? { at, text } : null);
    } catch (e) {
      setNote({ at, text: asError(e).message, wrong: true });
    }
  };
  const begin = (service: Service | null): void => {
    setAdding(service);
    setTyped('');
    setNote(null);
  };
  const save = (service: Service): void => {
    const key = typed.trim();
    if (!key) return;
    if (/[^\x21-\x7e]/.test(key)) return setNote({ at: service, text: tr('This is not a key: it has spaces or accents in it.'), wrong: true });
    void attempt(service, async () => {
      const kept = await setKey(service, key);
      begin(null);
      return kept ? tr('Key saved in the system keychain.') : tr('No keychain here: the key lasts until the app closes.');
    });
  };
  const remove = (service: Service): void =>
    void attempt(service, async () => {
      await removeKey(service);
      return tr('Key removed.');
    });
  const exportLog = (): void =>
    void attempt('data', async () => {
      // The Swedish way of writing a date is year-month-day, here in the user's own time zone.
      const name = `plastikcad-ai-log-${new Date().toLocaleDateString('sv')}.html`;
      const saved = await saveAs(name, [{ name: 'HTML', extensions: ['html'] }], new TextEncoder().encode(sentLog.report()), 'text/html');
      return saved && tr('Saved {name}.', { name: saved.name });
    });
  const clear = (): void =>
    void attempt('data', async () => {
      if (!(await confirm(tr('Delete all chats, about every design?'), { title: APP_NAME, okLabel: tr('Delete'), cancelLabel: tr('Cancel') }))) return null;
      clearChats();
      return tr('Chat history cleared.');
    });

  const said = (at: Note['at']) =>
    note?.at === at && (
      <p className={note.wrong ? 'ai-wrong' : 'ai-kept'} role="status">
        {note.text}
      </p>
    );

  return (
    <Modal open={open} onClose={onClose} className="ask ai-settings" label={tr('Assistant settings')}>
      <div className="ask-body">
        {/* The focus starts here: on the first link it would look like that one was picked. */}
        <h2 data-start tabIndex={-1}>
          {tr('Assistant settings')}
        </h2>
        <h3>{tr('Providers')}</h3>
        <ul className="ai-rows">
          {SERVICES.map(({ id, name }) => (
            <li key={id} aria-label={name}>
              <div>
                <strong>{name}</strong>
                <button type="button" role="link" className="ai-link" title={tr('Opens the data policy of {service}.', { service: name })} onClick={() => void attempt(id, async () => (await assistant().openPolicy(id), null))}>
                  {tr('Data policy')}
                </button>
              </div>
              {keys?.includes(id) ? (
                <button type="button" className="chip danger" title={tr('Deletes the key of {service} from this computer.', { service: name })} onClick={() => remove(id)}>
                  {tr('Remove key')}
                </button>
              ) : (
                adding !== id && (
                  <button type="button" className="chip" onClick={() => begin(id)}>
                    {tr('Add key')}
                  </button>
                )
              )}
              {adding === id && (
                <form
                  className="ask-name"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save(id);
                  }}
                >
                  <input className="text-input" type="password" autoFocus value={typed} aria-label={tr('API key for {service}', { service: name })} placeholder={tr('API key')} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
                  <button type="submit" className="chip" disabled={!typed.trim()}>
                    {tr('Save')}
                  </button>
                  <button type="button" className="chip" onClick={() => begin(null)}>
                    {tr('Cancel')}
                  </button>
                </form>
              )}
              {said(id)}
            </li>
          ))}
        </ul>
        <h3>{tr('Your data')}</h3>
        <ul className="ai-rows">
          <li>
            <div>
              <strong>{tr('Shared with the provider')}</strong>
              <p>{tr('Your chat, with a description and pictures of the objects selected, or of the whole design.')}</p>
            </div>
          </li>
          <li>
            <div>
              <strong>{tr('API keys')}</strong>
              <p>{tr('Kept in the system keychain, and sent to their own provider only.')}</p>
            </div>
          </li>
          <li>
            <div>
              <strong>{tr('AI log')}</strong>
              <p>{sentLog.size ? tr('Everything sent to providers since the app started.') : tr('Nothing has been sent since the app started.')}</p>
            </div>
            <button type="button" className="chip" disabled={!sentLog.size} title={tr('Saves a report of everything sent, word for word.')} onClick={exportLog}>
              {tr('Export…')}
            </button>
          </li>
          <li>
            <div>
              <strong>{tr('Chat history')}</strong>
              <p>{tr('Kept on this computer only.')}</p>
            </div>
            <button type="button" className="chip danger" title={tr('Deletes every chat, about all designs.')} disabled={!idle || !hasChats()} onClick={clear}>
              {tr('Clear')}
            </button>
          </li>
        </ul>
        {said('data')}
        <div className="ask-buttons">
          {spentSoFar() > 0 && <p>{tr('Spent since the app started: {amount}', { amount: dollars(spentSoFar()) })}</p>}
          <button type="button" className="primary" onClick={onClose}>
            {tr('Close')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
