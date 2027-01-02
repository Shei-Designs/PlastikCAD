// The assistant's settings: the services it can be connected to, each with a link to what it says it does
// with what it is sent, and what the app shares and keeps. A key is typed here and handed on; it is never shown again, only whether there is one.
import { useEffect, useState } from 'react';
import { KEYED } from '../ai/providers';
import type { Service } from '../ai/providers';
import { APP_NAME } from '../appInfo';
import { asError } from '../errors';
import { plural, tr } from '../i18n';
import { hasChats } from '../state/chats';
import { checkKeys, clearChats, removeKey, sentLog, setKey, setLocalContext, spentSoFar, useEditor } from '../state/store';
import { assistant, confirm, saveAs } from '../platform';
import { dollars } from './dollars';
import { ChevronIcon } from './icons';
import { Modal } from './Modal';

/** How much context a local model can be given, in thousands of tokens. The instructions alone take about 7. */
const CONTEXTS = [16, 32, 64, 128, 256];

interface Note {
  /** The service it is about, or what is below them. */
  at: Service | 'data';
  text: string;
  wrong?: boolean;
}

export function AiSettings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const keys = useEditor((s) => s.ai?.keys);
  const local = useEditor((s) => s.ai?.local);
  const context = useEditor((s) => s.prefs.ai.context);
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
    // Ollama may have been started meanwhile.
    if (open) void checkKeys();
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
        <p className="ai-about">{tr('API keys are stored encrypted in your system keychain.')}</p>
        <ul className="ai-rows">
          {KEYED.map(({ id, name }) => (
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
        <h3>{tr('Local models')}</h3>
        <ul className="ai-rows">
          <li aria-label="Ollama">
            <div>
              <strong>Ollama</strong>
              <p>
                {local ? plural(local.length, '{n} model that can use tools. It runs on this computer.', '{n} models that can use tools. They run on this computer.') : tr('Not running on this computer.')}
                {!local && (
                  <button type="button" role="link" className="ai-link" title={tr('Opens the download page of Ollama.')} onClick={() => void attempt('ollama', async () => (await assistant().openOllama(), null))}>
                    {tr('Get Ollama')}
                  </button>
                )}
              </p>
            </div>
            {local && local.length > 0 && (
              <label className="ai-context-size" title={tr('Sets how much of a chat and design a local model takes in. More needs more memory.')}>
                <span>{tr('Context')}</span>
                <span className="chip select">
                  <select value={context ?? 0} onChange={(e) => setLocalContext(Number(e.target.value) || null)}>
                    <option value={0}>{tr('Automatic')}</option>
                    {CONTEXTS.map((k) => (
                      <option key={k} value={k * 1024}>
                        {k}K
                      </option>
                    ))}
                  </select>
                  <ChevronIcon />
                </span>
              </label>
            )}
            {said('ollama')}
          </li>
        </ul>
        <h3>{tr('Your data')}</h3>
        <p className="ai-about">{tr('The assistant feature shares your chat text and project data with the selected provider API for processing.')}</p>
        <ul className="ai-rows">
          <li>
            <div>
              <strong>{tr('AI log')}</strong>
              <p>{tr('A report of all data sent to provider APIs since the app started.')}</p>
            </div>
            <button type="button" className="chip" disabled={!sentLog.size} title={tr('Saves a report of everything sent, word for word.')} onClick={exportLog}>
              {tr('Export…')}
            </button>
          </li>
          <li>
            <div>
              <strong>{tr('Chat history')}</strong>
              <p>{tr('Locally stored chat transcripts from previous sessions.')}</p>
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
