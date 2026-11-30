import { describe, expect, it } from 'vitest';
import { floatRepr, globalNames, PyDict, PyError, pyEval, pyStr } from './pyexpr';
import type { Py } from './pyexpr';
import { readYaml } from './yaml';

const names = globalNames();
const run = (src: string, vars: Record<string, Py> = {}): string => pyStr(pyEval(src, (n) => (n in vars ? vars[n] : Object.prototype.hasOwnProperty.call(names, n) ? names[n] : undefined)));

describe('pyEval', () => {
  it('keeps ints and floats apart, and writes floats as Python does', () => {
    expect(run('2')).toBe('2');
    expect(run('2.0')).toBe('2.0');
    expect(run('1 / 2')).toBe('0.5');
    expect(run('7 // 2')).toBe('3');
    expect(run('-7 // 2')).toBe('-4');
    expect(run('-7 % 3')).toBe('2');
    expect(run('-7.5 % 2')).toBe('0.5');
    expect(run('2 ** 64')).toBe('18446744073709551616');
    expect(run('2 ** -1')).toBe('0.5');
    expect(run('-2 ** 2')).toBe('-4');
    expect(run('True + 1')).toBe('2');
    expect(['1e-05', '0.0001', '1e+16', '1234567890123456.0', '-0.0', 'inf', 'nan', '0.30000000000000004']).toEqual([1e-5, 1e-4, 1e16, 1234567890123456, -0, Infinity, NaN, 0.1 + 0.2].map(floatRepr));
  });

  it('works out comparisons, booleans and conditions as Python does', () => {
    expect(run('1 < 2 < 3')).toBe('True');
    expect(run('1 < 2 > 3')).toBe('False');
    expect(run('0 or "x"')).toBe('x');
    expect(run('[] and 1')).toBe('[]');
    expect(run('1 == 1.0')).toBe('True');
    expect(run('"a" if x > 1 else "b"', { x: 2n })).toBe('a');
    expect(run('3 not in [1, 2]')).toBe('True');
    expect(run('x is None', { x: null })).toBe('True');
  });

  it('offers the math module, builtins, strings, lists and dicts', () => {
    expect(run('radians(180)')).toBe(floatRepr(Math.PI));
    expect(run('math.sqrt(16)')).toBe('4.0');
    expect(run('math.floor(-1.5)')).toBe('-2');
    expect(run('round(0.5), round(1.5), round(2.5), round(-0.5)')).toBe('[0, 2, 2, 0]');
    expect(run('round(1234, -2)')).toBe('1200');
    expect(run('int("12") + float("1.5") + abs(-1)')).toBe('14.5');
    expect(run('max([3, 9, 2]), min(4, 1), len("abc"), sum([1, 2.5])')).toBe('[9, 1, 3, 3.5]');
    expect(run('"%s_%03d_%.2f_%g" % ("a", 7, 3.14159, 1e-7)')).toBe('a_007_3.14_1e-07');
    expect(run('"a b  c".split(), "x".upper() + "-".join(["1", "2"])')).toBe("[['a', 'b', 'c'], 'X1-2']");
    expect(run('s[1:], s[::-1], s[-1]', { s: 'abc' })).toBe("['bc', 'cba', 'c']");
    const d = new PyDict(true);
    d.set('k', 1.5);
    expect(run('d.k + d["k"] + d.get("z", 1)', { d })).toBe('4.0');
    expect(run('sorted([3, 1, 2], reverse=True)')).toBe('[3, 2, 1]');
  });

  it('refuses what it cannot read and what grows without end', () => {
    const kind = (src: string) => {
      try {
        run(src);
      } catch (e) {
        return (e as PyError).kind;
      }
      return 'none';
    };
    expect(kind('nope')).toBe('name');
    expect(kind('1 / 0')).toBe('zero');
    expect(kind('lambda x: x')).toBe('unsupported');
    expect(kind('[x for x in y]')).toBe('unsupported');
    expect(kind('__import__("os")')).toBe('unsupported');
    expect(kind('"a".__class__')).toBe('unsupported');
    expect(kind('1 +')).toBe('syntax');
    expect(kind('2 ** 100000')).toBe('limit');
    expect(kind('"x" * 10 ** 8')).toBe('limit');
    expect(kind('"a" + 1')).toBe('type');
  });
});

describe('readYaml', () => {
  const unit = (text: string) => Number(run(text));
  const read = (text: string) => readYaml(text, unit);

  it('reads mappings, sequences and flow collections, as dicts that answer by attribute', () => {
    const doc = read('# limits\na:\n  b: 1\n  c: [1, 2.5, x]\nlist:\n- one\n- {k: v}\n-\n  - nested\n') as PyDict;
    expect(run('d.a.b, d.a.c, d.list', { d: doc })).toBe("[1, [1, 2.5, 'x'], ['one', {'k': 'v'}, ['nested']]]");
  });

  it('resolves plain words as YAML 1.1 does, and converts the unit tags', () => {
    const doc = read('t: yes\nf: off\nn: ~\ni: 0x1F\no: 017\ns: 1e-3\nf2: 1.0e-3\nq: "x: y"\ns2: \'it\'\'s\'\nd: !degrees 90 / 2\nmm: !millimeters 40\n') as PyDict;
    expect(['t', 'f', 'n', 'i', 'o', 's', 'f2', 'q', 's2', 'mm'].map((k) => pyStr(doc.get(k)!))).toEqual(['True', 'False', 'None', '31', '15', '1e-3', '0.001', 'x: y', "it's", '0.04']);
    expect(doc.get('d')).toBeCloseTo(Math.PI / 4, 12);
  });

  it('keeps anchors, merges keys, and reads block scalars', () => {
    const doc = read('base: &b\n  x: 1\n  y: 2\nmore:\n  <<: *b\n  y: 3\ntext: |\n  line one\n  line two\n') as PyDict;
    expect(run('d.more.x, d.more.y, d.text', { d: doc })).toBe("[1, 3, 'line one\\nline two\\n']");
  });
});
