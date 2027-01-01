// The assistant, as a tab of the right panel: the chat about this design, those before it, and the box to ask in, where the
// model is picked. Until a service is connected there is only the way to connect one.
// What the model made is shown on the plate, to accept or discard here (see state/store/ai.ts).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { MODELS, SERVICES } from '../ai/providers';
import type { Service } from '../ai/providers';
import { APP_NAME } from '../appInfo';
import { plural, tr } from '../i18n';
import { confirm } from '../platform';
import { chatsOf } from '../state/chats';
import type { ChatLog, Message } from '../state/chats';
import { acceptAnswer, answerAssistant, askAssistant, askedAbout, chosenModel, clearChats, discardAnswer, forgetChat, modelOf, openChat, reloads, serviceName, setAssistant, setDraft, stopAssistant, useEditor } from '../state/store';
import { AiSettings } from './AiSettings';
import { dollars } from './dollars';
import { ChevronIcon, PlusIcon, SendIcon, SlidersIcon, StopIcon, TrashIcon } from './icons';
import { when } from './when';

const STEPS = { thinking: tr('Thinking…'), working: tr('Working on the design…'), checking: tr('Checking the result…') };
const OUTCOMES = { accepted: tr('Accepted'), discarded: tr('Discarded') };

/** What a chat goes by: the words it began with. */
const titleOf = (chat: ChatLog): string => chat.messages[0]?.text ?? tr('New chat');

/** The chats about this design, a card each, to go on with or delete. */
function History({ go }: { go: () => void }) {
  const project = useEditor((s) => s.doc.id);
  const current = useEditor((s) => s.ai!.chat);
  // While a request is under way or a preview waits, the chat on show stays.
  const still = useEditor((s) => s.ai!.phase !== 'idle');
  const [deleted, setDeleted] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const chats = useMemo(() => chatsOf(project), [project, current, deleted]);
  if (!chats.length) return <p className="ai-none ai-history">{tr('No chats about this design yet.')}</p>;
  const clear = async (): Promise<void> => {
    if (!(await confirm(tr('Delete all chats about this design?'), { title: APP_NAME, okLabel: tr('Delete'), cancelLabel: tr('Cancel') }))) return;
    clearChats();
    setDeleted((n) => n + 1);
  };
  return (
    <div className="ai-history">
      <ul>
        {chats.map((chat) => {
          const model = modelOf(chat);
          return (
            <li key={chat.id} className={chat.id === current.id ? 'ai-card on' : 'ai-card'}>
              <button
                type="button"
                disabled={still && chat.id !== current.id}
                aria-current={chat.id === current.id || undefined}
                title={titleOf(chat)}
                onClick={() => {
                  if (chat.id !== current.id) openChat(chat);
                  go();
                }}
              >
                <span className="ai-card-title">{titleOf(chat)}</span>
                <small>
                  {model && (
                    <span>
                      {serviceName(model.service)} · {model.name}
                    </span>
                  )}
                  <span>{when(chat.at)}</span>
                </small>
              </button>
              <button
                type="button"
                className="icon-button"
                title={tr('Delete chat')}
                aria-label={tr('Delete chat')}
                disabled={still && chat.id === current.id}
                onClick={() => {
                  forgetChat(chat.id);
                  setDeleted((n) => n + 1);
                }}
              >
                <TrashIcon />
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="chip danger" disabled={still} onClick={() => void clear()}>
        {tr('Clear history')}
      </button>
    </div>
  );
}

/** As many names as are written out; past that, how many there are. */
const NAMED = 6;

/** What goes along with a request: the workspace, or what is selected in it. */
function Context() {
  const s = useEditor((s) => s);
  const names = askedAbout(s);
  const labels = !names.length ? [tr('Workspace')] : names.length <= NAMED ? names : [s.robot && (s.joints.length || s.joint) ? plural(names.length, '{n} joint selected', '{n} joints selected') : plural(names.length, '{n} object selected', '{n} objects selected')];
  return (
    <ul className="ai-context" aria-label={tr('Context')} title={names.length ? tr('The assistant works on these alone.') : tr('Select objects to work on those alone.')}>
      {labels.map((name, i) => (
        <li key={i}>{name}</li>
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
  const reload = useEditor(reloads);
  const robots = useEditor((s) => s.robot);
  const [settings, setSettings] = useState(false);
  const [tab, setTab] = useState<'chat' | 'history'>('chat');
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const phase = ai?.phase;
  const busy = phase === 'working';
  // The box is there once it is known that a service is connected.
  const ready = Boolean(ai?.keys?.length);
  // The box is there to be typed in, except by touch, where that raises the keypad unasked.
  useEffect(() => {
    if (!busy && !window.matchMedia?.('(pointer: coarse)').matches) box.current?.focus({ preventScroll: true });
  }, [busy, phase, ai?.chat.id, tab, ready]);
  const length = ai?.chat.messages.length;
  // The last thing said stays in view.
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [length, phase, ai?.wrong, tab]);
  if (!ai) return null;

  const { chat, draft, keys } = ai;
  const model = chosenModel(prefs);
  const fixed = busy || phase === 'asking';
  // A preview made before the last key was taken away can still be settled.
  const unconnected = keys?.length === 0 && phase === 'idle';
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
        {!unconnected && keys && (
          <div className="page-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'chat'} className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>
              {tr('Chat')}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>
              {tr('History')}
            </button>
          </div>
        )}
        <span className="ai-actions">
          {!unconnected && keys && (
            <button
              type="button"
              className="icon-button"
              title={tr('New chat')}
              aria-label={tr('New chat')}
              disabled={phase !== 'idle' || (tab === 'chat' && !chat.messages.length)}
              onClick={() => {
                openChat();
                setTab('chat');
              }}
            >
              <PlusIcon />
            </button>
          )}
          <button type="button" className="icon-button" title={tr('Assistant settings')} aria-label={tr('Assistant settings')} disabled={fixed} onClick={() => setSettings(true)}>
            <SlidersIcon />
          </button>
        </span>
      </div>
      {unconnected ? (
        <div className="ai-connect">
          <button type="button" className="primary" onClick={() => setSettings(true)}>
            {tr('Add API key')}
          </button>
          <p>{tr('To use AI features, connect a service provider to the app.')}</p>
        </div>
      ) : !keys ? null : tab === 'history' ? (
        <History go={() => setTab('chat')} />
      ) : (
        <>
          <div className="ai-log" ref={log}>
            {!chat.messages.length && <p className="ai-none">{robots ? tr('Sets up joints, motors, sensors and weights from a request in words.') : tr('Makes or changes things from a request in words.')}</p>}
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
            {reload && !busy && <p className="field-note warn">{tr("Switching models reloads this chat's context, at extra cost.")}</p>}
            <div className="ai-box">
              <Context />
              <textarea ref={box} rows={3} value={draft} aria-label={label} placeholder={hint} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} />
              <div className="ai-foot">
                <label className="chip select" title={tr('Provider')}>
                  <select aria-label={tr('Provider')} value={prefs.service} onChange={(e) => setAssistant({ service: e.target.value as Service })}>
                    {SERVICES.filter((s) => keys.includes(s.id)).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <ChevronIcon />
                </label>
                <label className="chip select" title={tr('Model')}>
                  <select aria-label={tr('Model')} value={model.id} onChange={(e) => setAssistant({ model: MODELS.find((m) => m.id === e.target.value) })}>
                    {MODELS.filter((m) => m.service === prefs.service).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  <ChevronIcon />
                </label>
                {fixed && (
                  <button type="button" className="icon-button" title={tr('Cancel')} aria-label={tr('Cancel')} onClick={stopAssistant}>
                    <StopIcon />
                  </button>
                )}
                {!busy && (
                  <button type="button" className="icon-button ai-send" title={action} aria-label={action} disabled={!draft.trim() || !keys.includes(prefs.service)} onClick={send}>
                    <SendIcon />
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}
      <AiSettings open={settings} onClose={() => setSettings(false)} />
    </section>
  );
}
