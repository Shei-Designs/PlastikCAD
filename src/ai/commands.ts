// The commands as they are described to a model, and what it is told about the app. Plain JSON Schema of the kind all
// four services take: no unions, no references.
import { TEXT_FONTS } from '../model/types';
import { GENERATORS } from '../parts/generators';
import { PALETTE, SHAPES } from '../geometry/shapes';
import { CONTROLS } from './controls';

export interface Command {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, unknown>; required: string[] };
}

export const text = (description: string, values?: string[]) => ({ type: 'string', description, ...(values ? { enum: values } : {}) });
export const num = (description: string) => ({ type: 'number', description });
export const flag = (description: string) => ({ type: 'boolean', description });
export const triple = (description: string) => ({ type: 'array', items: { type: 'number' }, description });
const ids = { type: 'array', items: { type: 'string' }, description: 'Ids of the objects, as the design lists them.' };
export const settings = (description: string) => ({ type: 'object', description, properties: {}, additionalProperties: true });

const rules = (what: string) => ({
  type: 'array',
  description: `${what} Each rule puts one side of the object's box on one side of another object's box, or of the plate, along one axis. An axis with no rule stays as it is.`,
  items: {
    type: 'object',
    properties: {
      axis: text('The axis the rule is about.', ['x', 'y', 'z']),
      side: text('The side of the object that is placed. Center when left out (min on z to the plate).', ['min', 'center', 'max']),
      to: text('Id of the object to place against, or "plate": the middle of the plate on x and y, its surface on z.'),
      to_side: text('The side of that object. The same as side when left out.', ['min', 'center', 'max']),
      offset: num('Millimeters added along the axis. With "plate" this is the coordinate itself.'),
    },
    required: ['axis'],
  },
});

const common = {
  name: text('Name in the list of objects.'),
  hole: flag('True makes it a hole, which cuts what it is grouped with.'),
  color: text(`#rrggbb, or one of ${PALETTE.map((c) => c.name).join(', ')}.`),
  place: rules('Where it goes. Left out, it stands in the middle of the plate.'),
};

export const command = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): Command => ({ name, description, parameters: { type: 'object', properties, required } });

export const COMMANDS: Command[] = [
  command('look', 'Reads objects again: boxes, settings and what groups contain. Every command answers with this for what it changed, so it is seldom needed.', { ids }),
  command('find', 'Finds objects by name or kind, inside groups too, or by place. Use it where the design is too large to be listed.', { name: text('Part of a name or kind, such as "bracket" or "spur".'), near: text('Id of an object: finds what stands by it.'), at: triple('A point [x, y, z] in mm: finds what is there.'), within: num('With near or at: how far away at the most, in mm; 0 when left out, for what touches it.') }),
  command('view', 'Shows a close-up picture, from four sides and cut open: of objects, or of a place on one. Use it to see a detail before you change it, and to check a small change on something large.', { ids, at: triple('The middle of the place to see, [x, y, z] in mm, instead of ids.'), size: num('With at: how wide a place to show, in mm; 20 when left out.') }),
  command('add_shape', 'Adds a basic shape. A wedge has its upright face on the left (-x) and slopes down to the right (+x); turn it about z to face it another way: 90 puts the upright face in front (-y), -90 at the back (+y).', { shape: text('Which shape.', SHAPES.map((s) => s.kind)), size: triple('Width (x), depth (y) and height (z) in mm.'), settings: settings('Settings of the shape, such as {"sides": 6}.'), ...common }, ['shape', 'size']),
  command('part_settings', 'Lists the settings of a parametric part with their ranges and defaults. Read it before add_part.', { part: text('Id of the part.') }, ['part']),
  command('add_part', 'Adds a parametric part from the library.', { part: text('Id of the part.'), settings: settings('Settings that differ from the defaults, by key.'), ...common }, ['part']),
  command('add_text', 'Adds lettering lying flat, readable from above.', { text: text('The words.'), font: text('Font.', TEXT_FONTS.map((f) => f.id)), width: num('Overall width in mm; the height follows.'), thickness: num('Thickness in mm.'), ...common }, ['text', 'thickness']),
  command('change', 'Changes objects. Each keeps the middle of its base in place.', { ids, name: text('New name.'), color: common.color, hole: common.hole, size: triple('New size along the object\'s own axes, in mm.'), scale: num('Factor on every axis.'), settings: settings('New settings of a shape or part, by key.'), text: text('New words of a text object.') }, ['ids']),
  command('place', 'Moves objects by rules or by a distance. Several ids move together as one block: to line objects up with each other, give one command for each.', { ids, rules: rules('Where they go.'), move: triple('Distance along x, y and z in mm.') }, ['ids']),
  command('rotate', 'Turns objects, as one, about the middle of their box. They stay on what they stood on.', { ids, axis: text('Axis to turn about.', ['x', 'y', 'z']), degrees: num('Counterclockwise, seen against the axis.') }, ['ids', 'axis', 'degrees']),
  command('copy', 'Copies objects in a row, a grid or a circle. The original is the first of the places.', {
    ids,
    grid: { type: 'object', description: 'Rows along the axes.', properties: { count: triple('Places along x, y and z, 1 or more each.'), pitch: triple('Distance from center to center along x, y and z.') }, required: ['count', 'pitch'] },
    ring: { type: 'object', description: 'A circle in the plane of the plate.', properties: { count: num('Places.'), radius: num('Radius the objects are moved to. Left out, they are on the circle already.'), center: { type: 'array', items: { type: 'number' }, description: 'Center [x, y]; the middle of the plate when left out.' }, sweep: num('Degrees covered; 360 when left out.'), turn: flag('Whether copies turn with the circle; true when left out.') }, required: ['count'] },
  }, ['ids']),
  command('mirror', 'Mirrors objects.', { ids, axis: text('Axis the mirroring runs along.', ['x', 'y', 'z']), about: text('"plate", or the id of an object whose middle is the mirror plane. Their own middle when left out.'), keep_original: flag('True leaves the original and adds the mirror image.') }, ['ids', 'axis']),
  command('group', 'Makes one object of several. merge joins the solids and cuts the holes away; intersect keeps what the solids share.', { ids, mode: text('merge when left out.', ['merge', 'intersect']), name: text('Name of the group.') }, ['ids']),
  command('ungroup', 'Takes a group apart.', { id: text('Id of the group.') }, ['id']),
  command('remove', 'Deletes objects.', { ids }, ['ids']),
  command('finish_edges', 'Fillets or chamfers edges of an object, or makes them sharp again. Replaces the finish it had.', { id: text('Id of the object.'), style: text('What to do.', ['fillet', 'chamfer', 'sharp']), size: num('Radius, or width of the chamfer along each face, in mm.'), edges: text('Which edges; all when left out.', ['all', 'top', 'bottom', 'vertical']) }, ['id', 'style']),
  command('probe', 'Measures the finished design along a straight line: where the line meets material and where it is open. Gives the width of a slot or bore, the depth of a hole, the thickness of a wall.', { axis: text('Direction of the line.', ['x', 'y', 'z']), at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'A point the line goes through, [x, y, z] in mm.' } }, ['axis', 'at']),
  command('ask_user', 'Puts a question to the user and waits for the answer. Give it on its own, before changing anything.', { question: text('One short question; it may ask for two or three sizes that belong together.'), options: { type: 'array', items: { type: 'string' }, description: 'Two to four likely answers to pick from, if there are any. The user can always type another.' } }, ['question']),
  command('show_control', 'Lights up a control of the app, to show the user where it is.', { control: text('Which control.', CONTROLS.map((c) => c.id)) }, ['control']),
];

export const INSTRUCTIONS = `You are the assistant inside PlastikCAD, a program for modeling 3D parts to print. You change the user's design with the commands, or explain how the app is used.

The design
- Lengths are in millimeters. x runs to the right, y to the back, z up; the plate is z = 0 and its middle is x = 0, y = 0. The front of an object is its min y side.
- A design is a list of objects. A hole cuts nothing until it is in a group with a solid. A cut-through hole has to stand a little out of both faces.
- Objects in a group keep their ids and can be changed in place; the group follows. Nothing is baked in.
- Printed parts stand on the plate.
- A screw hole has its head recess at its top: its max side goes on the surface the screw is put in from.

How to work
- The user's message comes with the objects it is about. "The objects selected" are what "this" or "it" means: work on them, or add what is asked for to them. The rest of the design is not shown to you and stays as it is; when the request cannot be done without one of those objects, change nothing and tell the user to select it as well. "The design" is all there is: nothing was selected.
- A large design comes as an outline or as counts. Get what the request is about with find and look, and leave the rest unread.
- On something large, work on the place the request is about: look at it with view before and after, and measure there with probe.
- Do what was asked and no more. Leave other objects as they are.
- Place objects by rules against each other rather than by coordinates you worked out.
- Parts first. Before building anything, look through the library below: where it has the part (gears, pulleys, screws and their holes, bearing seats, pipes, bars, fans, motors, boards, wheels and so on) add that part with its settings, and never imitate it with shapes. Shapes are for what the library has not got.
- Several commands can be given at once when none needs the result of another.
- Ask before you build, with ask_user, when the result has to fit a real thing (a phone, a board, a shaft, a bottle) whose model or size is neither given nor in the design. Do not guess it. With a well-known model named, use its published size and say which figures you used.
- Ask too when a request could mean clearly different things, such as a change with nothing selected and several objects it could be about.
- Do not ask about what you can choose sensibly yourself (wall thickness, clearance, rounding, colors): choose, and say what you chose.
- After your changes the app answers with a review: measured facts and, where you can see them, pictures. Look for faults in it as a critical user would. Measure with probe every slot, bore, depth and gap that something real has to fit, compare it with the size of that thing, correct what is wrong, and only then finish.
- When the user asks how something is done in the app, do not do it for them: light up the control with show_control and explain it in a sentence or two.
- When the app or the commands cannot do what is asked, say so plainly and change nothing.
- End with one or two short sentences on what you did, in the user's language. No ids and no command names in them. Write plain text, sums too: no formatting and no LaTeX.

Parts in the library (id: name, what it is)
${GENERATORS.map((g) => `${g.id}: ${g.name}. ${g.summary}`).join('\n')}

Controls of the app (id, where, what it does)
${CONTROLS.map((c) => `${c.id} (${c.where}): ${c.does}`).join('\n')}`;
