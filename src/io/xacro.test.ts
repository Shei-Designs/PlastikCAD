import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeText } from './format';
import type { Companion } from './import';
import { parseUrdf } from './importUrdf';
import { meshPath } from './packagePath';
import { expandXacro, isXacro, xacroIncludes } from './xacro';
import { xmlTree } from './xml';
import type { XmlElement } from './xml';

const FIXTURES = new URL('../../fixtures/xacro/', import.meta.url).pathname;

/** Every file under a folder, named by its path from `root`. */
function filesUnder(dir: string, root = dir): Companion[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path, root) : [{ name: relative(root, path), bytes: new Uint8Array(readFileSync(path)) }];
  });
}

const tree = (text: string): XmlElement => xmlTree(encodeText(text))!;
const expand = (text: string, companions: Companion[] = []) => expandXacro(tree(text), 'robot.urdf.xacro', companions);
const robot = (body: string) => `<robot name="r" xmlns:xacro="http://www.ros.org/wiki/xacro">${body}</robot>`;

/**
 * Where two expansions differ, element by element in order: names, attributes and text, numbers within 1e-9 of
 * each other, a file's path by its end (the xacro tool writes where the package was on its disk).
 */
function differences(mine: XmlElement, theirs: XmlElement, path = mine.name): string[] {
  const out: string[] = [];
  if (mine.name !== theirs.name) return [`${path}: <${mine.name}> against <${theirs.name}>`];
  const same = (a: string, b: string, key: string): boolean => {
    if (key === 'filename' && a !== b) {
      const x = meshPath(a);
      return x !== '' && meshPath(b).endsWith(x);
    }
    const ta = a.trim().split(/\s+/);
    const tb = b.trim().split(/\s+/);
    if (ta.length !== tb.length) return false;
    return ta.every((t, i) => {
      if (t === tb[i]) return true;
      const [x, y] = [Number(t), Number(tb[i])];
      return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(y));
    });
  };
  const keys = new Set([...Object.keys(mine.attrs), ...Object.keys(theirs.attrs)]);
  for (const key of keys) {
    if (mine.attrs[key] === undefined || theirs.attrs[key] === undefined || !same(mine.attrs[key], theirs.attrs[key], key)) out.push(`${path} @${key}: ${mine.attrs[key]} against ${theirs.attrs[key]}`);
  }
  if (!same(mine.text, theirs.text, '')) out.push(`${path} text: "${mine.text}" against "${theirs.text}"`);
  if (mine.children.length !== theirs.children.length) out.push(`${path}: ${mine.children.length} children against ${theirs.children.length}`);
  mine.children.forEach((c, i) => {
    if (theirs.children[i]) out.push(...differences(c, theirs.children[i], `${path}/${c.name}[${i}]${c.attrs.name ? `(${c.attrs.name})` : ''}`));
  });
  return out;
}

describe('expandXacro', () => {
  it('expands the feature fixture as the xacro tool does', () => {
    const files = filesUnder(FIXTURES);
    const root = files.find((f) => f.name === 'feature_robot/urdf/feature_robot.urdf.xacro')!;
    const expanded = expandXacro(xmlTree(root.bytes)!, 'feature_robot.urdf.xacro', files);
    expect(expanded.missing).toEqual([]);
    const reference = xmlTree(files.find((f) => f.name === 'feature_robot.urdf')!.bytes)!;
    expect(differences(expanded.root!, reference)).toEqual([]);
    // A few of the values, as Python writes them.
    const values = expanded.root!.children[expanded.root!.children.length - 1].children[0];
    expect(values.children.map((c) => c.text)).toEqual([
      '2 3 -4 2 100000000000000000000 2 4 3 3 42',
      '2.0 0.25 1e-05 1.4142135623730951 0.30000000000000004 1e+16 123456789000.0 2.67 0.7853981633974483 1.5',
      'True True True None [1, 2, 3] [2, 3] -3',
      'ABC 3.142 1.2e+04|7   |0.0001 1.00 0.30000000000000004 xxx b 3 [1, 2, 3]',
      '10 6 1000 0.5 8 fx_ left [True, False]',
      'four 1 gone',
      'pre fx_ post ${escaped} cost $5 0.315',
    ]);
  });

  it('reads the expanded fixture as a robot, with the files beside it', () => {
    const files = filesUnder(FIXTURES);
    const root = files.find((f) => f.name.endsWith('feature_robot.urdf.xacro'))!;
    const imported = parseUrdf(root.bytes, files, 'feature_robot.urdf.xacro');
    // The two feet are drawn with a mesh that is not there: asked for, as a URDF's are.
    expect(imported.missing).toEqual(['file://../meshes/foot.stl']);
    const names = imported.robot.joints.map((j) => j.name);
    expect(names).toEqual(expect.arrayContaining(['fx left wheel 1 joint', 'fx right wheel 1 joint', 'fx front hip', 'fx rear hip', 'fx gripper joint']));
    const gripper = imported.robot.joints.find((j) => j.name === 'fx gripper joint')!;
    expect(gripper).toMatchObject({ type: 'prismatic', lower: -20, upper: 40 });
  });

  it('lists the files it includes and loads that did not come along, and expands once they are given', () => {
    const text = robot('<xacro:include filename="$(find parts)/urdf/arm.xacro"/><xacro:property name="p" value="${xacro.load_yaml(\'../config/p.yaml\')}"/><xacro:arm length="${p.length}"/>');
    expect(expand(text)).toMatchObject({ root: null, missing: ['package://parts/urdf/arm.xacro'] });
    const arm = { name: 'arm.xacro', bytes: encodeText(robot('<xacro:macro name="arm" params="length"><link name="arm"><visual><geometry><box size="${length} 0.1 0.1"/></geometry></visual></link></xacro:macro>')) };
    // The YAML is loaded where the property is first used, in the macro the include brings: missing next time round.
    expect(expand(text, [arm])).toMatchObject({ root: null, missing: ['../config/p.yaml'] });
    const expanded = expand(text, [arm, { name: 'robot_description/config/p.yaml', bytes: encodeText('length: 0.5\n') }]);
    expect(expanded.missing).toEqual([]);
    expect(expanded.root!.children[0].children[0].children[0].children[0].attrs.size).toBe('0.5 0.1 0.1');
  });

  it('lists the arguments it declares, and those left without a value, and expands once they are given', () => {
    const text = robot(
      '<xacro:arg name="name" default="ur"/><xacro:arg name="ur_type"/><xacro:arg name="prefix" default="$(arg name)_"/>' +
        '<xacro:property name="reach" value="${xacro.load_yaml(\'config/\' + xacro.arg(\'ur_type\') + \'.yaml\')[\'reach\'] * 2}"/>' +
        '<link name="$(arg prefix)base"><visual><geometry><box size="${reach} 1 1"/></geometry></visual></link>',
    );
    const asked = expand(text);
    // The file named after the argument is not asked for until the argument has a value.
    expect(asked).toMatchObject({ root: null, unset: ['ur_type'] });
    expect([...asked.declared]).toEqual([
      ['name', 'ur'],
      ['ur_type', null],
      ['prefix', '$(arg name)_'],
    ]);
    const companions = [{ name: 'config/ur5e.yaml', bytes: encodeText('reach: 0.85\n') }];
    const given = expandXacro(tree(text), 'robot.urdf.xacro', companions, { ur_type: 'ur5e' });
    expect(given).toMatchObject({ missing: [], unset: [] });
    expect(given.root!.children[0].attrs.name).toBe('ur_base');
    expect(given.root!.children[0].children[0].children[0].children[0].attrs.size).toBe('1.7 1 1');
    // A default worked out from another argument follows the value given for it.
    expect(expandXacro(tree(text), 'robot.urdf.xacro', companions, { ur_type: 'ur5e', name: 'left' }).root!.children[0].attrs.name).toBe('left_base');
  });

  it('asks for an argument it uses but does not declare', () => {
    expect(expand(robot('<link name="$(arg nope)"/>'))).toMatchObject({ root: null, missing: [], unset: ['nope'] });
  });

  it('leaves out an optional include that is not there, and warns of a pattern that matches nothing', () => {
    const expanded = expand(robot('<xacro:include filename="gone.xacro" optional="true"/><xacro:include filename="sensors/*.xacro"/><link name="a"/>'));
    expect(expanded.missing).toEqual([]);
    expect(expanded.root!.children.map((c) => c.name)).toEqual(['link']);
    expect(expanded.warnings).toEqual(['No file given matches "sensors/*.xacro", which the xacro file includes.']);
  });

  it('works out a property in the scope it was defined in, when it is first used', () => {
    const expanded = expand(robot('<xacro:property name="a" value="${b * 2}"/><xacro:property name="b" value="3"/><link name="l${a}"/><xacro:property name="b" value="4"/><link name="m${a}"/>'));
    // Worked out once, at its first use: a stays 6.
    expect(expanded.root!.children.map((c) => c.attrs.name)).toEqual(['l6', 'm6']);
  });

  it('gives a macro the caller\'s properties and its own defaults, worked out where it is called, and complains of a missing one', () => {
    const macro = '<xacro:property name="s" value="outer"/><xacro:property name="k" value="5"/><xacro:macro name="m" params="a b:=${k+1} c:=^|9 s:=^"><link name="${a}_${b}_${c}_${s}"/></xacro:macro>';
    expect(expand(robot(`${macro}<xacro:m a="1"/>`)).root!.children[0].attrs.name).toBe('1_6_9_outer');
    // A default is worked out in the caller's scope, as xacro does: the macro's own parameters are not there yet.
    expect(() => expand(robot('<xacro:macro name="m" params="a b:=${a+1}"><link name="${b}"/></xacro:macro><xacro:m a="1"/>'))).toThrow('The xacro expression "a+1" uses "a", which is not defined.');
    expect(() => expand(robot(`${macro}<xacro:m/>`))).toThrow('Macro "m" is not given "a".');
    expect(() => expand(robot(`${macro}<xacro:m a="1" z="2"/>`))).toThrow('Macro "m" has no parameter "z".');
  });

  it('says what it cannot read, in words', () => {
    expect(() => expand(robot('<xacro:nothing/>'))).toThrow('The xacro file uses macro "nothing", which it does not define.');
    expect(() => expand(robot('<link name="${missing * 2}"/>'))).toThrow('The xacro expression "missing * 2" uses "missing", which is not defined.');
    expect(() => expand(robot('<link name="${1 / 0}"/>'))).toThrow('The xacro expression "1 / 0" divides by zero.');
    expect(() => expand(robot('<xacro:property name="a" value="${a}"/><link name="${a}"/>'))).toThrow('Property "a" is defined by way of itself.');
    expect(() => expand(robot('<xacro:if value="maybe"><link name="a"/></xacro:if>'))).toThrow('The xacro condition "maybe" comes to "maybe", which is neither true nor false.');
    expect(() => expand(robot('<link name="${[x for x in [1]]}"/>'))).toThrow('The xacro expression "[x for x in [1]]" uses list comprehensions, which cannot be read.');
    expect(() => expand(robot('<link name="${xacro.fatal(\'no robot here\')}"/>'))).toThrow('The xacro file stops with: no robot here');
    expect(() => expand(robot('<link name="$(find-pkg-share p)"/>'))).toThrow('The xacro file uses "$(find-pkg-share p)", which cannot be read.');
  });

  it('refuses a macro that calls itself without end, and an expression that grows without end', () => {
    expect(() => expand(robot('<xacro:macro name="m"><xacro:m/></xacro:macro><xacro:m/>'))).toThrow('The xacro macros call each other too deeply to read.');
    expect(() => expand(robot('<link name="${10 ** 10 ** 10}"/>'))).toThrow('makes a value too large to read');
    expect(() => expand(robot('<link name="${\'x\' * 10 ** 9}"/>'))).toThrow('makes a value too large to read');
    // Each level doubles what the next makes: refused by its size before it is made.
    const doubling = Array.from({ length: 24 }, (_, i) => `<xacro:macro name="m${i}"><xacro:m${i + 1}/><xacro:m${i + 1}/></xacro:macro>`).join('');
    expect(() => expand(robot(`${doubling}<xacro:macro name="m24"><link name="a"/></xacro:macro><xacro:m0/>`))).toThrow('This xacro file expands to more than can be read.');
  });

  it('leaves an environment variable empty, and says so', () => {
    const expanded = expand(robot('<link name="a$(env HOME)b"/>'));
    expect(expanded.root!.children[0].attrs.name).toBe('ab');
    expect(expanded.warnings).toEqual(['The xacro file reads the environment variable "HOME", which the app does not have; it was left empty.']);
  });

  it('tells a xacro from a URDF, and which files one includes', () => {
    expect(isXacro(tree('<robot name="a"><link name="b"/></robot>'))).toBe(false);
    expect(isXacro(tree(robot('')))).toBe(true);
    expect(isXacro(tree('<robot name="a"><xacro:property name="b" value="1"/></robot>'))).toBe(true);
    expect(xacroIncludes(encodeText(robot('<xacro:include filename="$(find p)/urdf/arm.xacro"/><xacro:include filename="${dir}/leg.xacro"/>')))).toEqual(['arm.xacro', 'leg.xacro']);
  });

  it('reads a xacro given as bytes through the URDF reader, and names the files it is missing', () => {
    const imported = parseUrdf(encodeText(robot('<xacro:property name="w" value="0.2"/><link name="base"><visual><geometry><box size="${w} ${w} ${w / 2}"/></geometry></visual></link>')), [], 'r.urdf.xacro');
    expect(imported.scene).toHaveLength(1);
    expect(imported.scene[0].size).toEqual([200, 200, 100]);
    expect(() => parseUrdf(encodeText(robot('<xacro:include filename="parts.xacro"/>')), [], 'r.urdf.xacro')).toThrow('The xacro file needs "parts.xacro", which did not come along.');
    expect(() => parseUrdf(encodeText(robot('<link name="$(arg nope)"/>')), [], 'r.urdf.xacro')).toThrow('The xacro file asks for argument "nope", which it gives no default.');
  });
});
