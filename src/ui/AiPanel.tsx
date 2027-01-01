// The assistant, as a tab of the right panel: whose model is asked, the chat about this design, and the box to ask in.
// What the model made is shown on the plate, to accept or discard here (see state/store/ai.ts).
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { MODELS, SERVICES } from '../ai/providers';
import type { Service } from '../ai/providers';
import { plural, tr } from '../i18n';
import { chatsOf } from '../state/chats';
import type { ChatLog, Message } from '../state/chats';
import { acceptAnswer, answerAssistant, askAssistant, askedAbout, chosenModel, discardAnswer, forgetChat, openChat, serviceName, setAssistant, setDraft, stopAssistant, useEditor } from '../state/store';
import { AiSettings } from './AiSettings';
import { dollars } from './dollars';
import { ChevronIcon, HistoryIcon, PlusIcon, SlidersIcon, TrashIcon } from './icons';
import { Popover } from './Popover';
import { when } from './when';

const STEPS = { thinking: tr('Thinking…'), working: tr('Working on the design…'), checking: tr('Checking the result…') };
const OUTCOMES = { accepted: tr('Accepted'), discarded: tr('Discarded') };

/** What a chat goes by: the words it began with. */
const titleOf = (chat: ChatLog): string => chat.messages[0]?.text ?? tr('New chat');

/** The earlier chats about this design, to go on with or delete. */
function Chats({ current, close }: { current: string; close: () => void }) {
  const project = useEditor((s) => s.doc.id);
  const [chats, setChats] = useState(() => chatsOf(project));
  if (!chats.length) return <p className="ai-none">{tr('No chats about this design yet.')}</p>;
  return (
    <ul className="ai-chats">
      {chats.map((chat) => (
        <li key={chat.id}>
          <button
            type="button"
            className={chat.id === current ? 'menu-item on' : 'menu-item'}
            title={titleOf(chat)}
            onClick={() => {
              openChat(chat);
              close();
            }}
          >
            <span className="clip">{titleOf(chat)}</span>
            <small>{when(chat.at)}</small>
          </button>
          <button
            type="button"
            className="icon-button"
            title={tr('Delete chat')}
            aria-label={tr('Delete chat')}
            onClick={() => {
              forgetChat(chat.id);
              setChats(chatsOf(project));
            }}
          >
            <TrashIcon />
          </button>
        </li>
      ))}
    </ul>
  );
}

function Bubble({ message }: { message: Message }) {
  const { by, text, outcome, model, cost } = message;
  const notes = [model, cost !== undefined && dollars(cost), outcome && OUTCOMES[outcome]].filter(Boolean);
  return (
    <li className={`ai-message ${by}`}>
      <p>{text}</p>
      {notes.length > 0 && <small title={cost !== undefined ? tr('The cost is worked out from listed prices; your bill may differ.') : undefined}>{notes.join(' · ')}</small>}
    </li>
  );
}

export function AiPanel() {
  const ai = useEditor((s) => s.ai);
  const prefs = useEditor((s) => s.prefs.ai);
  const count = useEditor(askedAbout);
  const robots = useEditor((s) => s.robot);
  const [settings, setSettings] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const phase = ai?.phase;
  const busy = phase === 'working';
  // The box is there to be typed in, except by touch, where that raises the keypad unasked.
  useEffect(() => {
    if (!busy && !window.matchMedia?.('(pointer: coarse)').matches) box.current?.focus({ preventScroll: true });
  }, [busy, phase, ai?.chat.id]);
  const length = ai?.chat.messages.length;
  // The last thing said stays in view.
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [length, phase, ai?.wrong]);
  if (!ai) return null;

  const { chat, draft } = ai;
  const service = serviceName(prefs.service);
  const model = chosenModel(prefs);
  const fixed = busy || phase === 'asking';
  const send = (): void => {
    if (phase === 'asking') answerAssistant(draft);
    else void askAssistant(draft);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter sends, and Shift+Enter starts a new line, as in any chat.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };
  const [label, hint, action] =
    phase === 'asking'
      ? [tr('Answer'), ai.options.length ? tr('Or another answer') : tr('Your answer'), tr('Answer')]
      : phase === 'preview'
        ? [tr('Reply'), tr('What to change about it'), tr('Reply')]
        : [tr('Request'), robots ? tr('What to set up on the robot, or how to do something') : tr('What to make or change, or how to do something'), tr('Ask')];
  return (
    <section className="ai-panel" aria-label={tr('Assistant')}>
      <div className="ai-bar">
        <label className="chip select" title={tr('Provider')}>
          <select aria-label={tr('Provider')} value={prefs.service} disabled={fixed} onChange={(e) => setAssistant({ service: e.target.value as Service })}>
            {SERVICES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <ChevronIcon />
        </label>
        <label className="chip select" title={tr('Model')}>
          <select aria-label={tr('Model')} value={model.id} disabled={fixed} onChange={(e) => setAssistant({ model: MODELS.find((m) => m.id === e.target.value) })}>
            {MODELS.filter((m) => m.service === prefs.service).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <ChevronIcon />
        </label>
        <button type="button" className="icon-button" title={tr('API key and data…')} aria-label={tr('API key and data…')} disabled={fixed} onClick={() => setSettings(true)}>
          <SlidersIcon />
        </button>
      </div>
      <div className="ai-bar ai-title">
        <h2 className="clip" title={titleOf(chat)}>
          {titleOf(chat)}
        </h2>
        <Popover className="icon-button" title={tr('Earlier chats')} button={<HistoryIcon />} align="right" disabled={phase !== 'idle'}>
          {(close) => <Chats key={chat.project} current={chat.id} close={close} />}
        </Popover>
        <button type="button" className="icon-button" title={tr('New chat')} aria-label={tr('New chat')} disabled={phase !== 'idle' || !chat.messages.length} onClick={() => openChat()}>
          <PlusIcon />
        </button>
      </div>

      <div className="ai-log" ref={log}>
        {ai.key === false && !chat.messages.length ? (
          <div className="ai-key">
            <p>{tr('The assistant works with your own account at {service}.', { service })}</p>
          </div>
        ) : (
          !chat.messages.length && <p className="ai-none">{robots ? tr('Sets up joints, motors, sensors and weights from a request in words.') : tr('Makes or changes things from a request in words.')}</p>
        )}
        <ol role="log" aria-label={tr('Chat')}>
          {chat.messages.map((message, i) => (
            <Bubble key={i} message={message} />
          ))}
        </ol>
        {phase === 'asking' && ai.options.length > 0 && (
          <div className="ai-options">
            {ai.options.map((option) => (
              <button key={option} type="button" className="chip" onClick={() => answerAssistant(option)}>
                {option}
              </button>
            ))}
          </div>
        )}
        {busy && (
          <div className="ai-working">
            <span className="spinner" />
            <span role="status">{STEPS[ai.step]}</span>
          </div>
        )}
        {ai.wrong && (
          <p className="ai-wrong" role="alert">
            {ai.wrong}
          </p>
        )}
      </div>

      {phase === 'preview' && (
        <div className="ai-preview">
          {ai.notes.map((note) => (
            <p key={note} className="field-note warn">
              {note}
            </p>
          ))}
          {ai.made.length > 0 && (
            <ul className="ai-made" aria-label={tr('What is different')}>
              {ai.made.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <p className="field-note">{robots ? tr('A preview: the robot has not changed yet.') : tr('A preview: the design has not changed yet.')}</p>
          <div className="ai-settle">
            <button type="button" className="chip" title={robots ? tr('Leaves the robot as it was.') : tr('Leaves the design as it was.')} onClick={discardAnswer}>
              {tr('Discard')}
            </button>
            <button type="button" className="primary" title={robots ? tr('Changes the robot to the preview.') : tr('Puts the preview in the design.')} onClick={acceptAnswer}>
              {tr('Accept')}
            </button>
          </div>
        </div>
      )}
      <div className="ai-compose">
        {ai.key === false ? (
          <button type="button" className="primary" onClick={() => setSettings(true)}>
            {tr('Add a key…')}
          </button>
        ) : (
          <>
            <textarea ref={box} className="text-input area" rows={3} value={draft} aria-label={label} placeholder={hint} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} />
            <div className="ai-foot">
              <span className="field-note">{phase !== 'idle' ? '' : robots ? (count ? tr('Changes only what is selected.') : tr('Works on the whole robot. Select links, joints or a sensor to work on those alone.')) : count ? plural(count, 'Sends and changes only the object selected.', 'Sends and changes only the {n} objects selected.') : tr('Works on the whole design. Select objects to work on those alone.')}</span>
              {fixed && (
                <button type="button" className="chip" onClick={stopAssistant}>
                  {tr('Cancel')}
                </button>
              )}
              {!busy && (
                <button type="button" className={phase === 'preview' ? 'chip' : 'primary'} disabled={!draft.trim() || ai.key === null} onClick={send}>
                  {action}
                </button>
              )}
            </div>
          </>
        )}
      </div>
      <AiSettings open={settings} onClose={() => setSettings(false)} />
    </section>
  );
}
