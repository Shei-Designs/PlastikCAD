// The settings of a parametric part: a picker for the kind and its parameter
// groups as tabs. The figures it works out go to the transform box, its
// warnings to the foot of the inspector.
import { useId } from 'react';
import { tr } from '../i18n';
import { CATEGORIES, GENERATORS, getGenerator } from '../parts/generators';
import { defaultParams } from '../parts/generators/types';
import type { BooleanParam, ParamDef, Params, SelectParam } from '../parts/generators/types';
import type { PartNode } from '../model/types';
import { mateKinds } from '../parts/mates';
import { editPart, startMate, useEditor } from '../state/store';
import { inUnit } from '../units';
import { SliderField } from './Fields';
import { Hint } from './Hint';
import { ResetIcon } from './icons';
import { partThumbnail } from './partThumbnails';
import { Sections } from './Sections';
import type { Section } from './Sections';

function SelectField({ def, value, disabled, onChange }: { def: SelectParam; value: string; disabled?: boolean; onChange: (v: string) => void }) {
  const id = useId();
  const compact = def.options.length <= 3 && def.options.every((o) => o.label.length <= 14);
  const unit = useEditor((s) => s.prefs.units);
  const note = def.options.find((o) => o.value === value)?.note;
  return (
    <div className="field">
      <label htmlFor={compact ? undefined : id} id={`${id}-label`}>
        {def.label}
        {def.help && <Hint text={def.help} />}
      </label>
      {compact ? (
        <div className="segmented" role="radiogroup" aria-labelledby={`${id}-label`}>
          {def.options.map((o) => (
            <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} disabled={disabled} onClick={() => onChange(o.value)}>
              {o.label}
            </button>
          ))}
        </div>
      ) : (
        <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {def.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {note && <p className="field-note option-note">{inUnit(note, unit)}</p>}
    </div>
  );
}

function BooleanField({ def, value, disabled, onChange }: { def: BooleanParam; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="field inline">
      <label htmlFor={id}>
        {def.label}
        {def.help && <Hint text={def.help} />}
      </label>
      <input id={id} className="switch" type="checkbox" role="switch" checked={value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

function Field({ def, params, disabled, onChange }: { def: ParamDef; params: Params; disabled?: boolean; onChange: (key: string, v: Params[string]) => void }) {
  // A greyed-out control reads what stands in for it, where its part says what that is.
  const value = disabled && def.visible && !def.visible(params) && def.shown ? def.shown(params) : params[def.key];
  switch (def.type) {
    case 'number':
      return <SliderField label={def.label} help={def.help} value={Number(value)} min={def.min} max={def.max} step={def.step} integer={def.integer} unit={def.unit} length={def.unit === 'mm'} disabled={disabled} onChange={(v) => onChange(def.key, v)} />;
    case 'select':
      return <SelectField def={def} value={String(value)} disabled={disabled} onChange={(v) => onChange(def.key, v)} />;
    case 'boolean':
      return <BooleanField def={def} value={Boolean(value)} disabled={disabled} onChange={(v) => onChange(def.key, v)} />;
  }
}

export function PartFields({ node }: { node: PartNode }) {
  const def = getGenerator(node.part);
  const family = CATEGORIES.find((c) => c.id === def.category)!;
  const kin = GENERATORS.filter((g) => g.category === def.category);
  const locked = Boolean(node.locked);
  // A setting that does not apply to the current choices stays in view, greyed out, so the
  // form keeps its shape as values change. A whole group that does not apply is left out.
  const applies = (d: ParamDef) => !d.visible || d.visible(node.params);
  const groups = def.groups.filter((g) => g.params.some(applies));
  const change = (key: string, v: Params[string]) => void editPart(node.id, { params: { [key]: v } });
  const canMate = mateKinds(def.id).length > 0;
  const mating = useEditor((s) => s.mating !== null);
  const sections: Section[] = groups.map((g) => ({
    title: g.title,
    content: g.params.map((d) => <Field key={d.key} def={d} params={node.params} disabled={locked || !applies(d)} onChange={change} />),
  }));
  if (canMate && sections.length) {
    sections[0].after = (
      <button type="button" className="primary mate-button" data-control="mate" disabled={mating || locked} onClick={() => startMate(node.id)}>
        {mateKinds(def.id)[0] === 'pulley' || mateKinds(def.id)[0] === 'vbelt' ? tr('Add mating pulley…') : mateKinds(def.id)[0] === 'sprocket' ? tr('Add mating sprocket…') : mateKinds(def.id)[0] === 'planetary' ? tr('Add planetary set…') : tr('Add mating gear…')}
      </button>
    );
  }
  const reset = (
    <button type="button" className="legend-button" title={tr('Reset to defaults')} aria-label={tr('Reset to defaults')} disabled={locked} onClick={() => void editPart(node.id, { part: def.id, params: defaultParams(def) })}>
      <ResetIcon />
    </button>
  );
  return (
    <>
      {kin.length > 1 && (
        <fieldset className="group">
          <legend>{family.label}</legend>
          <ul className="shape-grid part-types" role="radiogroup" aria-label={tr('Kind of part')}>
            {kin.map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={g.id === def.id}
                  className={g.id === def.id ? 'shape selected' : 'shape'}
                  title={g.summary}
                  disabled={locked}
                  onClick={() => {
                    if (g.id !== def.id) void editPart(node.id, { part: g.id });
                  }}
                >
                  <span className="thumb">{partThumbnail(g)}</span>
                  <span className="shape-name">{g.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      <Sections legend={tr('Settings')} extra={reset} reset={`${node.id}:${def.id}`} sections={sections} />
    </>
  );
}
