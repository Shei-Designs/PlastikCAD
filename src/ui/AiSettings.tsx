// The assistant's settings: the services it can be connected to, what becomes of what it is sent, and the key to the user's own account there. The key is
// typed here and handed on; it is never shown again, only whether there is one.
import { useEffect, useId, useState } from 'react';
import { SERVICES } from '../ai/providers';
import type { Service } from '../ai/providers';
import { APP_NAME } from '../appInfo';
import { asError } from '../errors';
import { tr } from '../i18n';
import { hasChats } from '../state/chats';
import { chosenModel, clearChats, removeKey, serviceName, setKey, useEditor, spentSoFar } from '../state/store';
import { assistant, confirm } from '../platform';
import { AiSent } from './AiSent';
import { dollars } from './dollars';
import { ChevronIcon } from './icons';
import { Modal } from './Modal';

/**
 * What each service says it does with what it is sent, read in its own terms on 2027-01-01 (see PRIVACY.md). Terms
 * change: the button beside it opens them.
 */
const TERMS: Record<Service, string> = {
  anthropic: tr('By default Anthropic does not train on it and deletes it within 30 days.'),
  openai: tr('By default OpenAI does not train on it and keeps it for up to 30 days.'),
  gemini: tr('On the free tier Google may train on it and have people read it, outside the EEA, Switzerland and the UK. On the paid tier it does not train on it.'),
  mistral: tr('Mistral may train on it, depending on your plan and the settings of your account.'),
  deepseek: tr('DeepSeek stores it in China and may train on it.'),
};

export function AiSettings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ai = useEditor((s) => s.prefs.ai);
  const keys = useEditor((s) => s.ai?.keys);
  // Whose key is looked at, which changes nothing about the chat.
  const [at, setAt] = useState<Service>(ai.service);
  const there = keys?.includes(at);
  const [typed, setTyped] = useState('');
  const [sent, setSent] = useState(false);
  // While a request is under way or a preview waits, the chat on show stays.
  const idle = useEditor((s) => s.ai?.phase === 'idle');
  const [note, setNote] = useState<{ text: string; wrong?: boolean } | null>(null);
  const id = useId();
  const model = chosenModel(ai, at);
  const service = serviceName(at);
  // What was typed for one service is not for another, and is not left lying in a closed box.
  useEffect(() => {
    setTyped('');
    setNote(null);
  }, [at, open]);
  useEffect(() => {
    if (open) setAt(ai.service);
    // Only as it opens: a key that is added may change what the chat is with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const change = async (what: () => Promise<{ text: string } | null>): Promise<void> => {
    try {
      const said = await what();
      setTyped('');
      setNote(said);
    } catch (e) {
      setNote({ text: asError(e).message, wrong: true });
    }
  };
  const save = (): void => {
    const key = typed.trim();
    if (!key) return;
    if (/[^\x21-\x7e]/.test(key)) return setNote({ text: tr('This is not a key: it has spaces or accents in it.'), wrong: true });
    void change(async () => ({ text: (await setKey(at, key)) ? tr('Key saved in the system keychain.') : tr('No keychain here: the key lasts until the app closes.') }));
  };

  const clear = async (): Promise<void> => {
    if (!(await confirm(tr('Delete all chats, about every design?'), { title: APP_NAME, okLabel: tr('Delete'), cancelLabel: tr('Cancel') }))) return;
    clearChats();
    setNote({ text: tr('Chat history cleared.') });
  };

  const visit = (page: 'keys' | 'privacy') => (): void =>
    void assistant()
      .openPage(at, page)
      .catch((e: unknown) => setNote({ text: asError(e).message, wrong: true }));

  return (
    <Modal open={open} onClose={onClose} className="ask ai-settings" label={tr('Assistant settings')}>
      <form
        className="ask-body"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <h2>{tr('Assistant settings')}</h2>
        <div className="field inline">
          <label htmlFor={`${id}-s`}>{tr('Provider')}</label>
          <span className="chip select wide">
            <select id={`${id}-s`} value={at} onChange={(e) => setAt(e.target.value as Service)}>
              {SERVICES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <ChevronIcon />
          </span>
        </div>
        <label className="ask-field">
          <span>{tr('API key for {service}', { service })}</span>
          <span className="ask-name">
            <input className="text-input" type="password" value={typed} placeholder={there ? tr('A key is saved') : ''} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
            <button type="submit" className="chip" disabled={!typed.trim()}>
              {tr('Save')}
            </button>
            {there && (
              <button type="button" className="chip danger" onClick={() => void change(async () => (await removeKey(at), { text: tr('Key removed.') }))}>
                {tr('Remove')}
              </button>
            )}
          </span>
        </label>
        {note && (
          <p className={note.wrong ? 'ai-wrong' : 'ai-kept'} role="status">
            {note.text}
          </p>
        )}
        <p>
          {model.blind
            ? tr('Sends each request and a description of the objects selected, or of the design if none is, to {service}.', { service })
            : tr('Sends each request, with a description and pictures of the objects selected, or of the design if none is, to {service}.', { service })}{' '}
          {TERMS[at]} {tr('{service} bills your account for it.', { service })}
        </p>
        <p>{tr('Nothing goes to the makers of this app. The key is kept in the system keychain and sent to {service} alone.', { service })}</p>
        {spentSoFar() > 0 && <p>{tr('Spent since the app started: {amount}', { amount: dollars(spentSoFar()) })}</p>}
        <div className="ai-links">
          <button type="button" className="chip" title={tr('Opens the page of {service} where keys are made.', { service })} onClick={visit('keys')}>
            {tr('Get a key…')}
          </button>
          <button type="button" className="chip" title={tr('Opens what {service} says about the data it is sent.', { service })} onClick={visit('privacy')}>
            {tr('Data policy…')}
          </button>
          <button type="button" className="chip" title={tr('Shows the last message sent, word for word.')} onClick={() => setSent(true)}>
            {tr('What was sent…')}
          </button>
        </div>
        <div className="ai-clear">
          <p>{tr('Chats are kept on this computer only.')}</p>
          <button type="button" className="chip danger" title={tr('Deletes every chat, about all designs.')} disabled={!idle || !hasChats()} onClick={() => void clear()}>
            {tr('Clear chat history')}
          </button>
        </div>
        <div className="ask-buttons">
          <button type="button" className="primary" onClick={onClose}>
            {tr('Close')}
          </button>
        </div>
      </form>
      <AiSent open={sent} onClose={() => setSent(false)} />
    </Modal>
  );
}
