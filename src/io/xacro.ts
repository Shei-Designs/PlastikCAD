// Xacro, expanded here as the `xacro` tool expands it (version 2, in order):
// properties, arguments, macros with their defaults and blocks, conditions,
// includes with their namespaces, `xacro:element` and `xacro:attribute`,
// `${…}` expressions (see pyexpr.ts) and `$(…)` substitutions. The rules,
// down to when a property is worked out and in which scope a macro's body is
// read, follow xacro's own code, so that a description comes out as `xacro`
// would write it. A file the description includes or loads is looked for
// among the files given, by the end of its path; the ones that are not there
// are listed, for the caller to fetch, and the description is expanded again
// with them.
import { tr } from '../i18n';
import type { Companion } from './import';
import { findCompanion, meshPath } from './packagePath';
import { FixedScope, PyDict, PyError, PyFunction, PyOpaque, globalNames, parseFloatPy, parseInt10, pyEval, pyStr, toFloat, truthy } from './pyexpr';
import type { Py, PyScope } from './pyexpr';
import { readYaml } from './yaml';
import { xmlTree } from './xml';
import type { XmlElement } from './xml';

/** Macros within macros, past which the expansion is refused: what a description calling itself without end comes to. */
const MAX_NESTING = 200;
/** Files within files. */
const MAX_INCLUDES = 64;
/** Elements the expansion may make, all told. */
const MAX_ELEMENTS = 500_000;

export interface Expanded {
  /** The description as plain URDF; null when files it needs are missing. */
  root: XmlElement | null;
  /** The files it includes or loads that were not given, as the description names them. */
  missing: string[];
  /** The arguments it asks for that have no value: no default and none given. The description is null while there are any. */
  unset: string[];
  /** The arguments it declares, in the order met, with their default as written (null for none). */
  declared: Map<string, string | null>;
  warnings: string[];
}

/** Whether a document is a xacro: it declares the namespace or uses one of its elements. */
export function isXacro(root: XmlElement): boolean {
  const uses = (el: XmlElement): boolean => el.name.startsWith('xacro:') || el.children.some(uses);
  return Object.keys(root.attrs).some((a) => a.startsWith('xmlns:xacro')) || uses(root);
}

/** The errors this file raises for the user, set apart from faults in the code. */
const ours = new WeakSet<Error>();
function fail(message: string): never {
  const e = new Error(message);
  ours.add(e);
  throw e;
}

interface Macro {
  body: XmlElement;
  params: string[];
  /** Per parameter with a default: the name to take from the caller when `^` asks for it, and the default text. */
  defaults: Map<string, [string | null, string | null]>;
}

/**
 * A scope of properties (or of macros), as xacro's `Table`: a value is kept as written and worked out the first
 * time it is used, in the scope it was defined in; a name not found here is looked for in the scope around.
 */
class Table implements PyScope {
  readonly pyScope = true as const;
  private readonly values = new Map<string, Py>();
  private readonly unevaluated = new Set<string>();
  private readonly resolving: string[] = [];

  constructor(
    private readonly x: Expansion,
    readonly parent: Table | null,
    /** The names every expression sees, at the root of the property scopes; none for macros. */
    private readonly globals: Record<string, Py> | null,
    /** A namespace made by an include's `ns`, whose names are also reached as `ns.name`. */
    readonly namespace = false,
  ) {}

  has(key: string): boolean {
    if (this.values.has(key)) return true;
    if (this.parent) return this.parent.has(key);
    return !!this.globals && Object.prototype.hasOwnProperty.call(this.globals, key);
  }

  get(key: string): Py | undefined {
    if (this.values.has(key)) return this.resolve(key);
    if (this.parent) return this.parent.get(key);
    return this.globals && Object.prototype.hasOwnProperty.call(this.globals, key) ? this.globals[key] : undefined;
  }

  lookupAttr(name: string): Py | undefined {
    return this.get(name);
  }

  /** Defined here, not in a scope around: `dict.get`. */
  own(key: string): Py | undefined {
    return this.values.get(key);
  }

  private resolve(key: string): Py {
    if (this.unevaluated.has(key)) {
      if (this.resolving.includes(key)) fail(tr('Property "{name}" is defined by way of itself.', { name: key }));
      this.resolving.push(key);
      try {
        this.values.set(key, literal(this.x.evalText(this.values.get(key) as string, this)));
        this.unevaluated.delete(key);
      } finally {
        this.resolving.pop();
      }
    }
    return this.values.get(key)!;
  }

  set(key: string, value: Py, unevaluated: boolean): void {
    const v = literal(value);
    this.values.set(key, v);
    if (unevaluated && typeof v === 'string') this.unevaluated.add(key);
    else this.unevaluated.delete(key);
  }

  delete(key: string): void {
    for (let t: Table | null = this; t; t = t.parent) {
      t.values.delete(key);
      t.unevaluated.delete(key);
    }
  }

  /** The outermost scope of properties: the document's. */
  top(): Table {
    let t: Table = this;
    while (t.parent) t = t.parent;
    return t;
  }
}

/** A value as xacro stores it: a string that reads as a number or a boolean becomes one; one in single quotes loses them. */
function literal(value: Py): Py {
  if (typeof value !== 'string') return value;
  if (value.length >= 2 && value[0] === "'" && value[value.length - 1] === "'") return value.slice(1, -1);
  if (value.includes('_')) return value;
  const int = parseInt10(value);
  if (int !== null) return int;
  const float = parseFloatPy(value);
  if (float !== null) return float;
  if (value === 'true' || value === 'True') return true;
  if (value === 'false' || value === 'False') return false;
  return value;
}

/** A condition's value as xacro reads it: true, false, or a number standing for one. */
function boolean(value: Py, condition: string): boolean {
  if (typeof value === 'string') {
    if (value === 'true' || value === 'True') return true;
    if (value === 'false' || value === 'False') return false;
    const n = parseInt10(value);
    if (n === null) fail(tr('The xacro condition "{condition}" comes to "{value}", which is neither true nor false.', { condition, value }));
    return n !== 0n;
  }
  return truthy(value);
}

const clone = (el: XmlElement): XmlElement => ({ name: el.name, attrs: { ...el.attrs }, children: el.children.map(clone), text: el.text });

/** Folder of a path as the expansion keeps them (relative to the first file's folder, or `package://pkg/…`), "." for the first file's. */
function folderOf(path: string): string {
  const at = path.lastIndexOf('/');
  if (at < 0) return '.';
  return path.slice(0, at) || '/';
}
const isAbsolute = (path: string): boolean => path.startsWith('/') || /^[a-z][a-z0-9+.-]*:\/\//i.test(path) || /^[a-z]:[\\/]/i.test(path);

/** A path with `.` and `x/..` worked out, the `..` that climb above where it starts kept. */
function tidyPath(path: string): string {
  const scheme = /^([a-z][a-z0-9+.-]*:\/\/[^/]*\/?)(.*)$/i.exec(path);
  const head = scheme ? scheme[1] : path.startsWith('/') ? '/' : '';
  const parts: string[] = [];
  for (const part of (scheme ? scheme[2] : path).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' && parts.length && parts[parts.length - 1] !== '..') parts.pop();
    else if (part !== '..' || !head) parts.push(part);
  }
  return head + parts.join('/');
}

/** One expansion of a description: its arguments, the files it is in, what it has made so far. */
class Expansion {
  readonly args = new Map<string, string>();
  readonly files: string[];
  readonly missing = new Set<string>();
  readonly unset = new Set<string>();
  readonly declared = new Map<string, string | null>();
  readonly warnings: string[] = [];
  private nesting = 0;
  private elements = 0;
  readonly globals: Record<string, Py>;

  constructor(
    rootPath: string,
    private readonly companions: Companion[],
  ) {
    this.files = [rootPath];
    const say = (): Py => '';
    const xacro: Record<string, Py> = {
      arg: new PyFunction('arg', (a) => {
        const name = String(a[0]);
        const v = this.args.get(name);
        if (v !== undefined) return v;
        // An argument with no value is asked of the user; the rest is only gone through to find the others.
        this.unset.add(name);
        return '';
      }),
      load_yaml: new PyFunction('load_yaml', (a) => this.loadYaml(pyStr(a[0]))),
      abs_filename: new PyFunction('abs_filename', (a) => this.absolute(pyStr(a[0]))),
      dotify: new PyFunction('dotify', (a) => {
        const out = new PyDict(true);
        if (a[0] instanceof PyDict) for (const [k, v] of a[0].entries.values()) out.set(k, v);
        return out;
      }),
      tokenize: new PyFunction('tokenize', (a, kw) => {
        const sep = a[1] ?? kw.get('sep') ?? ',; ';
        const skip = a[2] ?? kw.get('skip_empty') ?? true;
        const parts = pyStr(a[0]).split(new RegExp(`[${pyStr(sep).replace(/[\]\\^-]/g, '\\$&')}]`));
        return truthy(skip) ? parts.filter(Boolean) : parts;
      }),
      message: new PyFunction('message', say),
      warning: new PyFunction('warning', say),
      error: new PyFunction('error', say),
      print_location: new PyFunction('print_location', say),
      fatal: new PyFunction('fatal', (a) => {
        throw new PyError('fatal', a.map(pyStr).join(' '));
      }),
    };
    this.globals = { ...globalNames(), xacro: new FixedScope(xacro), load_yaml: xacro.load_yaml, abs_filename: xacro.abs_filename, dotify: xacro.dotify };
  }

  /** Whether faults are let pass: once a file or an argument is missing, the rest is only gone through to find the others. */
  get lenient(): boolean {
    return this.missing.size > 0 || this.unset.size > 0;
  }

  /** Runs `f`; once a file is missing, a fault of the description gives `fallback` instead. */
  private guard<T>(f: () => T, fallback: T): T {
    try {
      return f();
    } catch (e) {
      if (this.lenient && e instanceof Error && ours.has(e)) return fallback;
      throw e;
    }
  }

  private count(n: number): void {
    this.elements += n;
    if (this.elements > MAX_ELEMENTS) fail(tr('This xacro file expands to more than can be read.'));
  }

  // --- paths and files --------------------------------------------------------

  private get file(): string {
    return this.files[this.files.length - 1];
  }

  /** A file name as xacro takes it: beside the file being read, unless it is absolute. */
  absolute(spec: string): string {
    if (isAbsolute(spec)) return tidyPath(spec);
    const folder = folderOf(this.file);
    return tidyPath(folder === '.' ? spec : `${folder}/${spec}`);
  }

  /**
   * The file given that a path names: in a package path, one under a folder of the package's name first (several
   * packages may each have a `urdf/robot.xacro`), else the one whose path ends the same way.
   */
  private find(path: string): Companion | undefined {
    const pkg = /^package:\/\/([^/]+)\//i.exec(path)?.[1];
    if (pkg) {
      const wanted = `${pkg}/${meshPath(path)}`.toLowerCase();
      const exact = this.companions.find((c) => {
        const name = c.name.replace(/\\/g, '/').toLowerCase();
        return name === wanted || name.endsWith(`/${wanted}`);
      });
      if (exact) return exact;
    }
    return findCompanion(this.companions, path);
  }

  /** The bytes of a file the description names, or null after noting it as missing. */
  private read(path: string): Uint8Array | null {
    const found = this.find(path);
    if (found) return found.bytes;
    this.missing.add(path);
    return null;
  }

  private loadYaml(name: string): Py {
    const path = this.absolute(name);
    const bytes = this.read(path);
    if (!bytes) fail(tr('"{file}" did not come along.', { file: baseName(path) }));
    try {
      return readYaml(new TextDecoder().decode(bytes), (expression) => toFloat(pyEval(expression, (n) => this.globals[n])));
    } catch (e) {
      if (e instanceof PyError) throw e;
      fail(tr('"{file}" could not be read: {reason}', { file: baseName(path), reason: e instanceof Error ? e.message : String(e) }));
    }
  }

  // --- text --------------------------------------------------------------------

  /** Text with its `${…}` and `$(…)` worked out: the value itself when the text is one of them alone, else a string. */
  evalText(text: string, symbols: Table): Py {
    const results: Py[] = [];
    let rest = text;
    while (rest.length) {
      let m: RegExpExecArray | null;
      if ((m = /^\$\$+[{(]/.exec(rest))) results.push(m[0].slice(1));
      else if ((m = /^\$\{[^}]*\}/.exec(rest))) results.push(this.expression(m[0].slice(2, -1), symbols));
      else if ((m = /^\$\([^)]*\)/.exec(rest))) results.push(this.substitution(`$(${pyStr(this.evalText(m[0].slice(2, -1), symbols))})`, symbols));
      else if ((m = /^(?:[^$]+|\$[^{($]+|\$$)/.exec(rest))) results.push(m[0]);
      else fail(tr('The xacro text "{text}" has a "$" that opens nothing.', { text }));
      rest = rest.slice(m[0].length);
    }
    return results.length === 1 ? results[0] : results.map(pyStr).join('');
  }

  private expression(source: string, symbols: Table): Py {
    const text = pyStr(this.evalText(source, symbols));
    try {
      return pyEval(text, (name) => symbols.get(name));
    } catch (e) {
      if (e instanceof PyError) explain(e, source);
      throw e;
    }
  }

  /** `$(…)`: an argument, a package's folder, the file's folder, an environment variable, or `$(eval …)`. */
  private substitution(whole: string, symbols: Table): Py {
    void symbols;
    if (whole === '$(cwd)') return '.';
    if (whole.startsWith('$(eval ') && whole.endsWith(')')) {
      const source = whole.slice(7, -1);
      const functions: Record<string, Py> = {
        ...this.globals,
        true: true,
        false: false,
        arg: new PyFunction('arg', (a) => auto(this.arg(pyStr(a[0])))),
        dirname: new PyFunction('dirname', () => folderOf(this.file)),
        find: new PyFunction('find', (a) => `package://${pyStr(a[0])}`),
        env: new PyFunction('env', (a) => this.env(pyStr(a[0]))),
        optenv: new PyFunction('optenv', (a) => (a.length > 1 ? pyStr(a[1]) : '')),
      };
      if (source.includes('__')) fail(tr('The xacro file uses "{command}", which cannot be read.', { command: whole }));
      try {
        return pyStr(pyEval(source, (name) => (Object.prototype.hasOwnProperty.call(functions, name) ? functions[name] : this.args.has(name) ? auto(this.args.get(name)!) : undefined)));
      } catch (e) {
        if (e instanceof PyError) explain(e, source);
        throw e;
      }
    }
    const words = whole.slice(2, -1).split(' ').filter(Boolean);
    const [command, ...rest] = words;
    switch (command) {
      case 'arg':
        if (rest.length !== 1) break;
        return this.arg(rest[0]);
      case 'find':
        if (rest.length !== 1) break;
        return `package://${rest[0]}`;
      case 'dirname':
        return folderOf(this.file);
      case 'env':
        if (rest.length !== 1) break;
        return this.env(rest[0]);
      case 'optenv':
        if (rest.length === 0) break;
        return rest.slice(1).join(' ');
    }
    fail(tr('The xacro file uses "{command}", which cannot be read.', { command: whole }));
  }

  private arg(name: string): string {
    const v = this.args.get(name);
    if (v !== undefined) return v;
    this.unset.add(name);
    return '';
  }

  private env(name: string): string {
    const warning = tr('The xacro file reads the environment variable "{name}", which the app does not have; it was left empty.', { name });
    if (!this.warnings.includes(warning)) this.warnings.push(warning);
    return '';
  }

  // --- elements ----------------------------------------------------------------

  /** Expands an element in place: its attributes, then its children in order, as xacro's `eval_all`. */
  evalAll(node: XmlElement, macros: Table, symbols: Table): void {
    for (const [name, value] of Object.entries(node.attrs)) {
      if (name.startsWith('xacro:')) delete node.attrs[name];
      else node.attrs[name] = this.guard(() => pyStr(this.evalText(value, symbols)), '');
    }
    delete node.attrs['xmlns:xacro'];
    if (node.text) node.text = this.guard(() => pyStr(this.evalText(node.text, symbols)), '');
    const out: XmlElement[] = [];
    const queue = node.children;
    for (let i = 0; i < queue.length; i++) {
      const child = queue[i];
      const placed = this.guard(() => this.evalChild(child, node, macros, symbols), []);
      for (const p of placed) {
        if (typeof p === 'string') node.text += p;
        else out.push(p);
      }
    }
    node.children = out;
  }

  /** What a child element becomes in its parent: itself, what it expands to, or nothing; text it brings is a string. */
  private evalChild(node: XmlElement, parent: XmlElement, macros: Table, symbols: Table): (XmlElement | string)[] {
    const content = (el: XmlElement): (XmlElement | string)[] => [...(el.text ? [el.text] : []), ...el.children];
    for (;;) {
      const tag = node.name;
      if (!tag.startsWith('xacro:')) {
        this.evalAll(node, macros, symbols);
        return [node];
      }
      const attrs = node.attrs;
      const required = (...names: string[]): string[] =>
        names.map((name) => {
          if (attrs[name] === undefined) fail(tr('<{tag}> has no "{attribute}" attribute.', { tag, attribute: name }));
          return attrs[name];
        });
      switch (tag) {
        case 'xacro:insert_block': {
          const [name] = required('name');
          const multi = symbols.has(`**${name}`);
          if (!multi && !symbols.has(`*${name}`)) fail(tr('The xacro file inserts block "{name}", which is not defined.', { name }));
          const held = symbols.get(multi ? `**${name}` : `*${name}`);
          const block = clone((held as PyOpaque).value as XmlElement);
          this.count(countOf(block));
          this.evalAll(block, macros, symbols);
          return multi ? content(block) : [block];
        }
        case 'xacro:include':
          return this.include(node, macros, symbols);
        case 'xacro:property':
          this.property(node, symbols);
          return [];
        case 'xacro:macro':
          this.macro(node, macros);
          return [];
        case 'xacro:arg': {
          const [name] = required('name');
          const fallback = node.attrs.default;
          if (!this.declared.has(name)) this.declared.set(name, fallback ?? null);
          if (fallback !== undefined && !this.args.has(name)) this.args.set(name, pyStr(this.evalText(fallback, symbols)));
          return [];
        }
        case 'xacro:element': {
          const [name] = required('xacro:name');
          const made = pyStr(this.evalText(name, symbols));
          if (!made) fail(tr('<xacro:element> is given an empty name.'));
          delete attrs['xacro:name'];
          node.name = made;
          continue;
        }
        case 'xacro:attribute': {
          const [name, value] = required('name', 'value').map((a) => this.evalText(a, symbols));
          if (!pyStr(name)) fail(tr('<xacro:attribute> is given an empty name.'));
          parent.attrs[pyStr(name)] = pyStr(value);
          return [];
        }
        case 'xacro:if':
        case 'xacro:unless': {
          const [condition] = required('value');
          let keep = boolean(this.evalText(condition, symbols), condition);
          if (tag === 'xacro:unless') keep = !keep;
          if (!keep) return [];
          this.evalAll(node, macros, symbols);
          return content(node);
        }
        default:
          return this.call(node, macros, symbols);
      }
    }
  }

  private property(node: XmlElement, table: Table): void {
    const { name: rawName, value: rawValue, default: fallback, remove: rawRemove, scope, lazy_eval: rawLazy } = node.attrs;
    if (rawName === undefined) fail(tr('<{tag}> has no "{attribute}" attribute.', { tag: node.name, attribute: 'name' }));
    const name = pyStr(this.evalText(rawName, table));
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || name.startsWith('__')) fail(tr('"{name}" cannot name a xacro property.', { name }));
    const remove = boolean(this.evalText(rawRemove ?? 'false', table), rawRemove ?? 'false');
    if (remove) {
      if (table.has(name)) table.delete(name);
      return;
    }
    let value: Py | undefined = rawValue;
    let key = name;
    if (fallback !== undefined && rawValue === undefined) {
      if (table.has(name)) return;
      value = fallback;
    }
    if (value === undefined) {
      key = `**${name}`;
      value = new PyOpaque('block', node);
    }
    let lazy = boolean(this.evalText(rawLazy ?? 'true', table), rawLazy ?? 'true');
    let target = table;
    if (scope === 'global') {
      target = table.top();
      lazy = false;
    } else if (scope === 'parent') {
      if (!table.parent) {
        this.warnings.push(tr('Property "{name}" is set for the scope above, and there is none; it was left out.', { name }));
        return;
      }
      target = table.parent;
      lazy = false;
      if (!table.namespace) while (target.namespace && target.parent) target = target.parent;
    }
    if (!lazy && typeof value === 'string') value = this.evalText(value, table);
    target.set(key, value, lazy);
  }

  private macro(node: XmlElement, macros: Table): void {
    let name = node.attrs.name;
    if (name === undefined) fail(tr('<{tag}> has no "{attribute}" attribute.', { tag: node.name, attribute: 'name' }));
    if (name.startsWith('xacro:')) name = name.slice(6);
    if (name === 'call' || name.includes('.')) fail(tr('"{name}" cannot name a xacro macro.', { name }));
    const macro: Macro = { body: node, params: [], defaults: new Map() };
    let params = node.attrs.params ?? '';
    while (params.trim()) {
      const m = MACRO_ARG.exec(params);
      if (m) {
        const [, param, forward, fallback, rest] = m;
        macro.params.push(param);
        macro.defaults.set(param, [forward ? param : null, fallback || null]);
        params = rest;
      } else {
        const [param, ...rest] = params.trimStart().split(/\s+/);
        macro.params.push(param);
        params = rest.join(' ');
      }
    }
    macros.set(name, new PyOpaque('macro', macro), false);
  }

  /** A macro called: its body expanded in a scope of its own, which sees the caller's. */
  private call(node: XmlElement, macros: Table, symbols: Table): (XmlElement | string)[] {
    if (node.name === 'xacro:call') {
      const name = node.attrs.macro;
      if (!name) fail(tr('<{tag}> has no "{attribute}" attribute.', { tag: node.name, attribute: 'macro' }));
      delete node.attrs.macro;
      node.name = `xacro:${pyStr(this.evalText(name, symbols))}`;
    }
    const fullName = node.name.slice(6);
    const found = resolveMacro(fullName, macros, symbols);
    if (!found) fail(tr('The xacro file uses macro "{name}", which it does not define.', { name: fullName }));
    const [scopeMacros, scopeSymbols, macro] = found;
    if (++this.nesting > MAX_NESTING) fail(tr('The xacro macros call each other too deeply to read.'));
    try {
      const body = clone(macro.body);
      this.count(countOf(body));
      const local = new Table(this, scopeSymbols, null);
      const localMacros = new Table(this, scopeMacros, null);
      const params = [...macro.params];
      for (const [name, value] of Object.entries(node.attrs)) {
        const at = params.indexOf(name);
        if (at < 0) fail(tr('Macro "{macro}" has no parameter "{name}".', { macro: fullName, name }));
        params.splice(at, 1);
        local.set(name, this.evalText(value, symbols), false);
        node.attrs[name] = '';
      }
      // The blocks it is given are expanded where it is called.
      this.evalAll(node, macros, symbols);
      const blocks = [...node.children];
      for (const param of [...params]) {
        if (!param.startsWith('*')) continue;
        const block = blocks.shift();
        if (!block) fail(tr('Macro "{macro}" is given fewer blocks than it takes.', { macro: fullName }));
        params.splice(params.indexOf(param), 1);
        local.set(param, new PyOpaque('block', block), true);
      }
      if (blocks.length) fail(tr('Macro "{macro}" is given more blocks than it takes.', { macro: fullName }));
      for (const param of [...params]) {
        if (param.startsWith('*')) continue;
        const spec = macro.defaults.get(param);
        if (!spec || (spec[0] === null && spec[1] === null)) continue;
        const [forward, fallback] = spec;
        let value: Py;
        if (forward !== null && symbols.has(forward)) value = symbols.get(forward)!;
        else if (fallback !== null) value = this.evalText(fallback, symbols);
        else fail(tr('Macro "{macro}" takes "{name}" from where it is called, and it is not defined there.', { macro: fullName, name: forward! }));
        local.set(param, value, false);
        params.splice(params.indexOf(param), 1);
      }
      if (params.length) fail(tr('Macro "{macro}" is not given {names}.', { macro: fullName, names: params.map((p) => `"${p}"`).join(', ') }));
      this.evalAll(body, localMacros, local);
      return [...(body.text ? [body.text] : []), ...body.children];
    } finally {
      this.nesting--;
    }
  }

  private include(node: XmlElement, macros: Table, symbols: Table): (XmlElement | string)[] {
    const { filename, ns, optional } = node.attrs;
    if (filename === undefined) fail(tr('<{tag}> has no "{attribute}" attribute.', { tag: node.name, attribute: 'filename' }));
    let nsMacros = macros;
    let nsSymbols = symbols;
    if (ns) {
      const name = pyStr(this.evalText(ns, symbols));
      nsMacros = new Table(this, null, null, true);
      nsSymbols = new Table(this, symbols, null, true);
      macros.set(name, nsMacros, false);
      symbols.set(name, nsSymbols, false);
    }
    const skip = optional !== undefined && boolean(optional, optional);
    const spec = this.absolute(pyStr(this.evalText(filename, symbols)));
    const paths = /[*[?]/.test(spec) ? this.glob(spec) : [spec];
    const out: (XmlElement | string)[] = [];
    for (const path of paths) {
      const found = this.find(path);
      if (!found) {
        if (!skip) this.missing.add(path);
        continue;
      }
      if (this.files.length > MAX_INCLUDES) fail(tr('The xacro files include each other too deeply to read.'));
      const root = xmlTree(found.bytes);
      if (!root) fail(tr('"{file}" holds no XML.', { file: baseName(path) }));
      this.count(countOf(root));
      this.files.push(path);
      try {
        this.evalAll(root, nsMacros, nsSymbols);
      } finally {
        this.files.pop();
      }
      if (root.text) out.push(root.text);
      out.push(...root.children);
    }
    return out;
  }

  /** The files given that a pattern names (`*`, `?` and `[…]`), in order of their names. */
  private glob(spec: string): string[] {
    const inside = meshPath(spec);
    const pattern = new RegExp(
      `(^|/)${inside
        .split('')
        .map((c) => (c === '*' ? '[^/]*' : c === '?' ? '[^/]' : c === '[' || c === ']' ? c : c.replace(/[.+^${}()|\\]/g, '\\$&')))
        .join('')}$`,
      'i',
    );
    const names = this.companions.map((c) => c.name.replace(/\\/g, '/')).filter((name) => pattern.test(name)).sort();
    if (names.length === 0) this.warnings.push(tr('No file given matches "{pattern}", which the xacro file includes.', { pattern: inside }));
    return names;
  }
}

/** `name:=default`, `name:=^`, `name:=^|default`, as xacro's `re_macro_arg`. */
const MACRO_ARG = /^\s*([^\s:=]+?)\s*:?=\s*(\^\|?)?(\$\{.*?\}|\$\(.*?\)|(?:'.*?'|".*?"|[^\s'"]+)+|)(?:\s+|$)([\s\S]*)/;

function resolveMacro(fullName: string, macros: Table, symbols: Table): [Table, Table, Macro] | null {
  const own = macros.get(fullName);
  if (own instanceof PyOpaque) return [macros, symbols, own.value as Macro];
  const parts = fullName.split('.');
  const name = parts.pop()!;
  if (parts.length === 0) return null;
  let m: Py | undefined = macros;
  let s: Py | undefined = symbols;
  for (const ns of parts) {
    m = m instanceof Table ? m.get(ns) : undefined;
    s = s instanceof Table ? s.get(ns) : undefined;
  }
  if (!(m instanceof Table) || !(s instanceof Table)) return null;
  const macro = m.get(name);
  return macro instanceof PyOpaque ? [m, s, macro.value as Macro] : null;
}

const countOf = (el: XmlElement): number => 1 + el.children.reduce((n, c) => n + countOf(c), 0);
const baseName = (path: string): string => path.split('/').pop() || path;

/** `$(eval …)` reads an argument as a number or a boolean where it can, as roslaunch's `convert_value(…, 'auto')`. */
function auto(value: string): Py {
  if (value.includes('.')) {
    const f = parseFloatPy(value);
    if (f !== null) return f;
  } else {
    const n = parseInt10(value);
    if (n !== null) return n;
  }
  const lower = value.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return value;
}

/** An expression's fault, said for the user. */
function explain(e: PyError, expression: string): never {
  const say: Record<PyError['kind'], () => string> = {
    name: () => tr('The xacro expression "{expression}" uses "{name}", which is not defined.', { expression, name: e.detail }),
    key: () => tr('The xacro expression "{expression}" looks up {key}, which is not there.', { expression, key: e.detail }),
    zero: () => tr('The xacro expression "{expression}" divides by zero.', { expression }),
    unsupported: () => tr('The xacro expression "{expression}" uses {what}, which cannot be read.', { expression, what: e.detail }),
    syntax: () => tr('The xacro expression "{expression}" is not written as Python writes one.', { expression }),
    limit: () => tr('The xacro expression "{expression}" makes a value too large to read.', { expression }),
    fatal: () => tr('The xacro file stops with: {message}', { message: e.detail }),
    type: () => tr('The xacro expression "{expression}" cannot be worked out: {reason}', { expression, reason: e.detail }),
    domain: () => tr('The xacro expression "{expression}" cannot be worked out: {reason}', { expression, reason: e.detail }),
  };
  fail(say[e.kind]());
}

/**
 * Expands a xacro description as `xacro` does, with its arguments at their defaults unless `args` gives them
 * (`name:=value` on xacro's command line). `name` is its file's name; `companions` the other files that came
 * with it, among which its includes and YAML files are looked for. While files or argument values are missing
 * it gives no description but says which (`missing`, `unset`), with the arguments it met (`declared`).
 * Throws an Error fit to show the user when the description cannot be expanded.
 */
export function expandXacro(root: XmlElement, name: string, companions: Companion[], args: Record<string, string> = {}): Expanded {
  const x = new Expansion(name.replace(/\\/g, '/').split('/').pop() || name, companions);
  for (const [key, value] of Object.entries(args)) x.args.set(key, value);
  const doc = clone(root);
  const symbols = new Table(x, null, x.globals);
  const macros = new Table(x, null, null);
  const stopped = { root: null, missing: [...x.missing], unset: [...x.unset], declared: x.declared, warnings: x.warnings };
  try {
    x.evalAll(doc, macros, symbols);
  } catch (e) {
    // What an argument left empty or a file not there led to is not the description's fault.
    if (x.lenient && e instanceof Error && ours.has(e)) return { ...stopped, missing: [...x.missing], unset: [...x.unset] };
    throw e;
  }
  if (x.missing.size || x.unset.size) return { ...stopped, missing: [...x.missing], unset: [...x.unset] };
  return { root: doc, missing: [], unset: [], declared: x.declared, warnings: x.warnings };
}

/** The bare names of the files a xacro includes, as far as they can be told before it is expanded: to tell which of several files includes the others. */
export function xacroIncludes(bytes: Uint8Array): string[] {
  const out: string[] = [];
  const walk = (el: XmlElement) => {
    if (el.name === 'xacro:include' && el.attrs.filename) out.push(el.attrs.filename.split(/[/\\)}]/).pop() ?? '');
    el.children.forEach(walk);
  };
  try {
    const root = xmlTree(bytes);
    if (root) walk(root);
  } catch {
    // Not XML: it includes nothing.
  }
  return out.filter(Boolean);
}
