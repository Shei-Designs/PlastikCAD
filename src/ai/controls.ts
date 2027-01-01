// What a model can point at in the app when it is asked how something is done. Each id belongs to a real control, which
// lights up (see ui/lightUp.ts).
interface Control {
  id: string;
  where: string;
  does: string;
}
export const CONTROLS: Control[] = [
  { id: 'library', where: 'left panel', does: 'Tiles of shapes, text and parametric parts: click one, then click on the plate to put it down.' },
  { id: 'objects', where: 'left panel', does: 'The list of objects in the design.' },
  { id: 'import', where: 'foot of the left panel', does: 'Imports a model (STL, OBJ, PLY, 3MF, GLB, Collada, STEP), a drawing (SVG, DXF) or a picture.' },
  { id: 'hole', where: 'inspector, right, with an object selected', does: 'Turns a solid into a hole. A hole cuts nothing until it is grouped with a solid.' },
  { id: 'group', where: 'toolbar', does: 'Makes one object of the selected ones: solids merge and holes are cut away. Ctrl+G.' },
  { id: 'ungroup', where: 'toolbar', does: 'Takes a group apart again; nothing in it was lost.' },
  { id: 'intersect', where: 'toolbar', does: 'Keeps only what the selected solids share.' },
  { id: 'align', where: 'toolbar', does: 'Shows dots and bars round the selected objects: click a dot to line them up, a bar to set them side by side. Click an object to make it the anchor.' },
  { id: 'array', where: 'toolbar', does: 'Copies the selection in a row, a grid or a circle, with a live preview. Needs an object selected.' },
  { id: 'mirror', where: 'toolbar', does: 'Mirrors the selection along X, Y or Z.' },
  { id: 'measure', where: 'toolbar', does: 'The ruler: click two points, edges or faces to read the distance or angle. M.' },
  { id: 'edges', where: 'inspector, right, with an object selected', does: 'Fillet / Chamfer: click the edges to round or cut, or Select all, and set the size.' },
  { id: 'repair', where: 'inspector, right, with an open imported mesh selected', does: 'Closes the gaps and holes of a mesh.' },
  { id: 'dimensions', where: 'box in the corner of the plate', does: 'Size, position and rotation of the selected object, to type in.' },
  { id: 'texture', where: 'inspector, right, with an object selected', does: 'Wraps or tiles a picture over an object.' },
  { id: 'mate', where: 'inspector, right, with a gear, pulley or sprocket selected', does: 'Adds a mating gear, or the other pulley, meshed and at the right distance.' },
  { id: 'export', where: 'left panel, at the bottom', does: 'Saves the design for a slicer or another program: STL, 3MF, STEP, GLB and more.' },
  { id: 'units', where: 'File menu', does: 'Millimeters or inches.' },
  { id: 'language', where: 'File menu', does: 'English or French.' },
  { id: 'projects', where: 'top of the left panel', does: 'Opens another project, or an earlier version of this one. Projects are saved by themselves.' },
  { id: 'robot-mode', where: 'top of the left panel', does: 'Robot mode: joints, motors and sensors on the objects of the design, a test drive, and exports for ROS 2, MuJoCo and Isaac Sim.' },
];

/** The same for Robot mode. */
export const ROBOT_CONTROLS: Control[] = [
  { id: 'links', where: 'left panel', does: 'The links, joints and sensors as a tree: click one to set it up on the right. Shift or Ctrl picks several.' },
  { id: 'robot-markers', where: 'top of the left panel', does: 'Shows every joint and sensor on the plate.' },
  { id: 'collision-shapes', where: 'top of the left panel', does: 'Shows what each link collides as.' },
  { id: 'test-drive', where: 'right panel, Properties, with nothing selected', does: 'Runs the robot on the plate in a physics simulation, to drive it and move its joints.' },
  { id: 'checks', where: 'left panel, at the bottom', does: 'Lists what the checks found. For a wheel that is not a Mecanum wheel part, or an open mesh, it has a button that puts it right.' },
  { id: 'robot-export', where: 'left panel, at the bottom', does: 'Exports the robot for ROS 2, Gazebo, MuJoCo or Isaac Sim.' },
  { id: 'robot-mode', where: 'top of the left panel', does: 'Leaves Robot mode, to change the objects themselves.' },
];
