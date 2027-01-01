// The assistant's panel, at the top right of the plate: a request in words, what the model is at, what it asks back, and
// what it made, to accept or discard (see state/store/ai.ts).
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { plural, tr } from '../i18n';
import { dollars } from './dollars';
import { acceptAnswer, answerAssistant, askAssistant, chosenModel, closeAssistant, discardAnswer, replyToAnswer, serviceName, stopAssistant, useEditor } from '../state/store';
import { holdsKey } from '../secrets';
import { AiSettings } from './AiSettings';
import { clearLights, dimWhenPressed, lightUp } from './lightUp';
import { CloseIcon, SlidersIcon } from './icons';

const STEPS = { thinking: tr('Thinking…'), working: tr('Working on the design…'), checking: tr('Checking the result…') };

/** Enter sends, and Shift+Enter starts a new line, as in any chat. */
const onEnter = (send: () => void) => (e: KeyboardEvent<HTMLTextAreaElement>) => {
  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
  e.preventDefault();
  send();
};

export function AiPanel() {
  const ai = useEditor((s) => s.ai);
  const prefs = useEditor((s) => s.prefs.ai);
  const count = useEditor((s) => s.selection.length);
  const [draft, setDraft] = useState('');
  const [said, setSaid] = useState('');
  const [settings, setSettings] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const phase = ai?.phase;
  const writing = phase === 'idle' || phase === 'said' || phase === 'failed';
  const reply = ai?.reply;
  // One box does for the request and for an answer, each with what was typed in it.
  useEffect(() => {
    if (writing || phase === 'asking') box.current?.focus({ preventScroll: true });
    // A reply that came to nothing is put back, to say it better.
    setSaid(phase === 'preview' ? (reply ?? '') : '');
  }, [writing, phase, reply]);
  const shown = ai?.shown;
  useEffect(() => {
    if (shown?.length) lightUp(shown);
    return clearLights;
  }, [shown]);
  useEffect(dimWhenPressed, []);
  if (!ai) return null;

  const service = serviceName(prefs.service);
  const ask = (): void => {
    void askAssistant(draft.trim());
    // It was not sent (see askAssistant), and is not left on the screen either.
    if (holdsKey(draft)) setDraft('');
  };
  const answer = (): void => {
    answerAssistant(said);
    if (holdsKey(said)) setSaid('');
  };
  const respond = (): void => {
    void replyToAnswer(said.trim());
    if (holdsKey(said)) setSaid('');
  };
  const accept = (): void => {
    acceptAnswer();
    setDraft('');
  };
  return (
    <div className="mate-panel ai-panel" role="dialog" aria-label={tr('Assistant')}>
      <div className="ai-head">
        <span className="array-title">{tr('Assistant')}</span>
        <button type="button" className="chip" title={tr('Sets the provider, the model and the key.')} disabled={!writing} onClick={() => setSettings(true)}>
          <SlidersIcon />
          {chosenModel(prefs).name}
        </button>
        <button type="button" className="icon-button" aria-label={tr('Close')} title={tr('Close')} onClick={closeAssistant}>
          <CloseIcon />
        </button>
      </div>

      {!writing && <p className="ai-request">{phase !== 'preview' && ai.reply ? ai.reply : ai.request}</p>}
      {ai.text && (
        <p className={phase === 'failed' ? 'ai-text ai-wrong' : 'ai-text'} role={phase === 'failed' ? 'alert' : 'status'}>
          {ai.text}
        </p>
      )}

      {writing && ai.key === false && (
        <div className="ai-key">
          <p>{tr('The assistant works with your own account at {service}.', { service })}</p>
          <button type="button" className="primary" onClick={() => setSettings(true)}>
            {tr('Add a key…')}
          </button>
        </div>
      )}
      {writing && ai.key !== false && (
        <>
          <textarea ref={box} className="text-input area" rows={3} value={draft} aria-label={tr('Request')} placeholder={tr('What to make or change, or how to do something')} onChange={(e) => setDraft(e.target.value)} onKeyDown={onEnter(ask)} />
          <div className="array-foot">
            <span className="field-note">{count ? plural(count, 'Sends and changes only the object selected.', 'Sends and changes only the {n} objects selected.') : tr('Works on the whole design. Select objects to work on those alone.')}</span>
            <button type="button" className="primary" disabled={!draft.trim() || ai.key === null} onClick={ask}>
              {tr('Ask')}
            </button>
          </div>
        </>
      )}

      {phase === 'working' && (
        <div className="ai-working">
          <span className="spinner" />
          <span role="status">{STEPS[ai.step]}</span>
          <button type="button" className="chip" onClick={stopAssistant}>
            {tr('Cancel')}
          </button>
        </div>
      )}

      {phase === 'asking' && ai.question && (
        <>
          <p className="ai-text" role="status">
            {ai.question.text}
          </p>
          {ai.question.options.length > 0 && (
            <div className="ai-options">
              {ai.question.options.map((option) => (
                <button key={option} type="button" className="chip" onClick={() => answerAssistant(option)}>
                  {option}
                </button>
              ))}
            </div>
          )}
          <textarea ref={box} className="text-input area" rows={2} value={said} aria-label={tr('Answer')} placeholder={ai.question.options.length ? tr('Or another answer') : tr('Your answer')} onChange={(e) => setSaid(e.target.value)} onKeyDown={onEnter(answer)} />
          <div className="array-foot">
            <button type="button" className="chip" onClick={stopAssistant}>
              {tr('Cancel')}
            </button>
            <button type="button" className="primary" disabled={!said.trim()} onClick={answer}>
              {tr('Answer')}
            </button>
          </div>
        </>
      )}

      {phase === 'preview' && (
        <>
          {ai.notes.map((note) => (
            <p key={note} className="field-note warn">
              {note}
            </p>
          ))}
          {ai.wrong && (
            <p className="ai-text ai-wrong" role="alert">
              {ai.wrong}
            </p>
          )}
          <span className="field-note">{tr('A preview: the design has not changed yet.')}</span>
          <div className="array-foot">
            <button type="button" className="chip" title={tr('Leaves the design as it was.')} onClick={discardAnswer}>
              {tr('Discard')}
            </button>
            <button type="button" className="primary" title={tr('Puts the preview in the design.')} onClick={accept}>
              {tr('Accept')}
            </button>
          </div>
          <textarea className="text-input area" rows={2} value={said} aria-label={tr('Reply')} placeholder={tr('What to change about it')} onChange={(e) => setSaid(e.target.value)} onKeyDown={onEnter(respond)} />
          <div className="array-foot">
            <button type="button" className="chip" title={tr('Has the assistant change the preview.')} disabled={!said.trim()} onClick={respond}>
              {tr('Reply')}
            </button>
          </div>
        </>
      )}
      {ai.cost !== null && phase !== 'asking' && (
        <p className="ai-cost" title={tr('Worked out from the prices {service} lists; your bill may differ.', { service })}>
          {writing ? tr('Last request: {amount}', { amount: dollars(ai.cost) }) : tr('Cost: {amount}', { amount: dollars(ai.cost) })}
        </p>
      )}
      <AiSettings open={settings} onClose={() => setSettings(false)} />
    </div>
  );
}
