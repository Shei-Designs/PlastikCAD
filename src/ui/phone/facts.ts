// The settings of an object put as words, for a place where they are read and not changed: the same
// ones the inspector offers, those that do not apply to the object left out.
import { shapeDef } from '../../geometry/shapes';
import { plural, tr } from '../../i18n';
import type { Asset, SceneNode } from '../../model/types';
import { TEXT_FONTS } from '../../model/types';
import { partFigures } from '../../parts/figures';
import { getGenerator } from '../../parts/generators';
import type { ParamDef, Params } from '../../parts/generators/types';
import { CURVE_KINDS } from '../../text/curve';
import { inUnit, lengthText } from '../../units';
import type { Unit } from '../../units';

interface Fact {
  label: string;
  value: string;
}

/** Facts under a heading. */
export interface FactGroup {
  title: string;
  facts: Fact[];
}

const figure = (v: number, unit: string | undefined, working: Unit): string => {
  if (unit === 'mm') return lengthText(v, working, 3);
  const n = String(Number(v.toFixed(3)));
  return !unit ? n : unit === '°' || unit === '%' ? `${n}${unit}` : `${n} ${unit}`;
};

function settingText(def: ParamDef, params: Params, unit: Unit): string {
  const value = params[def.key] ?? def.default;
  if (def.type === 'number') return figure(Number(value), def.unit, unit);
  if (def.type === 'boolean') return value ? tr('Yes') : tr('No');
  return def.options.find((o) => o.value === value)?.label ?? String(value);
}

/** What there is to read about an object besides its name, kind and size. */
export function factsOf(node: SceneNode, assets: Readonly<Record<string, Asset>>, unit: Unit): FactGroup[] {
  const out: FactGroup[] = [];
  const add = (title: string, facts: Fact[]): void => {
    if (facts.length) out.push({ title, facts });
  };
  if (node.type === 'part') {
    const def = getGenerator(node.part);
    for (const group of def.groups) add(group.title, group.params.filter((p) => !p.visible || p.visible(node.params)).map((p) => ({ label: p.label, value: settingText(p, node.params, unit) })));
    add(tr('Dimensions'), partFigures(node).info.map((i) => ({ label: i.label, value: unit === 'in' ? (i.inches ?? i.value) : i.value })));
  } else if (node.type === 'shape') {
    add(tr('Settings'), shapeDef(node.shape).params.filter((p) => !p.earlier || node.params[p.key] > 0).map((p) => ({ label: p.label, value: figure(node.params[p.key] ?? p.default, p.unit, unit) })));
  } else if (node.type === 'text') {
    const curve = node.curve && CURVE_KINDS.find((c) => c.id === node.curve?.kind);
    add(tr('Settings'), [
      { label: tr('Text'), value: node.text },
      { label: tr('Font'), value: TEXT_FONTS.find((f) => f.id === node.font)?.name ?? node.font },
      ...(curve && node.curve ? [{ label: curve.label, value: `${Math.round(node.curve.angle)}°` }] : []),
    ]);
  } else if (node.type === 'picture') {
    const image = assets[node.asset];
    if (image?.kind === 'image') add(tr('Settings'), [{ label: tr('Image'), value: `${image.name}, ${image.width} × ${image.height} px` }]);
  }
  add(tr('Edges'), (node.edges ?? []).map((s) => ({ label: s.style === 'round' ? tr('Fillet') : tr('Chamfer'), value: tr('{size}, {edges}', { size: lengthText(s.size, unit), edges: plural(s.spots.length, '{n} edge', '{n} edges') }) })));
  return out;
}

/** What a part has to warn of. */
export const warningsOf = (node: SceneNode, unit: Unit): string[] => (node.type === 'part' ? partFigures(node).warnings.map((w) => inUnit(w, unit)) : []);
