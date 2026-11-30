// The YAML that robot descriptions load with `xacro.load_yaml` (joint limits,
// kinematics, initial positions): block mappings and sequences, flow `[…]`
// and `{…}`, quoted and plain scalars, block scalars, anchors and aliases,
// and the unit tags xacro adds (`!degrees 90`). A plain word means what it
// means to PyYAML, which xacro reads with: YAML 1.1, so `yes` is true and
// `1e-3` (no dot) a string. Mappings come back as dicts that also answer
// `d.key`, as xacro's wrapper does.
import { PyDict } from './pyexpr';
import type { Py } from './pyexpr';

/** Each unit tag and its factor to meters or radians, as xacro's `ConstructUnits`. */
const UNITS: Record<string, number> = { '!radians': 1, '!degrees': Math.PI / 180, '!meters': 1, '!millimeters': 0.001, '!foot': 0.3048, '!inches': 0.0254 };

/** Lines past which a file is refused: no robot's parameters come near. */
const MAX_LINES = 200_000;

class YamlError extends Error {}

interface Line {
  indent: number;
  text: string;
  /** The line as written, for block scalars. */
  raw: string;
}

/** A line's text without its comment: a `#` at the start or after a space, outside quotes. */
function uncommented(text: string): string {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s[{,:]/.test(text[i - 1])) quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
}

const NULL = /^(?:~|null|Null|NULL|)$/;
const TRUE = /^(?:yes|Yes|YES|true|True|TRUE|on|On|ON)$/;
const FALSE = /^(?:no|No|NO|false|False|FALSE|off|Off|OFF)$/;
const INT = /^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$/;
const FLOAT = /^(?:[-+]?(?:[0-9][0-9_]*)\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9_]+(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

function sexagesimal(text: string): number {
  const sign = text.startsWith('-') ? -1 : 1;
  return sign * text.replace(/^[-+]/, '').split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
}

/** A plain scalar as PyYAML resolves it. */
function plain(text: string): Py {
  if (NULL.test(text)) return null;
  if (TRUE.test(text)) return true;
  if (FALSE.test(text)) return false;
  if (INT.test(text)) {
    const t = text.replace(/_/g, '');
    const sign = t.startsWith('-') ? -1n : 1n;
    const body = t.replace(/^[-+]/, '');
    if (body.includes(':')) return BigInt(sexagesimal(t));
    if (/^0b/.test(body)) return sign * BigInt(body);
    if (/^0x/i.test(body)) return sign * BigInt(body);
    if (/^0[0-7]+$/.test(body)) return sign * BigInt(`0o${body.slice(1)}`);
    return sign * BigInt(body);
  }
  if (FLOAT.test(text)) {
    const t = text.replace(/_/g, '');
    if (/inf/i.test(t)) return t.startsWith('-') ? -Infinity : Infinity;
    if (/nan/i.test(t)) return NaN;
    if (t.includes(':')) return sexagesimal(t);
    return Number(t);
  }
  return text;
}

function doubleQuoted(body: string): string {
  return body.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, e: string) => {
    if (e[0] === 'x' || e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', '/': '/', '0': '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v', ' ': ' ', N: '\u0085', _: ' ', L: ' ', P: ' ' };
    return simple[e] ?? e;
  });
}

class Reader {
  private at = 0;
  private readonly anchors = new Map<string, Py>();

  constructor(
    private readonly lines: Line[],
    private readonly unit: (expression: string) => number,
  ) {}

  private next(): Line | undefined {
    return this.lines[this.at];
  }

  document(): Py {
    if (!this.next()) return null;
    const value = this.node(-1);
    if (this.next()) throw new YamlError(`unexpected "${this.next()!.text}"`);
    return value;
  }

  /** The node that begins on the next line, indented more than `parent`. */
  private node(parent: number): Py {
    const line = this.next();
    if (!line || line.indent <= parent) return null;
    if (line.text === '-' || line.text.startsWith('- ')) return this.sequence(line.indent);
    if (keyOf(line.text)) return this.mapping(line.indent);
    this.at++;
    return this.inline(line.text, line.indent, parent);
  }

  private sequence(indent: number): Py[] {
    const out: Py[] = [];
    for (let line = this.next(); line && line.indent === indent && (line.text === '-' || line.text.startsWith('- ')); line = this.next()) {
      const rest = line.text.slice(1).replace(/^ +/, '');
      if (!rest) {
        this.at++;
        out.push(this.node(indent));
        continue;
      }
      // The item's text is a node of its own, indented where it starts.
      line.indent += line.text.length - rest.length;
      line.text = rest;
      out.push(this.node(indent));
    }
    return out;
  }

  private mapping(indent: number): PyDict {
    const out = new PyDict(true);
    for (let line = this.next(); line && line.indent === indent; line = this.next()) {
      const key = keyOf(line.text);
      if (!key) throw new YamlError(`a key expected at "${line.text}"`);
      this.at++;
      const k = key.quoted ? key.key : this.resolve(key.key);
      let value: Py;
      const rest = key.rest;
      if (!rest || /^(?:&\S+|!\S+)$/.test(rest)) {
        const following = this.next();
        // A sequence may stand at the key's own indent.
        if (following && following.indent === indent && (following.text === '-' || following.text.startsWith('- '))) value = this.sequence(indent);
        else value = this.node(indent);
        if (rest) value = this.decorate(rest, value);
      } else value = this.inline(rest, indent, indent);
      if (k === '<<' && !key.quoted) {
        for (const merged of Array.isArray(value) ? value : [value]) if (merged instanceof PyDict) for (const [mk, mv] of merged.entries.values()) if (!out.has(mk)) out.set(mk, mv);
        continue;
      }
      out.set(typeof k === 'string' || typeof k === 'bigint' || typeof k === 'number' || typeof k === 'boolean' || k === null ? k : String(k), value);
    }
    return out;
  }

  /** An anchor or tag given on a line of its own, applied to the node below it. */
  private decorate(props: string, value: Py): Py {
    if (props.startsWith('&')) this.anchors.set(props.slice(1), value);
    else if (UNITS[props] !== undefined && value !== null) return this.unit(String(value)) * UNITS[props];
    return value;
  }

  /** A value written on the line of its key or dash: a scalar or a flow collection, which may go on over more lines. */
  private inline(text: string, indent: number, parent: number): Py {
    let rest = text;
    let anchor: string | null = null;
    let tag: string | null = null;
    for (;;) {
      const m = /^(&\S+|!\S*)\s*/.exec(rest);
      if (!m) break;
      if (m[1].startsWith('&')) anchor = m[1].slice(1);
      else tag = m[1];
      rest = rest.slice(m[0].length);
    }
    let value: Py;
    if (rest.startsWith('*')) {
      const name = rest.slice(1).trim();
      if (!this.anchors.has(name)) throw new YamlError(`unknown alias "${name}"`);
      value = this.anchors.get(name)!;
    } else if (rest.startsWith('|') || rest.startsWith('>')) value = this.block(rest, parent);
    else if (rest.startsWith('[') || rest.startsWith('{')) {
      // A flow collection goes on until its brackets close.
      let source = rest;
      while (!balanced(source)) {
        const more = this.next();
        if (!more) throw new YamlError('a flow collection is not closed');
        source += ` ${more.text}`;
        this.at++;
      }
      value = new Flow(source, (s) => this.resolve(s)).value();
    } else if (rest.startsWith('"') || rest.startsWith("'")) {
      let source = rest;
      while (!closedQuote(source)) {
        const more = this.next();
        if (!more) throw new YamlError('a quoted scalar is not closed');
        source += ` ${more.text}`;
        this.at++;
      }
      value = quoted(source);
      tag ??= '!!str';
    } else {
      // A plain scalar may go on over lines indented more than its key.
      let source = rest;
      for (let more = this.next(); more && more.indent > parent && !keyOf(more.text) && !more.text.startsWith('- '); more = this.next()) {
        source += ` ${more.text}`;
        this.at++;
      }
      value = source;
    }
    void indent;
    if (typeof value === 'string' && tag !== '!!str' && !rest.startsWith('|') && !rest.startsWith('>') && !rest.startsWith('"') && !rest.startsWith("'")) value = this.resolve(value);
    if (tag) value = this.tagged(tag, value);
    if (anchor) this.anchors.set(anchor, value);
    return value;
  }

  private resolve(text: string): Py {
    return plain(text);
  }

  private tagged(tag: string, value: Py): Py {
    if (UNITS[tag] !== undefined) return this.unit(String(value)) * UNITS[tag];
    if (tag === '!!str') return value === null ? '' : typeof value === 'string' ? value : String(value);
    if (tag === '!!float') return Number(value);
    if (tag === '!!int') return typeof value === 'bigint' ? value : BigInt(Math.trunc(Number(value)));
    if (tag === '!!bool') return value === true || (typeof value === 'string' && TRUE.test(value));
    return value;
  }

  /** `|` and `>` scalars: the lines below, indented more than the key, kept or folded. */
  private block(header: string, parent: number): string {
    const folded = header[0] === '>';
    const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip';
    const raws: string[] = [];
    let indent = -1;
    while (this.at < this.lines.length) {
      const line = this.lines[this.at];
      if (line.indent <= parent) break;
      if (indent < 0) indent = line.indent;
      raws.push(line.raw.slice(indent));
      this.at++;
    }
    let text = folded ? raws.join(' ') : raws.join('\n');
    if (chomp !== 'strip') text += '\n';
    return text;
  }
}

/** `key: rest` when a line is a mapping's entry. */
function keyOf(text: string): { key: string; quoted: boolean; rest: string } | null {
  if (text.startsWith('"') || text.startsWith("'")) {
    const q = text[0];
    let i = 1;
    for (; i < text.length; i++) {
      if (q === '"' && text[i] === '\\') i++;
      else if (text[i] === q) {
        if (q === "'" && text[i + 1] === "'") i++;
        else break;
      }
    }
    const after = text.slice(i + 1);
    const m = /^\s*:(?:\s+|$)/.exec(after);
    return m ? { key: quoted(text.slice(0, i + 1)) as string, quoted: true, rest: after.slice(m[0].length).trim() } : null;
  }
  if (/^[[{]/.test(text) || text.startsWith('- ') || text === '-') return null;
  const m = /^([^#]*?)\s*:(?:\s+|$)/.exec(text);
  if (!m || !m[1]) return null;
  return { key: m[1].trim(), quoted: false, rest: text.slice(m[0].length).trim() };
}

function quoted(text: string): string {
  const q = text[0];
  const body = text.slice(1, text.lastIndexOf(q));
  return q === '"' ? doubleQuoted(body) : body.replace(/''/g, "'");
}

function closedQuote(text: string): boolean {
  const q = text[0];
  for (let i = 1; i < text.length; i++) {
    if (q === '"' && text[i] === '\\') i++;
    else if (text[i] === q) {
      if (q === "'" && text[i + 1] === "'") i++;
      else return true;
    }
  }
  return false;
}

function balanced(text: string): boolean {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
  }
  return depth <= 0;
}

/** A flow collection: `[a, b]`, `{k: v}`, nested. */
class Flow {
  private at = 0;
  constructor(
    private readonly s: string,
    private readonly resolve: (text: string) => Py,
  ) {}

  value(): Py {
    const v = this.item();
    this.space();
    return v;
  }

  private space(): void {
    while (this.at < this.s.length && /\s/.test(this.s[this.at])) this.at++;
  }

  private item(stops = ',]}'): Py {
    this.space();
    const c = this.s[this.at];
    if (c === '[') {
      this.at++;
      const out: Py[] = [];
      for (;;) {
        this.space();
        if (this.s[this.at] === ']') break;
        out.push(this.item());
        this.space();
        if (this.s[this.at] === ',') this.at++;
        else if (this.s[this.at] !== ']') throw new YamlError('"," or "]" expected');
      }
      this.at++;
      return out;
    }
    if (c === '{') {
      this.at++;
      const out = new PyDict(true);
      for (;;) {
        this.space();
        if (this.s[this.at] === '}') break;
        const key = this.item(',:}');
        this.space();
        let value: Py = null;
        if (this.s[this.at] === ':') {
          this.at++;
          value = this.item();
        }
        out.set(key, value);
        this.space();
        if (this.s[this.at] === ',') this.at++;
        else if (this.s[this.at] !== '}') throw new YamlError('"," or "}" expected');
      }
      this.at++;
      return out;
    }
    if (c === '"' || c === "'") {
      let i = this.at + 1;
      for (; i < this.s.length; i++) {
        if (c === '"' && this.s[i] === '\\') i++;
        else if (this.s[i] === c) {
          if (c === "'" && this.s[i + 1] === "'") i++;
          else break;
        }
      }
      const text = quoted(this.s.slice(this.at, i + 1));
      this.at = i + 1;
      return text;
    }
    let end = this.at;
    while (end < this.s.length && !stops.includes(this.s[end]) && !(this.s[end] === ':' && /\s/.test(this.s[end + 1] ?? ' ') && stops.includes(':'))) end++;
    const text = this.s.slice(this.at, end).trim();
    this.at = end;
    return this.resolve(text);
  }
}

/**
 * Reads a YAML document as PyYAML's `safe_load` does. `unit` works out the text of a unit-tagged value (xacro allows
 * an expression there, `!degrees 90/2`). Throws an Error saying where the document stops making sense.
 */
export function readYaml(text: string, unit: (expression: string) => number): Py {
  const lines: Line[] = [];
  const all = text.replace(/^﻿/, '').split(/\r?\n/);
  if (all.length > MAX_LINES) throw new Error('too long');
  let started = false;
  for (const raw of all) {
    if (/^(?:%|---\s*$|---\s+#)/.test(raw)) {
      if (started && raw.startsWith('---')) break;
      continue;
    }
    if (/^\.\.\.\s*$/.test(raw)) break;
    if (raw.includes('\t') && /^\s*\t/.test(raw)) throw new Error('tabs are not allowed for indentation');
    const textOf = uncommented(raw);
    if (!textOf.trim()) continue;
    started = true;
    const indent = textOf.length - textOf.trimStart().length;
    lines.push({ indent, text: textOf.trim(), raw });
  }
  try {
    return new Reader(lines, unit).document();
  } catch (e) {
    if (e instanceof YamlError) throw new Error(e.message);
    throw e;
  }
}
