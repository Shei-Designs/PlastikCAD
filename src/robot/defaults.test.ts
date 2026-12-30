import { describe, expect, it } from 'vitest';
import type { SceneNode } from '../model/types';
import { fitted, isFitted, jointDefaults, jointFit, refitDamping } from './defaults';
import { liftRover } from './fixtures';
import { linkNodes, withMotors } from './model';
import { motorFigures, motorOf } from './motors';
import { defaultJoint, emptyRobot } from './types';
import type { Robot } from './types';

const node = (id: string, size: [number, number, number]): SceneNode => ({ id, name: id, type: 'shape', shape: 'box', params: {}, pos: [0, 0, 0], rot: [0, 0, 0], size, hole: false, color: '#ff8800' });
const body = node('body', [120, 80, 30]);
const wheel = node('wheel', [40, 12, 40]);
const grams = (n: SceneNode) => (n.id === 'body' ? 120 : 8.5);

describe('jointDefaults', () => {
  it('fits a limited joint to the heavier side it separates, at a quarter turn a second', () => {
    const fit = jointDefaults([wheel], [body], grams);
    // The body: 120 g at half of 120 mm, five times over.
    expect(fit.effort).toBe(Number((5 * 0.12 * 9.81 * 0.06).toPrecision(3)));
    expect(fit.velocity).toBe(90);
    expect(fit.damping).toBe(Number(((0.05 * fit.effort) / (Math.PI / 2)).toPrecision(3)));
  });

  it('fits a continuous joint to its child alone, at a turn a second, so a free wheel does not brake the robot', () => {
    const fit = jointDefaults([wheel], [body], grams, true);
    expect(fit.effort).toBe(Number((5 * 0.0085 * 9.81 * 0.02).toPrecision(3)));
    expect(fit.velocity).toBe(360);
    expect(fit.damping).toBeLessThan(1e-4);
    expect(fit.damping).toBeLessThan(jointDefaults([wheel], [body], grams).damping / 100);
  });

  it("gives a continuous joint a ball bearing's drag, a thousandth of its effort at full speed, until a motor is chosen", () => {
    const fit = jointDefaults([wheel], [body], grams, true);
    expect(fit.damping).toBe(Number(((0.001 * fit.effort) / (2 * Math.PI)).toPrecision(3)));
  });
});

describe('figures the app fitted', () => {
  const hip = node('hip', [40, 40, 40]);
  const thigh = node('thigh', [40, 40, 200]);
  const nodes = [body, hip, thigh];
  const joint = (id: string, parent: string, child: string) => {
    const made = defaultJoint(id, id, parent, child, [0, 0, 0]);
    return { ...made, ...jointFit({ ...emptyRobot(), root: 'body' }, nodes, made) };
  };
  const robot: Robot = { ...emptyRobot(), root: 'body', joints: [joint('a', 'body', 'hip'), joint('b', 'hip', 'thigh')] };

  it('are fitted again to a robot that has grown since', () => {
    const now = fitted(robot, nodes);
    // The hip's joint was made before the thigh hung from it, which it carries now.
    expect(now.joints[0].effort).toBeGreaterThan(robot.joints[0].effort);
    expect(now.joints.every(isFitted)).toBe(true);
    expect(fitted(now, nodes)).toBe(now);
  });

  it('are told from typed ones, from a motor and from the starting figures, which stay', () => {
    const [a] = robot.joints;
    for (const typed of [{ effort: 7 }, { velocity: 91 }, { damping: a.damping * 1.1 }, { ...motorFigures(motorOf('sg90')!) }]) {
      const given = { ...robot, joints: [{ ...a, ...typed }, robot.joints[1]] };
      expect(isFitted(given.joints[0]), JSON.stringify(typed)).toBe(false);
      expect(fitted(given, nodes).joints[0]).toBe(given.joints[0]);
    }
    expect(isFitted(defaultJoint('c', 'c', 'body', 'hip', [0, 0, 0]))).toBe(false);
  });

  it('give a slide the force to carry the heavier side five times over', () => {
    const fit = jointFit(robot, nodes, { ...robot.joints[1], type: 'prismatic' }, () => 1000);
    expect(fit.effort).toBeCloseTo(5 * 2 * 9.81, 0);
    expect(isFitted({ ...robot.joints[1], type: 'prismatic', ...fit })).toBe(true);
  });
});

describe('a joint no motor moves', () => {
  const d = liftRover();
  const nodes = linkNodes(d.scene);
  const named = (name: string) => d.robot!.joints.find((j) => j.name === name)!;

  it("turns on a bearing, fitted to its own bar and not to the robot the loop's other side holds", () => {
    const rocker = named('Rocker joint');
    const driven = jointFit(d.robot!, nodes, { ...rocker, passive: undefined });
    // The bar weighs grams; the rover it stands on, which a motor there might have to lift, near two kilograms.
    expect(driven.damping).toBeGreaterThan(0.1);
    expect(jointFit(d.robot!, nodes, rocker).damping).toBeLessThan(1e-5);
  });

  it('has its damping fitted anew as it loses its motor, and as it gets one again; the others keep theirs', () => {
    const loop = ['Crank joint', 'Rocker joint', 'Coupler joint', 'Closing joint'].map((n) => named(n).id);
    const typed = { ...d.robot!, joints: d.robot!.joints.map((j) => (loop.includes(j.id) ? { ...j, damping: 0.3 } : j)) };
    const moved = refitDamping(typed, withMotors(typed, loop, [named('Rocker joint').id]), nodes);
    const damping = (name: string) => moved.joints.find((j) => j.name === name)!.damping;
    expect(damping('Crank joint')).toBeLessThan(1e-5);
    expect(damping('Rocker joint')).toBeGreaterThan(0.1);
    // Passive before and after: what was typed stands.
    expect(damping('Coupler joint')).toBe(0.3);
    const back = refitDamping(moved, withMotors(moved, loop, [named('Crank joint').id]), nodes);
    expect(back.joints.find((j) => j.name === 'Crank joint')!.damping).toBe(motorFigures(motorOf('sts3215')!).damping);
  });
});
