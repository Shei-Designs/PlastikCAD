// The Python expressions a xacro file writes in `${…}`: parsed and worked out
// here, as xacro works them out with Python's own `eval`, but with no access to
// anything outside the expression (the page's content policy forbids evaluated
// code in any case). Python's values are kept apart as Python keeps them: an
// int is a bigint, a float a number, so that `${2}` writes "2" and `${2.0}`
// "2.0", and a float is written as Python writes it ("1e-05", not "0.00001").
// What is read: literals, names, attributes, subscripts and slices, calls,
// lists and tuples, the arithmetic, comparison, boolean and conditional
// operators, the math module and the handful of builtins xacro offers.

/** A value of an expression. Lists stand for tuples too; a block of XML or a macro is carried as an opaque value. */
export type Py = bigint | number | string | boolean | null | Py[] | PyDict | PyScope | PyFunction | PyOpaque;

/** A dict, keys in the order they came; `dotted` dicts (from YAML) also answer `d.key`. */
export class PyDict {
  readonly entries = new Map<string, [Py, Py]>();
  constructor(readonly dotted = false) {}
  get(key: Py): Py | undefined {
    return this.entries.get(keyOf(key))?.[1];
  }
  set(key: Py, value: Py): void {
    this.entries.set(keyOf(key), [key, value]);
  }
  has(key: Py): boolean {
    return this.entries.has(keyOf(key));
  }
  keys(): Py[] {
    return [...this.entries.values()].map(([k]) => k);
  }
}

/** Something whose names are reached as attributes: a namespace of xacro properties, or of functions. */
export interface PyScope {
  readonly pyScope: true;
  /** The value of a name, or undefined when the scope has none. */
  lookupAttr(name: string): Py | undefined;
}

export class PyFunction {
  constructor(
    readonly name: string,
    readonly fn: (args: Py[], kwargs: Map<string, Py>) => Py,
  ) {}
}

/** A value the expressions only pass along: a block of XML, a macro. */
export class PyOpaque {
  constructor(
    readonly kind: string,
    readonly value: unknown,
  ) {}
}

/** Why an expression could not be worked out; the expander words it for the user. */
export type PyErrorKind = 'name' | 'syntax' | 'type' | 'zero' | 'domain' | 'key' | 'unsupported' | 'limit' | 'fatal';

export class PyError extends Error {
  constructor(
    readonly kind: PyErrorKind,
    readonly detail: string,
  ) {
    super(detail);
  }
}

/** The largest string or list an expression may build, and the largest int (in bits). */
const MAX_LENGTH = 1_000_000;
const MAX_BITS = 4096;

const isScope = (v: Py): v is PyScope => typeof v === 'object' && v !== null && (v as PyScope).pyScope === true;
const isNumeric = (v: Py): v is bigint | number | boolean => typeof v === 'bigint' || typeof v === 'number' || typeof v === 'boolean';

function keyOf(key: Py): string {
  if (typeof key === 'boolean') return `n:${key ? 1 : 0}`;
  if (typeof key === 'bigint') return `n:${key}`;
  if (typeof key === 'number') return Number.isInteger(key) ? `n:${BigInt(key)}` : `f:${key}`;
  if (typeof key === 'string') return `s:${key}`;
  if (key === null) return 'None';
  if (Array.isArray(key)) return `t:${key.map(keyOf).join('\u0000')}`;
  throw new PyError('type', `unhashable type: '${typeName(key)}'`);
}

export function typeName(v: Py): string {
  if (typeof v === 'bigint') return 'int';
  if (typeof v === 'number') return 'float';
  if (typeof v === 'string') return 'str';
  if (typeof v === 'boolean') return 'bool';
  if (v === null) return 'NoneType';
  if (Array.isArray(v)) return 'list';
  if (v instanceof PyDict) return 'dict';
  if (v instanceof PyFunction) return 'function';
  if (v instanceof PyOpaque) return v.kind;
  return 'namespace';
}

// --- writing values out ------------------------------------------------------

/** A float as Python's `repr` and `str` write it: the shortest digits that read back, an exponent below 1e-4 and from 1e16. */
export function floatRepr(x: number): string {
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
  const [mantissa, power] = x.toExponential().split('e');
  const exp = Number(power);
  const negative = mantissa.startsWith('-');
  const digits = mantissa.replace('-', '').replace('.', '');
  const sign = negative ? '-' : '';
  if (exp < -4 || exp >= 16) {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${m}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
  }
  if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`;
  if (digits.length <= exp + 1) return `${sign}${digits}${'0'.repeat(exp + 1 - digits.length)}.0`;
  return `${sign}${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
}

/** `str(value)`, as an attribute or a text receives it. */
export function pyStr(v: Py): string {
  if (typeof v === 'string') return v;
  return pyRepr(v);
}

/** `repr(value)`. */
export function pyRepr(v: Py): string {
  if (typeof v === 'string') {
    const quote = v.includes("'") && !v.includes('"') ? '"' : "'";
    const body = v.replace(/[\\\n\r\t\x00-\x1f\x7f]/g, (c) => ({ '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' })[c] ?? `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
    return quote + (quote === "'" ? body.replace(/'/g, "\\'") : body) + quote;
  }
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return floatRepr(v);
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (v === null) return 'None';
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(', ')}]`;
  if (v instanceof PyDict) return `{${[...v.entries.values()].map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`).join(', ')}}`;
  if (v instanceof PyFunction) return `<function ${v.name}>`;
  if (v instanceof PyOpaque) return `<${v.kind}>`;
  return '<namespace>';
}

export function truthy(v: Py): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'bigint') return v !== 0n;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.length > 0;
  if (v === null) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof PyDict) return v.entries.size > 0;
  return true;
}

// --- reading numbers as Python's int() and float() do ------------------------

/** `int(text)` for a string: decimal digits with an optional sign and spaces around, underscores only between digits. */
export function parseInt10(text: string): bigint | null {
  const t = text.trim();
  if (!/^[+-]?\d+(?:_\d+)*$/.test(t)) return null;
  return BigInt(t.replace(/_/g, ''));
}

/** `float(text)` for a string. */
export function parseFloatPy(text: string): number | null {
  const t = text.trim().replace(/(\d)_(?=\d)/g, '$1');
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) return Number(t);
  const special = /^([+-]?)(inf|infinity|nan)$/i.exec(t);
  if (special) return special[2].toLowerCase() === 'nan' ? NaN : special[1] === '-' ? -Infinity : Infinity;
  return null;
}

// --- tokens ------------------------------------------------------------------

type Token = { t: 'num'; v: bigint | number } | { t: 'str'; v: string } | { t: 'name'; v: string } | { t: 'op'; v: string } | { t: 'end' };

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'is', 'if', 'else', 'None', 'True', 'False', 'lambda', 'for', 'yield', 'await', 'async', 'del', 'import', 'from', 'class', 'def', 'return', 'while', 'with', 'as', 'pass', 'break', 'continue', 'global', 'nonlocal', 'try', 'except', 'finally', 'raise', 'assert', 'elif']);
const OPERATORS = ['**', '//', '==', '!=', '<=', '>=', '<<', '>>', ':=', '<>', '+', '-', '*', '/', '%', '@', '&', '|', '^', '~', '<', '>', '(', ')', '[', ']', '{', '}', ',', ':', '.', ';', '='];

function unescape(body: string, raw: boolean): string {
  if (raw) return body;
  return body.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{1,3}|.|\n)/g, (_, e: string) => {
    if (e[0] === 'x' || e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCodePoint(parseInt(e, 8));
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v', '\n': '' };
    return simple[e] ?? `\\${e}`;
  });
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') {
      i++;
      continue;
    }
    if (c === '\\' && src[i + 1] === '\n') {
      i += 2;
      continue;
    }
    // A number: an int in any base, or a float.
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const based = /^0([xX][0-9a-fA-F_]+|[oO][0-7_]+|[bB][01_]+)/.exec(src.slice(i));
      if (based) {
        const digits = based[1].slice(1).replace(/_/g, '');
        const radix = { x: 16, o: 8, b: 2 }[based[1][0].toLowerCase() as 'x' | 'o' | 'b'];
        out.push({ t: 'num', v: [...digits].reduce((acc, d) => acc * BigInt(radix) + BigInt(parseInt(d, radix)), 0n) });
        i += based[0].length;
        continue;
      }
      const m = /^(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?/.exec(src.slice(i))!;
      const text = m[0].replace(/_/g, '');
      if (/[jJ]/.test(src[i + m[0].length] ?? '')) throw new PyError('unsupported', 'complex numbers');
      out.push({ t: 'num', v: /[.eE]/.test(text) ? Number(text) : BigInt(text) });
      i += m[0].length;
      continue;
    }
    // A string, with its prefix.
    const prefixed = /^([rRuUbBfF]{0,2})(['"])/.exec(src.slice(i));
    if (prefixed && (prefixed[1] === '' || /^[a-zA-Z]/.test(c))) {
      const prefix = prefixed[1].toLowerCase();
      if (prefix.includes('f') || prefix.includes('b')) throw new PyError('unsupported', `${prefix}-strings`);
      const quote = prefixed[2];
      let at = i + prefixed[0].length;
      const triple = src.startsWith(quote.repeat(3), at - 1);
      const close = triple ? quote.repeat(3) : quote;
      if (triple) at += 2;
      let body = '';
      for (;;) {
        if (at >= n) throw new PyError('syntax', 'unterminated string');
        if (src[at] === '\\') {
          body += src.slice(at, at + 2);
          at += 2;
          continue;
        }
        if (src.startsWith(close, at)) break;
        if (!triple && src[at] === '\n') throw new PyError('syntax', 'unterminated string');
        body += src[at++];
      }
      out.push({ t: 'str', v: unescape(body, prefix.includes('r')) });
      i = at + close.length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push(KEYWORDS.has(m[0]) ? { t: 'op', v: m[0] } : { t: 'name', v: m[0] });
      i += m[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) throw new PyError('syntax', `unexpected "${c}"`);
    out.push({ t: 'op', v: op });
    i += op.length;
  }
  out.push({ t: 'end' });
  return out;
}

// --- syntax ------------------------------------------------------------------

type Slice = { t: 'slice'; lo: Node | null; hi: Node | null; step: Node | null };
type Node =
  | { t: 'lit'; v: Py }
  | { t: 'name'; n: string }
  | { t: 'attr'; o: Node; n: string }
  | { t: 'index'; o: Node; i: Node | Slice }
  | { t: 'call'; f: Node; args: Node[]; kw: [string, Node][] }
  | { t: 'list'; items: Node[] }
  | { t: 'dict'; entries: [Node, Node][] }
  | { t: 'unary'; op: string; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'cmp'; first: Node; rest: [string, Node][] }
  | { t: 'and' | 'or'; a: Node; b: Node }
  | { t: 'if'; c: Node; a: Node; b: Node };

class Parser {
  private at = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.at];
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t.t === 'op' && t.v === v;
  }
  private take(v: string): boolean {
    if (!this.isOp(v)) return false;
    this.at++;
    return true;
  }
  private expect(v: string): void {
    if (!this.take(v)) throw new PyError('syntax', `"${v}" expected`);
  }

  parse(): Node {
    const node = this.tuple();
    if (this.peek().t !== 'end') throw new PyError('syntax', 'unexpected text after the expression');
    return node;
  }

  /** An expression, or several separated by commas: a tuple. */
  private tuple(): Node {
    const first = this.test();
    if (!this.isOp(',')) return first;
    const items = [first];
    while (this.take(',')) {
      if (this.endsGroup()) break;
      items.push(this.test());
    }
    return { t: 'list', items };
  }

  private endsGroup(): boolean {
    const t = this.peek();
    return t.t === 'end' || (t.t === 'op' && (t.v === ')' || t.v === ']' || t.v === '}'));
  }

  private test(): Node {
    if (this.isOp('lambda')) throw new PyError('unsupported', 'lambda');
    const a = this.or();
    if (!this.take('if')) return a;
    const c = this.or();
    this.expect('else');
    return { t: 'if', c, a, b: this.test() };
  }

  private or(): Node {
    let a = this.and();
    while (this.take('or')) a = { t: 'or', a, b: this.and() };
    return a;
  }

  private and(): Node {
    let a = this.not();
    while (this.take('and')) a = { t: 'and', a, b: this.not() };
    return a;
  }

  private not(): Node {
    if (this.take('not')) return { t: 'unary', op: 'not', a: this.not() };
    return this.comparison();
  }

  private comparison(): Node {
    const first = this.bitOr();
    const rest: [string, Node][] = [];
    for (;;) {
      let op: string | null = null;
      const t = this.peek();
      if (t.t === 'op' && ['<', '>', '==', '>=', '<=', '!=', 'in'].includes(t.v)) {
        op = t.v;
        this.at++;
      } else if (this.isOp('not') && this.tokens[this.at + 1].t === 'op' && (this.tokens[this.at + 1] as { v: string }).v === 'in') {
        this.at += 2;
        op = 'not in';
      } else if (this.take('is')) op = this.take('not') ? 'is not' : 'is';
      if (!op) break;
      rest.push([op, this.bitOr()]);
    }
    return rest.length ? { t: 'cmp', first, rest } : first;
  }

  private binary(next: () => Node, ops: string[]): Node {
    let a = next();
    for (;;) {
      const t = this.peek();
      if (t.t !== 'op' || !ops.includes(t.v)) return a;
      this.at++;
      a = { t: 'bin', op: t.v, a, b: next() };
    }
  }
  private bitOr = (): Node => this.binary(this.bitXor, ['|']);
  private bitXor = (): Node => this.binary(this.bitAnd, ['^']);
  private bitAnd = (): Node => this.binary(this.shift, ['&']);
  private shift = (): Node => this.binary(this.sum, ['<<', '>>']);
  private sum = (): Node => this.binary(this.term, ['+', '-']);
  private term = (): Node => this.binary(this.factor, ['*', '/', '//', '%', '@']);

  private factor = (): Node => {
    const t = this.peek();
    if (t.t === 'op' && (t.v === '-' || t.v === '+' || t.v === '~')) {
      this.at++;
      return { t: 'unary', op: t.v, a: this.factor() };
    }
    return this.power();
  };

  private power(): Node {
    const base = this.primary();
    if (this.take('**')) return { t: 'bin', op: '**', a: base, b: this.factor() };
    return base;
  }

  private primary(): Node {
    let node = this.atom();
    for (;;) {
      if (this.take('.')) {
        const name = this.peek();
        if (name.t !== 'name') throw new PyError('syntax', 'a name expected after "."');
        this.at++;
        node = { t: 'attr', o: node, n: name.v };
      } else if (this.take('[')) {
        node = { t: 'index', o: node, i: this.subscript() };
        this.expect(']');
      } else if (this.take('(')) {
        const args: Node[] = [];
        const kw: [string, Node][] = [];
        while (!this.isOp(')')) {
          if (this.isOp('*') || this.isOp('**')) throw new PyError('unsupported', 'unpacked arguments');
          const t = this.peek();
          const next = this.tokens[this.at + 1];
          if (t.t === 'name' && next.t === 'op' && next.v === '=') {
            this.at += 2;
            kw.push([t.v, this.test()]);
          } else args.push(this.test());
          if (this.isOp('for')) throw new PyError('unsupported', 'generator expressions');
          if (!this.take(',')) break;
        }
        this.expect(')');
        node = { t: 'call', f: node, args, kw };
      } else return node;
    }
  }

  private subscript(): Node | Slice {
    const part = (): Node | null => (this.isOp(':') || this.isOp(']') ? null : this.test());
    const lo = part();
    if (!this.take(':')) {
      if (!lo) throw new PyError('syntax', 'an index expected');
      if (this.isOp(',')) {
        const items = [lo];
        while (this.take(',') && !this.isOp(']')) items.push(this.test());
        return { t: 'list', items };
      }
      return lo;
    }
    const hi = part();
    const step = this.take(':') ? part() : null;
    return { t: 'slice', lo, hi, step };
  }

  private atom(): Node {
    const t = this.peek();
    this.at++;
    if (t.t === 'num') return { t: 'lit', v: t.v };
    if (t.t === 'str') {
      let v = t.v;
      // Strings side by side are one string.
      while (this.peek().t === 'str') v += (this.tokens[this.at++] as { v: string }).v;
      return { t: 'lit', v };
    }
    if (t.t === 'name') return { t: 'name', n: t.v };
    if (t.t === 'op') {
      if (t.v === 'None') return { t: 'lit', v: null };
      if (t.v === 'True') return { t: 'lit', v: true };
      if (t.v === 'False') return { t: 'lit', v: false };
      if (t.v === '(') {
        if (this.take(')')) return { t: 'list', items: [] };
        const inner = this.tuple();
        if (this.isOp('for')) throw new PyError('unsupported', 'generator expressions');
        this.expect(')');
        return inner;
      }
      if (t.v === '[') {
        const items: Node[] = [];
        while (!this.isOp(']')) {
          items.push(this.test());
          if (this.isOp('for')) throw new PyError('unsupported', 'list comprehensions');
          if (!this.take(',')) break;
        }
        this.expect(']');
        return { t: 'list', items };
      }
      if (t.v === '{') {
        const entries: [Node, Node][] = [];
        while (!this.isOp('}')) {
          const key = this.test();
          if (!this.take(':')) throw new PyError('unsupported', 'sets');
          entries.push([key, this.test()]);
          if (this.isOp('for')) throw new PyError('unsupported', 'dict comprehensions');
          if (!this.take(',')) break;
        }
        this.expect('}');
        return { t: 'dict', entries };
      }
      if (KEYWORDS.has(t.v)) throw new PyError('unsupported', `"${t.v}"`);
    }
    throw new PyError('syntax', t.t === 'end' ? 'the expression ends too soon' : `unexpected "${(t as { v: string }).v}"`);
  }
}

const parsed = new Map<string, Node>();

/** The expression parsed, kept for the next time the same text comes (a macro called many times). */
function parse(src: string): Node {
  const text = src.trim();
  let node = parsed.get(text);
  if (!node) {
    node = new Parser(tokenize(text)).parse();
    if (parsed.size > 5000) parsed.clear();
    parsed.set(text, node);
  }
  return node;
}

// --- arithmetic --------------------------------------------------------------

const asInt = (v: bigint | number | boolean): bigint | number => (typeof v === 'boolean' ? (v ? 1n : 0n) : v);
export const toFloat = (v: Py): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new PyError('type', `must be a number, not ${typeName(v)}`);
};
const cappedInt = (v: bigint): bigint => {
  if (v.toString(16).length * 4 > MAX_BITS + 8) throw new PyError('limit', 'an integer too large');
  return v;
};
const cappedLength = <T extends string | Py[]>(v: T): T => {
  if (v.length > MAX_LENGTH) throw new PyError('limit', 'a value too long');
  return v;
};
const floorDiv = (a: bigint, b: bigint): bigint => {
  const q = a / b;
  return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q;
};
const pyMod = (a: bigint, b: bigint): bigint => {
  const r = a % b;
  return r !== 0n && (r < 0n) !== (b < 0n) ? r + b : r;
};
const floatMod = (a: number, b: number): number => {
  const r = a % b;
  return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
};

function mismatch(op: string, a: Py, b: Py): PyError {
  return new PyError('type', `unsupported operand type(s) for ${op}: '${typeName(a)}' and '${typeName(b)}'`);
}

function binary(op: string, a: Py, b: Py): Py {
  if (isNumeric(a) && isNumeric(b)) {
    const x = asInt(a);
    const y = asInt(b);
    const ints = typeof x === 'bigint' && typeof y === 'bigint';
    switch (op) {
      case '+':
        return ints ? cappedInt(x + y) : toFloat(x) + toFloat(y);
      case '-':
        return ints ? cappedInt(x - y) : toFloat(x) - toFloat(y);
      case '*':
        return ints ? cappedInt(x * y) : toFloat(x) * toFloat(y);
      case '/':
        if (toFloat(y) === 0) throw new PyError('zero', 'division by zero');
        return toFloat(x) / toFloat(y);
      case '//':
        if (toFloat(y) === 0) throw new PyError('zero', 'division by zero');
        return ints ? floorDiv(x, y) : Math.floor(toFloat(x) / toFloat(y));
      case '%':
        if (toFloat(y) === 0) throw new PyError('zero', 'modulo by zero');
        return ints ? pyMod(x, y) : floatMod(toFloat(x), toFloat(y));
      case '**': {
        if (ints && y >= 0n) {
          if (y > BigInt(MAX_BITS) && x !== 0n && x !== 1n && x !== -1n) throw new PyError('limit', 'an integer too large');
          return cappedInt(x ** y);
        }
        const fx = toFloat(x);
        const fy = toFloat(y);
        if (fx === 0 && fy < 0) throw new PyError('zero', '0.0 cannot be raised to a negative power');
        if (fx < 0 && !Number.isInteger(fy)) throw new PyError('unsupported', 'complex numbers');
        return Math.pow(fx, fy);
      }
      case '&':
      case '|':
      case '^':
      case '<<':
      case '>>':
        if (!ints) throw mismatch(op, a, b);
        if (op === '&') return x & y;
        if (op === '|') return x | y;
        if (op === '^') return x ^ y;
        if (y < 0n) throw new PyError('type', 'negative shift count');
        if (op === '<<') return cappedInt(x << (y > BigInt(MAX_BITS) ? BigInt(MAX_BITS + 1) : y));
        return x >> y;
    }
    throw mismatch(op, a, b);
  }
  if (op === '+') {
    if (typeof a === 'string' && typeof b === 'string') return cappedLength(a + b);
    if (Array.isArray(a) && Array.isArray(b)) return cappedLength([...a, ...b]);
  }
  if (op === '*') {
    const repeat = (seq: string | Py[], times: Py): string | Py[] => {
      const k = Number(asInt(times as bigint | boolean));
      if (k * seq.length > MAX_LENGTH) throw new PyError('limit', 'a value too long');
      if (typeof seq === 'string') return k > 0 ? seq.repeat(k) : '';
      const out: Py[] = [];
      for (let i = 0; i < k; i++) out.push(...seq);
      return out;
    };
    if ((typeof a === 'string' || Array.isArray(a)) && (typeof b === 'bigint' || typeof b === 'boolean')) return repeat(a, b);
    if ((typeof b === 'string' || Array.isArray(b)) && (typeof a === 'bigint' || typeof a === 'boolean')) return repeat(b, a);
  }
  if (op === '%' && typeof a === 'string') return percentFormat(a, b);
  throw mismatch(op, a, b);
}

export function pyEquals(a: Py, b: Py): boolean {
  if (isNumeric(a) && isNumeric(b)) {
    const x = asInt(a);
    const y = asInt(b);
    if (typeof x === 'bigint' && typeof y === 'bigint') return x === y;
    // A bigint and a number compare by their exact values.
    return typeof x === 'bigint' ? Number.isInteger(y) && x === BigInt(y as number) : typeof y === 'bigint' ? Number.isInteger(x) && y === BigInt(x) : x === y;
  }
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => pyEquals(v, b[i]));
  if (a instanceof PyDict && b instanceof PyDict) return a.entries.size === b.entries.size && [...a.entries].every(([k, [, v]]) => b.entries.has(k) && pyEquals(v, b.entries.get(k)![1]));
  return a === b;
}

function compare(a: Py, b: Py): number {
  if (isNumeric(a) && isNumeric(b)) {
    const x = asInt(a);
    const y = asInt(b);
    if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (!pyEquals(a[i], b[i])) return compare(a[i], b[i]);
    }
    return a.length - b.length;
  }
  throw new PyError('type', `'<' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`);
}

function contains(container: Py, item: Py): boolean {
  if (typeof container === 'string') {
    if (typeof item !== 'string') throw new PyError('type', "'in <string>' requires string as left operand");
    return container.includes(item);
  }
  if (Array.isArray(container)) return container.some((v) => pyEquals(v, item));
  if (container instanceof PyDict) return container.has(item);
  if (isScope(container)) return typeof item === 'string' && container.lookupAttr(item) !== undefined;
  throw new PyError('type', `argument of type '${typeName(container)}' is not iterable`);
}

function compareOp(op: string, a: Py, b: Py): boolean {
  switch (op) {
    case '==':
      return pyEquals(a, b);
    case '!=':
      return !pyEquals(a, b);
    case '<':
      return compare(a, b) < 0;
    case '>':
      return compare(a, b) > 0;
    case '<=':
      return compare(a, b) <= 0;
    case '>=':
      return compare(a, b) >= 0;
    case 'in':
      return contains(b, a);
    case 'not in':
      return !contains(b, a);
    case 'is':
      return a === b || (a === null && b === null);
    case 'is not':
      return !(a === b);
  }
  throw new PyError('syntax', op);
}

// --- formatting --------------------------------------------------------------

/** A number written by a printf-style conversion: `f`, `e`, `g` (and their capitals), `d`. */
function formatNumber(value: Py, type: string, precision: number | undefined, alternate: boolean): string {
  const lower = type.toLowerCase();
  if (lower === 'd' || lower === 'i' || lower === 'u') {
    if (typeof value === 'number') return Number.isFinite(value) ? BigInt(Math.trunc(value)).toString() : floatRepr(value);
    return asInt(value as bigint | boolean).toString();
  }
  const x = toFloat(value);
  if (!Number.isFinite(x)) {
    const s = Number.isNaN(x) ? 'nan' : x > 0 ? 'inf' : '-inf';
    return type === lower ? s : s.toUpperCase();
  }
  let out: string;
  if (lower === 'f') out = x.toFixed(precision ?? 6);
  else if (lower === 'e') out = expForm(x.toExponential(precision ?? 6));
  else if (lower === 'g') {
    const p = precision === 0 ? 1 : (precision ?? 6);
    const exp = x === 0 ? 0 : Number(x.toExponential(p - 1).split('e')[1]);
    if (exp >= -4 && exp < p) {
      out = x.toFixed(Math.max(0, p - 1 - exp));
      if (!alternate && out.includes('.')) out = out.replace(/\.?0+$/, '');
    } else {
      let [m, e] = x.toExponential(p - 1).split('e');
      if (!alternate && m.includes('.')) m = m.replace(/\.?0+$/, '');
      out = expForm(`${m}e${e}`);
    }
  } else throw new PyError('unsupported', `the "%${type}" conversion`);
  return type === lower ? out : out.toUpperCase();
}

/** "1.5e+2" → "1.5e+02", as C and Python write exponents. */
const expForm = (s: string): string => s.replace(/e([+-])(\d)$/, 'e$10$2');

function pad(text: string, width: number | undefined, left: boolean, zero: boolean, fill = ' '): string {
  if (width === undefined || text.length >= width) return text;
  if (left) return text + fill.repeat(width - text.length);
  if (zero && /^[+-]?\d/.test(text)) {
    const sign = /^[+-]/.test(text) ? text[0] : '';
    return sign + '0'.repeat(width - text.length) + text.slice(sign.length);
  }
  return fill.repeat(width - text.length) + text;
}

/** `"…" % args`: the printf-style conversions. */
function percentFormat(format: string, args: Py): string {
  const list = Array.isArray(args) ? args : [args];
  let next = 0;
  const out = format.replace(/%(\([^)]*\))?([-+ 0#]*)(\*|\d+)?(?:\.(\*|\d+))?([diouxXeEfFgGcrsa%])/g, (whole, key: string | undefined, flags: string, w: string | undefined, p: string | undefined, type: string) => {
    if (type === '%') return '%';
    const take = (): Py => {
      if (key !== undefined) {
        if (!(args instanceof PyDict)) throw new PyError('type', 'format requires a mapping');
        const v = args.get(key.slice(1, -1));
        if (v === undefined) throw new PyError('key', key.slice(1, -1));
        return v;
      }
      if (next >= list.length) throw new PyError('type', 'not enough arguments for format string');
      return list[next++];
    };
    const width = w === '*' ? Number(take()) : w !== undefined ? Number(w) : undefined;
    const precision = p === '*' ? Number(take()) : p !== undefined ? Number(p) : undefined;
    const value = take();
    let text: string;
    if (type === 's' || type === 'r' || type === 'a') {
      text = type === 's' ? pyStr(value) : pyRepr(value);
      if (precision !== undefined) text = text.slice(0, precision);
    } else if (type === 'c') text = typeof value === 'string' ? value : String.fromCodePoint(Number(value));
    else if (type === 'x' || type === 'X' || type === 'o') {
      const v = asInt(value as bigint | boolean);
      if (typeof v !== 'bigint') throw new PyError('type', `%${type} format: an integer is required`);
      text = (v < 0n ? '-' : '') + (v < 0n ? -v : v).toString(type === 'o' ? 8 : 16);
      if (type === 'X') text = text.toUpperCase();
    } else text = formatNumber(value, type, precision, flags.includes('#'));
    if (flags.includes('+') && !text.startsWith('-')) text = `+${text}`;
    else if (flags.includes(' ') && !text.startsWith('-')) text = ` ${text}`;
    void whole;
    return pad(text, width, flags.includes('-'), flags.includes('0'));
  });
  if (!Array.isArray(args) || next >= list.length || format.includes('%(')) return out;
  throw new PyError('type', 'not all arguments converted during string formatting');
}

/** `"{…}".format(…)`: positional and named fields, with a format spec of fill, align, sign, width, precision and type. */
function braceFormat(format: string, args: Py[], kwargs: Map<string, Py>): string {
  let auto = 0;
  return format.replace(/\{\{|\}\}|\{([^{}:!]*)(?:![rsa])?(?::([^{}]*))?\}/g, (whole, field: string | undefined, spec: string | undefined) => {
    if (whole === '{{') return '{';
    if (whole === '}}') return '}';
    const name = field ?? '';
    const value = name === '' ? args[auto++] : /^\d+$/.test(name) ? args[Number(name)] : kwargs.get(name);
    if (value === undefined) throw new PyError('key', name || String(auto - 1));
    if (!spec) return pyStr(value);
    const m = /^(?:(.)?([<>^=]))?([-+ ])?(0)?(\d+)?(?:\.(\d+))?([a-zA-Z%])?$/.exec(spec);
    if (!m) throw new PyError('unsupported', `the format "${spec}"`);
    const [, fill, align, sign, zero, w, p, type] = m;
    let text: string;
    if (!type || type === 's') text = typeof value === 'string' || !type ? (p && typeof value === 'string' ? value.slice(0, Number(p)) : p && typeof value === 'number' ? formatNumber(value, 'g', Number(p), false) : pyStr(value)) : pyStr(value);
    else if (type === '%') text = `${formatNumber(toFloat(value) * 100, 'f', p !== undefined ? Number(p) : undefined, false)}%`;
    else text = formatNumber(value, type, p !== undefined ? Number(p) : undefined, false);
    if (sign === '+' && !text.startsWith('-')) text = `+${text}`;
    else if (sign === ' ' && !text.startsWith('-')) text = ` ${text}`;
    const width = w !== undefined ? Number(w) : undefined;
    if (width === undefined || text.length >= width) return text;
    const filler = fill ?? (zero ? '0' : ' ');
    const room = width - text.length;
    const where = align ?? (typeof value === 'string' ? '<' : zero ? '=' : '>');
    if (where === '<') return text + filler.repeat(room);
    if (where === '^') return filler.repeat(Math.floor(room / 2)) + text + filler.repeat(Math.ceil(room / 2));
    if (where === '=') return pad(text, width, false, true);
    return filler.repeat(room) + text;
  });
}

// --- builtins ----------------------------------------------------------------

const fn = (name: string, f: (args: Py[], kwargs: Map<string, Py>) => Py) => new PyFunction(name, f);

function arity(name: string, args: Py[], min: number, max = min): void {
  if (args.length < min || args.length > max) throw new PyError('type', `${name}() takes ${min === max ? min : `${min} to ${max}`} argument(s), ${args.length} given`);
}

/** The items of something that can be gone through: a list, a string's characters, a dict's keys. */
export function iterate(v: Py): Py[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return [...v];
  if (v instanceof PyDict) return v.keys();
  throw new PyError('type', `'${typeName(v)}' object is not iterable`);
}

function toInt(v: Py): bigint {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'boolean') return v ? 1n : 0n;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new PyError('domain', 'cannot convert a float that is not finite to an integer');
    return BigInt(Math.trunc(v));
  }
  if (typeof v === 'string') {
    const n = parseInt10(v);
    if (n === null) throw new PyError('type', `invalid literal for int() with base 10: ${pyRepr(v)}`);
    return n;
  }
  throw new PyError('type', `int() argument must be a string or a number, not '${typeName(v)}'`);
}

function toFloatOf(v: Py): number {
  if (typeof v === 'string') {
    const n = parseFloatPy(v);
    if (n === null) throw new PyError('type', `could not convert string to float: ${pyRepr(v)}`);
    return n;
  }
  return toFloat(v);
}

/** Python's round(): halves to even, an int without digits, a float with them. */
function round(args: Py[]): Py {
  arity('round', args, 1, 2);
  const [x, digits] = args;
  if (digits === undefined || digits === null) {
    if (typeof x === 'bigint' || typeof x === 'boolean') return asInt(x);
    const f = toFloat(x);
    if (!Number.isFinite(f)) throw new PyError('domain', 'cannot round a float that is not finite to an integer');
    const low = Math.floor(f);
    const rest = f - low;
    return BigInt(rest > 0.5 || (rest === 0.5 && low % 2 !== 0) ? low + 1 : low);
  }
  const n = Number(toInt(digits));
  if (typeof x === 'bigint') {
    if (n >= 0) return x;
    const unit = 10n ** BigInt(-n);
    const q = floorDiv(x, unit);
    const r = x - q * unit;
    return (2n * r > unit || (2n * r === unit && q % 2n !== 0n) ? q + 1n : q) * unit;
  }
  const f = toFloat(x);
  if (!Number.isFinite(f) || n > 300) return f;
  if (n < 0) {
    const unit = 10 ** -n;
    return Math.round(f / unit) * unit;
  }
  return Number(f.toFixed(Math.min(n, 100)));
}

function extreme(name: string, args: Py[], pick: (c: number) => boolean): Py {
  const items = args.length === 1 ? iterate(args[0]) : args;
  if (items.length === 0) throw new PyError('type', `${name}() arg is an empty sequence`);
  return items.reduce((best, v) => (pick(compare(v, best)) ? v : best));
}

const unary = (name: string, f: (x: number) => number, domain?: (x: number) => boolean) =>
  fn(name, (args) => {
    arity(name, args, 1);
    const x = toFloat(args[0]);
    if (domain && !domain(x)) throw new PyError('domain', 'math domain error');
    return f(x);
  });

function mathScope(): Record<string, Py> {
  const intOf = (name: string, f: (x: number) => number) =>
    fn(name, (args) => {
      arity(name, args, 1);
      if (typeof args[0] === 'bigint') return args[0];
      const x = toFloat(args[0]);
      if (!Number.isFinite(x)) throw new PyError('domain', `cannot convert a float that is not finite to an integer`);
      return BigInt(f(x));
    });
  return {
    pi: Math.PI,
    e: Math.E,
    tau: 2 * Math.PI,
    inf: Infinity,
    nan: NaN,
    sin: unary('sin', Math.sin),
    cos: unary('cos', Math.cos),
    tan: unary('tan', Math.tan),
    asin: unary('asin', Math.asin, (x) => x >= -1 && x <= 1),
    acos: unary('acos', Math.acos, (x) => x >= -1 && x <= 1),
    atan: unary('atan', Math.atan),
    sinh: unary('sinh', Math.sinh),
    cosh: unary('cosh', Math.cosh),
    tanh: unary('tanh', Math.tanh),
    asinh: unary('asinh', Math.asinh),
    acosh: unary('acosh', Math.acosh, (x) => x >= 1),
    atanh: unary('atanh', Math.atanh, (x) => x > -1 && x < 1),
    sqrt: unary('sqrt', Math.sqrt, (x) => x >= 0),
    cbrt: unary('cbrt', Math.cbrt),
    exp: unary('exp', Math.exp),
    exp2: unary('exp2', (x) => 2 ** x),
    expm1: unary('expm1', Math.expm1),
    log10: unary('log10', Math.log10, (x) => x > 0),
    log2: unary('log2', Math.log2, (x) => x > 0),
    log1p: unary('log1p', Math.log1p, (x) => x > -1),
    fabs: unary('fabs', Math.abs),
    degrees: unary('degrees', (x) => (x * 180) / Math.PI),
    radians: unary('radians', (x) => (x * Math.PI) / 180),
    floor: intOf('floor', Math.floor),
    ceil: intOf('ceil', Math.ceil),
    trunc: intOf('trunc', Math.trunc),
    isnan: fn('isnan', (args) => Number.isNaN(toFloat(args[0]))),
    isinf: fn('isinf', (args) => Math.abs(toFloat(args[0])) === Infinity),
    isfinite: fn('isfinite', (args) => Number.isFinite(toFloat(args[0]))),
    log: fn('log', (args) => {
      arity('log', args, 1, 2);
      const x = toFloat(args[0]);
      if (x <= 0) throw new PyError('domain', 'math domain error');
      if (args.length === 1) return Math.log(x);
      const base = toFloat(args[1]);
      if (base <= 0 || base === 1) throw new PyError(base === 1 ? 'zero' : 'domain', 'math domain error');
      return Math.log(x) / Math.log(base);
    }),
    atan2: fn('atan2', (args) => (arity('atan2', args, 2), Math.atan2(toFloat(args[0]), toFloat(args[1])))),
    pow: fn('pow', (args) => {
      arity('pow', args, 2);
      const [x, y] = args.map(toFloat);
      if (x === 0 && y < 0) throw new PyError('domain', 'math domain error');
      if (x < 0 && !Number.isInteger(y)) throw new PyError('domain', 'math domain error');
      return Math.pow(x, y);
    }),
    fmod: fn('fmod', (args) => {
      arity('fmod', args, 2);
      const [x, y] = args.map(toFloat);
      if (y === 0) throw new PyError('domain', 'math domain error');
      return x % y;
    }),
    copysign: fn('copysign', (args) => (arity('copysign', args, 2), Math.abs(toFloat(args[0])) * (Object.is(Math.sign(toFloat(args[1])), -0) || toFloat(args[1]) < 0 ? -1 : 1))),
    hypot: fn('hypot', (args) => Math.hypot(...args.map(toFloat))),
    isclose: fn('isclose', (args, kw) => {
      arity('isclose', args, 2);
      const [a, b] = args.map(toFloat);
      const rel = kw.has('rel_tol') ? toFloat(kw.get('rel_tol')!) : 1e-9;
      const abs = kw.has('abs_tol') ? toFloat(kw.get('abs_tol')!) : 0;
      return a === b || Math.abs(a - b) <= Math.max(rel * Math.max(Math.abs(a), Math.abs(b)), abs);
    }),
    gcd: fn('gcd', (args) =>
      args.map(toInt).reduce((a, b) => {
        let [x, y] = [a < 0n ? -a : a, b < 0n ? -b : b];
        while (y) [x, y] = [y, x % y];
        return x;
      }, 0n),
    ),
    factorial: fn('factorial', (args) => {
      arity('factorial', args, 1);
      const n = toInt(args[0]);
      if (n < 0n) throw new PyError('domain', 'factorial() not defined for negative values');
      if (n > 1000n) throw new PyError('limit', 'an integer too large');
      let out = 1n;
      for (let i = 2n; i <= n; i++) out *= i;
      return cappedInt(out);
    }),
    fsum: fn('fsum', (args) => iterate(args[0]).map(toFloat).reduce((a, b) => a + b, 0)),
    prod: fn('prod', (args) => iterate(args[0]).reduce((a: Py, b) => binary('*', a, b), 1n)),
    remainder: fn('remainder', (args) => {
      const [x, y] = args.map(toFloat);
      if (y === 0) throw new PyError('domain', 'math domain error');
      const q = x / y;
      let n = Math.round(q);
      if (Math.abs(q - Math.trunc(q)) === 0.5) n = 2 * Math.round(q / 2);
      return x - n * y;
    }),
  };
}

/** A namespace of fixed names, as the `math`, `python` and `xacro` prefixes are. */
export class FixedScope implements PyScope {
  readonly pyScope = true as const;
  constructor(readonly names: Record<string, Py>) {}
  lookupAttr(name: string): Py | undefined {
    return Object.prototype.hasOwnProperty.call(this.names, name) ? this.names[name] : undefined;
  }
}

function builtinScope(): Record<string, Py> {
  const range = fn('range', (args) => {
    arity('range', args, 1, 3);
    const [start, stop, step] = args.length === 1 ? [0n, toInt(args[0]), 1n] : [toInt(args[0]), toInt(args[1]), args.length === 3 ? toInt(args[2]) : 1n];
    if (step === 0n) throw new PyError('type', 'range() arg 3 must not be zero');
    const out: Py[] = [];
    for (let i = start; step > 0n ? i < stop : i > stop; i += step) {
      out.push(i);
      if (out.length > MAX_LENGTH) throw new PyError('limit', 'a value too long');
    }
    return out;
  });
  return {
    True: true,
    False: false,
    None: null,
    len: fn('len', (args) => {
      arity('len', args, 1);
      const v = args[0];
      if (typeof v === 'string') return BigInt([...v].length);
      if (Array.isArray(v)) return BigInt(v.length);
      if (v instanceof PyDict) return BigInt(v.entries.size);
      throw new PyError('type', `object of type '${typeName(v)}' has no len()`);
    }),
    str: fn('str', (args) => (args.length === 0 ? '' : pyStr(args[0]))),
    repr: fn('repr', (args) => (arity('repr', args, 1), pyRepr(args[0]))),
    float: fn('float', (args) => (args.length === 0 ? 0 : toFloatOf(args[0]))),
    int: fn('int', (args) => {
      if (args.length === 0) return 0n;
      if (args.length === 2) {
        const text = String(args[0]).trim().toLowerCase().replace(/_/g, '');
        const base = Number(toInt(args[1]));
        const digits = base === 16 ? text.replace(/^0x/, '') : base === 8 ? text.replace(/^0o/, '') : base === 2 ? text.replace(/^0b/, '') : text;
        if (!/^[0-9a-z]+$/.test(digits) || [...digits].some((d) => parseInt(d, 36) >= base)) throw new PyError('type', `invalid literal for int() with base ${base}`);
        return [...digits].reduce((acc, d) => acc * BigInt(base) + BigInt(parseInt(d, 36)), 0n);
      }
      return toInt(args[0]);
    }),
    bool: fn('bool', (args) => (args.length === 0 ? false : truthy(args[0]))),
    list: fn('list', (args) => (args.length === 0 ? [] : [...iterate(args[0])])),
    tuple: fn('tuple', (args) => (args.length === 0 ? [] : [...iterate(args[0])])),
    dict: fn('dict', (args, kw) => {
      const out = new PyDict();
      if (args[0] instanceof PyDict) for (const [k, v] of args[0].entries.values()) out.set(k, v);
      else if (args[0] !== undefined)
        for (const pair of iterate(args[0])) {
          const kv = iterate(pair);
          out.set(kv[0], kv[1]);
        }
      for (const [k, v] of kw) out.set(k, v);
      return out;
    }),
    min: fn('min', (args) => extreme('min', args, (c) => c < 0)),
    max: fn('max', (args) => extreme('max', args, (c) => c > 0)),
    abs: fn('abs', (args) => {
      arity('abs', args, 1);
      const v = args[0];
      if (typeof v === 'bigint') return v < 0n ? -v : v;
      if (typeof v === 'boolean') return v ? 1n : 0n;
      return Math.abs(toFloat(v));
    }),
    round: fn('round', round),
    sum: fn('sum', (args) => iterate(args[0]).reduce((a: Py, b) => binary('+', a, b), args[1] ?? 0n)),
    sorted: fn('sorted', (args, kw) => {
      const out = [...iterate(args[0])].sort(compare);
      return kw.get('reverse') !== undefined && truthy(kw.get('reverse')!) ? out.reverse() : out;
    }),
    reversed: fn('reversed', (args) => [...iterate(args[0])].reverse()),
    range,
    any: fn('any', (args) => iterate(args[0]).some(truthy)),
    all: fn('all', (args) => iterate(args[0]).every(truthy)),
    enumerate: fn('enumerate', (args) => iterate(args[0]).map((v, i): Py => [BigInt(i) + (args[1] === undefined ? 0n : toInt(args[1])), v])),
    zip: fn('zip', (args) => {
      const lists = args.map(iterate);
      const n = Math.min(...lists.map((l) => l.length));
      return Array.from({ length: Number.isFinite(n) ? n : 0 }, (_, i) => lists.map((l) => l[i]));
    }),
    map: fn('map', (args) => {
      const f = args[0];
      if (!(f instanceof PyFunction)) throw new PyError('type', `'${typeName(f)}' object is not callable`);
      const lists = args.slice(1).map(iterate);
      const n = Math.min(...lists.map((l) => l.length));
      return Array.from({ length: Number.isFinite(n) ? n : 0 }, (_, i) => f.fn(lists.map((l) => l[i]), new Map()));
    }),
    filter: fn('filter', (args) => iterate(args[1]).filter((v) => (args[0] === null ? truthy(v) : truthy(call(args[0], [v], new Map()))))),
    divmod: fn('divmod', (args) => [binary('//', args[0], args[1]), binary('%', args[0], args[1])]),
    ord: fn('ord', (args) => BigInt(String(args[0]).codePointAt(0) ?? 0)),
    chr: fn('chr', (args) => String.fromCodePoint(Number(toInt(args[0])))),
    isinstance: fn('isinstance', () => {
      throw new PyError('unsupported', 'isinstance()');
    }),
  };
}

/** The names every expression sees (xacro's own `xacro.` functions are added by the expander). */
export function globalNames(): Record<string, Py> {
  const math = mathScope();
  const builtins = builtinScope();
  return { ...math, ...builtins, math: new FixedScope(math), python: new FixedScope(builtins) };
}

// --- evaluation --------------------------------------------------------------

/** How names are looked up: undefined for a name that is not defined. */
export type Lookup = (name: string) => Py | undefined;

function call(f: Py, args: Py[], kwargs: Map<string, Py>): Py {
  if (f instanceof PyFunction) return f.fn(args, kwargs);
  throw new PyError('type', `'${typeName(f)}' object is not callable`);
}

const method = (name: string, f: (args: Py[], kwargs: Map<string, Py>) => Py) => fn(name, f);

function stringMethod(s: string, name: string): Py | undefined {
  const str = (v: Py | undefined, fallback?: string): string => (v === undefined || v === null ? (fallback ?? '') : String(v));
  switch (name) {
    case 'upper':
      return method(name, () => s.toUpperCase());
    case 'lower':
      return method(name, () => s.toLowerCase());
    case 'strip':
    case 'lstrip':
    case 'rstrip':
      return method(name, (args) => {
        const chars = args[0] === undefined || args[0] === null ? null : String(args[0]);
        const isStripped = (c: string) => (chars === null ? /\s/.test(c) : chars.includes(c));
        let a = 0;
        let b = s.length;
        if (name !== 'rstrip') while (a < b && isStripped(s[a])) a++;
        if (name !== 'lstrip') while (b > a && isStripped(s[b - 1])) b--;
        return s.slice(a, b);
      });
    case 'split':
      return method(name, (args) => {
        const sep = args[0];
        if (sep === undefined || sep === null) return s.split(/\s+/).filter(Boolean);
        if (sep === '') throw new PyError('type', 'empty separator');
        return s.split(String(sep));
      });
    case 'join':
      return method(name, (args) => cappedLength(iterate(args[0]).map((v) => {
        if (typeof v !== 'string') throw new PyError('type', 'sequence item: expected str instance');
        return v;
      }).join(s)));
    case 'replace':
      return method(name, (args) => cappedLength(s.split(str(args[0])).join(str(args[1]))));
    case 'startswith':
      return method(name, (args) => s.startsWith(str(args[0])));
    case 'endswith':
      return method(name, (args) => s.endsWith(str(args[0])));
    case 'find':
      return method(name, (args) => BigInt(s.indexOf(str(args[0]))));
    case 'count':
      return method(name, (args) => BigInt(s.split(str(args[0])).length - 1));
    case 'format':
      return method(name, (args, kwargs) => braceFormat(s, args, kwargs));
    case 'capitalize':
      return method(name, () => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
    case 'title':
      return method(name, () => s.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()));
    case 'isdigit':
      return method(name, () => s.length > 0 && /^\d+$/.test(s));
  }
  return undefined;
}

function attribute(o: Py, name: string): Py {
  if (name.startsWith('__')) throw new PyError('unsupported', `"${name}"`);
  if (isScope(o)) {
    const v = o.lookupAttr(name);
    if (v === undefined) throw new PyError('name', name);
    return v;
  }
  if (o instanceof PyDict) {
    if (o.dotted && o.has(name)) return o.get(name)!;
    switch (name) {
      case 'get':
        return method(name, (args) => o.get(args[0]) ?? args[1] ?? null);
      case 'keys':
        return method(name, () => o.keys());
      case 'values':
        return method(name, () => [...o.entries.values()].map(([, v]) => v));
      case 'items':
        return method(name, () => [...o.entries.values()].map(([k, v]): Py => [k, v]));
    }
    if (o.dotted) throw new PyError('key', name);
  }
  if (typeof o === 'string') {
    const m = stringMethod(o, name);
    if (m) return m;
  }
  if (Array.isArray(o)) {
    if (name === 'index') return method(name, (args) => {
      const i = o.findIndex((v) => pyEquals(v, args[0]));
      if (i < 0) throw new PyError('key', pyRepr(args[0]));
      return BigInt(i);
    });
    if (name === 'count') return method(name, (args) => BigInt(o.filter((v) => pyEquals(v, args[0])).length));
  }
  if (typeof o === 'bigint' || typeof o === 'number') {
    if (name === 'real') return o;
    if (name === 'is_integer' && typeof o === 'number') return method(name, () => Number.isInteger(o));
  }
  throw new PyError('type', `'${typeName(o)}' object has no attribute '${name}'`);
}

function sliceOf<T>(seq: T[], lo: Py, hi: Py, step: Py): T[] {
  const n = seq.length;
  const k = step === null ? 1 : Number(toInt(step));
  if (k === 0) throw new PyError('type', 'slice step cannot be zero');
  const clamp = (v: Py, fallback: number): number => {
    if (v === null) return fallback;
    let i = Number(toInt(v));
    if (i < 0) i += n;
    return k > 0 ? Math.min(Math.max(i, 0), n) : Math.min(Math.max(i, -1), n - 1);
  };
  const out: T[] = [];
  const start = clamp(lo, k > 0 ? 0 : n - 1);
  const stop = clamp(hi, k > 0 ? n : -1);
  for (let i = start; k > 0 ? i < stop : i > stop; i += k) out.push(seq[i]);
  return out;
}

function index(o: Py, i: Py): Py {
  if (o instanceof PyDict) {
    const v = o.get(i);
    if (v === undefined) throw new PyError('key', pyRepr(i));
    return v;
  }
  if (typeof o === 'string' || Array.isArray(o)) {
    const seq = typeof o === 'string' ? [...o] : o;
    if (typeof i !== 'bigint' && typeof i !== 'boolean') throw new PyError('type', `indices must be integers, not ${typeName(i)}`);
    let k = Number(asInt(i));
    if (k < 0) k += seq.length;
    if (k < 0 || k >= seq.length) throw new PyError('key', 'index out of range');
    return seq[k];
  }
  if (isScope(o) && typeof i === 'string') return attribute(o, i);
  throw new PyError('type', `'${typeName(o)}' object is not subscriptable`);
}

function evaluate(node: Node, lookup: Lookup): Py {
  switch (node.t) {
    case 'lit':
      return node.v;
    case 'name': {
      if (node.n.startsWith('__')) throw new PyError('unsupported', `"${node.n}"`);
      const v = lookup(node.n);
      if (v === undefined) throw new PyError('name', node.n);
      return v;
    }
    case 'attr':
      return attribute(evaluate(node.o, lookup), node.n);
    case 'index': {
      const o = evaluate(node.o, lookup);
      if (node.i.t === 'slice') {
        const s = node.i;
        const [lo, hi, step] = [s.lo, s.hi, s.step].map((p) => (p ? evaluate(p, lookup) : null));
        if (typeof o === 'string') return sliceOf([...o], lo, hi, step).join('');
        if (Array.isArray(o)) return sliceOf(o, lo, hi, step);
        throw new PyError('type', `'${typeName(o)}' object is not subscriptable`);
      }
      return index(o, evaluate(node.i, lookup));
    }
    case 'call': {
      const f = evaluate(node.f, lookup);
      const args = node.args.map((a) => evaluate(a, lookup));
      const kwargs = new Map(node.kw.map(([k, v]) => [k, evaluate(v, lookup)]));
      return call(f, args, kwargs);
    }
    case 'list':
      return node.items.map((a) => evaluate(a, lookup));
    case 'dict': {
      const out = new PyDict();
      for (const [k, v] of node.entries) out.set(evaluate(k, lookup), evaluate(v, lookup));
      return out;
    }
    case 'unary': {
      const a = evaluate(node.a, lookup);
      if (node.op === 'not') return !truthy(a);
      if (!isNumeric(a)) throw new PyError('type', `bad operand type for unary ${node.op}: '${typeName(a)}'`);
      const x = asInt(a);
      if (node.op === '+') return x;
      if (node.op === '-') return typeof x === 'bigint' ? -x : -x;
      if (typeof x !== 'bigint') throw new PyError('type', "bad operand type for unary ~: 'float'");
      return ~x;
    }
    case 'bin':
      return binary(node.op, evaluate(node.a, lookup), evaluate(node.b, lookup));
    case 'cmp': {
      let left = evaluate(node.first, lookup);
      for (const [op, rightNode] of node.rest) {
        const right = evaluate(rightNode, lookup);
        if (!compareOp(op, left, right)) return false;
        left = right;
      }
      return true;
    }
    case 'and': {
      const a = evaluate(node.a, lookup);
      return truthy(a) ? evaluate(node.b, lookup) : a;
    }
    case 'or': {
      const a = evaluate(node.a, lookup);
      return truthy(a) ? a : evaluate(node.b, lookup);
    }
    case 'if':
      return truthy(evaluate(node.c, lookup)) ? evaluate(node.a, lookup) : evaluate(node.b, lookup);
  }
}

/** Works out a Python expression, names looked up through `lookup`. Throws a PyError when it cannot. */
export function pyEval(src: string, lookup: Lookup): Py {
  return evaluate(parse(src), lookup);
}
