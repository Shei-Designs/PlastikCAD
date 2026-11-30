// Zip archives, in the built app: an archive dropped on the app is taken for the files in it, so a
// model comes in with the material library and pictures packed beside it.
import { strToU8, zipSync } from 'fflate';
import type { Page } from '@playwright/test';
import { cubeFile, dropFiles, expect, notices, openApp, pngBytes, sceneCount, settled, skins, store, test } from './helpers';

/** A cube of 20 mm laid out on the picture its material names. */
const CRATE = [
  'mtllib crate.mtl',
  ...['0 0 0', '20 0 0', '20 20 0', '0 20 0', '0 0 20', '20 0 20', '20 20 20', '0 20 20'].map((v) => `v ${v}`),
  ...['0 0', '1 0', '1 1', '0 1'].map((t) => `vt ${t}`),
  'usemtl wood',
  ...['1 4 3 2', '5 6 7 8', '1 2 6 5', '2 3 7 6', '3 4 8 7', '4 1 5 8'].map((f) => `f ${f.split(' ').map((v, i) => `${v}/${i + 1}`).join(' ')}`),
  '',
].join('\n');

const zipped = (files: Record<string, Uint8Array>): number[] => [...zipSync(files)];

/** What is on the plate: each object's kind and name, and the picture it wears by the name of its file. */
const plate = (page: Page): Promise<{ type: string; name: string; picture: string | null }[]> =>
  store(page, (m) =>
    m.getState().doc.scene.map((node) => {
      const key = node.type === 'import' ? node.texture?.asset : node.type === 'picture' ? node.asset : undefined;
      const picture = key ? m.getState().doc.assets[key] : undefined;
      return { type: node.type, name: node.name, picture: picture?.kind === 'image' ? picture.name : null };
    }),
  );

test.describe('zip archives', { tag: '@mouse' }, () => {
  test('a model comes in with the material library and the picture packed beside it, and its other pictures only when asked for', async ({ page, errors }) => {
    await openApp(page);
    const picture = Uint8Array.from(await pngBytes(page));
    await dropFiles(page, [
      {
        name: 'crate.zip',
        bytes: zipped({
          'crate/crate.obj': strToU8(CRATE),
          'crate/crate.mtl': strToU8('newmtl wood\nKd 1 1 1\nmap_Kd textures/wood.png\n'),
          'crate/textures/wood.png': picture,
          // The other maps and the preview a bundle comes with are no picture sheets.
          'crate/textures/wood_normal.png': picture,
          'crate/preview.jpg': picture,
          'crate/license.txt': strToU8('free to use'),
          '__MACOSX/crate/._crate.obj': strToU8('junk'),
        }),
      },
    ]);
    await expect.poll(() => sceneCount(page), { timeout: 30_000 }).toBe(1);
    // The pictures the model does not use are offered, none ticked; skipped, they stay in the archive.
    const offer = page.getByRole('dialog', { name: 'Import' });
    await expect(offer).toContainText('"crate.zip" also holds 2 pictures its model does not use. Tick those to put on the plate.');
    await expect(offer.getByRole('checkbox')).toHaveCount(2);
    await expect(offer.getByRole('checkbox', { name: 'crate/textures/wood_normal.png' })).not.toBeChecked();
    await expect(offer.getByRole('button', { name: 'Add' })).toBeDisabled();
    await offer.getByRole('button', { name: 'Skip' }).click();
    await expect(offer).toHaveCount(0);
    await settled(page);
    expect(await plate(page)).toEqual([{ type: 'import', name: 'crate', picture: 'crate/textures/wood.png' }]);
    await expect.poll(() => skins(page)).toMatchObject({ images: ['ready'], worn: 1 });
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a picture of the archive that its model does not use goes on the plate when it is ticked', async ({ page, errors }) => {
    await openApp(page);
    const picture = Uint8Array.from(await pngBytes(page));
    // A picture of its own: the same one twice would be kept once, under the first of its names.
    const label = Uint8Array.from(
      await page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 40;
        c.height = 20;
        const g = c.getContext('2d')!;
        g.fillStyle = '#26a';
        g.fillRect(0, 0, 40, 20);
        const blob = await new Promise<Blob>((done) => c.toBlob((b) => done(b!), 'image/png'));
        return [...new Uint8Array(await blob.arrayBuffer())];
      }),
    );
    await dropFiles(page, [
      {
        name: 'crate.zip',
        bytes: zipped({
          'crate/crate.obj': strToU8(CRATE),
          'crate/crate.mtl': strToU8('newmtl wood\nKd 1 1 1\nmap_Kd textures/wood.png\n'),
          'crate/textures/wood.png': picture,
          'crate/label.png': label,
          'crate/preview.jpg': picture,
        }),
      },
    ]);
    const offer = page.getByRole('dialog', { name: 'Import' });
    await expect(offer.getByRole('checkbox')).toHaveCount(2);
    await offer.getByRole('checkbox', { name: 'crate/label.png' }).check();
    await offer.getByRole('button', { name: 'Add' }).click();
    await expect(offer).toHaveCount(0);
    await expect.poll(() => sceneCount(page), { timeout: 30_000 }).toBe(2);
    await settled(page);
    // The crate wearing its texture, and the one picture that was ticked on a sheet of its own; the preview stays out.
    expect(await plate(page)).toEqual([
      { type: 'import', name: 'crate', picture: 'crate/textures/wood.png' },
      { type: 'picture', name: 'label', picture: 'crate/label.png' },
    ]);
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('every model of an archive comes in, named after its file, beside a file dropped with it', async ({ page, errors }) => {
    await openApp(page);
    const cube = Uint8Array.from(await cubeFile(page, 'stl'));
    await dropFiles(page, [
      { name: 'kit.zip', bytes: zipped({ 'kit/meshes/base.stl': cube, 'kit/meshes/arm.stl': cube }) },
      { name: 'loose.stl', bytes: [...cube] },
    ]);
    await expect.poll(() => sceneCount(page), { timeout: 30_000 }).toBe(3);
    await settled(page);
    expect((await plate(page)).map((n) => n.name)).toEqual(['base', 'arm', 'loose']);
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('an archive of pictures alone puts each on a sheet', async ({ page, errors }) => {
    await openApp(page);
    const picture = Uint8Array.from(await pngBytes(page));
    await dropFiles(page, [{ name: 'labels.zip', bytes: zipped({ 'labels/front.png': picture }) }]);
    await expect.poll(() => sceneCount(page), { timeout: 30_000 }).toBe(1);
    await settled(page);
    expect(await plate(page)).toEqual([{ type: 'picture', name: 'front', picture: 'labels/front.png' }]);
    expect(errors).toEqual([]);
  });

  test('an archive with nothing the app reads is said to hold nothing, by its name', async ({ page, errors }) => {
    await openApp(page);
    await dropFiles(page, [{ name: 'papers.zip', bytes: zipped({ 'report.txt': strToU8('words'), 'sheet.csv': strToU8('1,2') }) }]);
    await expect.poll(async () => (await notices(page)).filter((n) => n.kind === 'error').map((n) => n.text)).toEqual(['Nothing in "papers.zip" can be imported. Supported: STL, OBJ, 3MF, GLB, GLTF, DAE, PLY, STEP, STP, SVG, DXF, PNG, JPG, JPEG.']);
    expect(await sceneCount(page)).toBe(0);
    expect(errors).toEqual([]);
  });

  test('a robot package comes in as its robot, the meshes of its links found in the archive', async ({ page, errors }) => {
    await openApp(page);
    const cube = Uint8Array.from(await cubeFile(page, 'stl'));
    // A package as ROS keeps one, and as the app exports it: everything under the package's name, the meshes named by the URDF.
    const urdf = [
      '<?xml version="1.0"?>',
      '<robot name="crane">',
      '  <link name="base"><visual><geometry><mesh filename="package://crane/meshes/visual/base.stl" scale="0.001 0.001 0.001"/></geometry></visual></link>',
      '  <link name="arm"><visual><geometry><mesh filename="package://crane/meshes/visual/arm.stl" scale="0.001 0.001 0.001"/></geometry></visual></link>',
      '  <joint name="lift" type="revolute">',
      '    <parent link="base"/><child link="arm"/><origin xyz="0 0 0.02"/><axis xyz="0 1 0"/><limit lower="-1" upper="1" effort="1" velocity="1"/>',
      '  </joint>',
      '</robot>',
      '',
    ].join('\n');
    await dropFiles(page, [
      {
        name: 'crane.zip',
        bytes: zipped({
          'crane/package.xml': strToU8('<package format="3"><name>crane</name></package>'),
          'crane/launch/display.launch.py': strToU8('# launch'),
          'crane/urdf/crane.urdf': strToU8(urdf),
          'crane/meshes/visual/base.stl': cube,
          'crane/meshes/visual/arm.stl': cube,
        }),
      },
    ]);
    await expect.poll(() => store(page, (m) => m.getState().doc.robot?.links.length ?? 0), { timeout: 30_000 }).toBe(2);
    await settled(page);
    const robot = await store(page, (m) => ({
      mode: m.getState().robot,
      joints: m.getState().doc.robot?.joints.length ?? 0,
      // Both links have their shape: the meshes were found, not asked for.
      links: m.getState().doc.scene.map((n) => ({ name: n.name, type: n.type, size: n.size.map((v) => Math.round(v)) })),
    }));
    expect(robot).toEqual({ mode: true, joints: 1, links: [{ name: 'base', type: 'import', size: [10, 10, 10] }, { name: 'arm', type: 'import', size: [10, 10, 10] }] });
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a robot described in xacro comes in expanded, from the file the others are included by, with what it includes and loads', async ({ page, errors }) => {
    await openApp(page);
    const cube = Uint8Array.from(await cubeFile(page, 'stl'));
    const xacro = (body: string) => `<?xml version="1.0"?>\n<robot name="crane" xmlns:xacro="http://www.ros.org/wiki/xacro">\n${body}\n</robot>\n`;
    await dropFiles(page, [
      {
        name: 'crane.zip',
        bytes: zipped({
          'crane/package.xml': strToU8('<package format="3"><name>crane</name></package>'),
          // The arm's macro, included by the robot's file, comes first in the archive: the robot is still the one read.
          'crane/urdf/arm.xacro': strToU8(
            xacro(
              '<xacro:macro name="arm" params="name lift:=0.02 *axis">' +
                '<link name="${name}"><visual><geometry><mesh filename="package://crane/meshes/${name}.stl" scale="0.001 0.001 0.001"/></geometry></visual></link>' +
                '<joint name="${name}_lift" type="revolute"><parent link="base"/><child link="${name}"/><origin xyz="0 0 ${lift}"/><xacro:insert_block name="axis"/>' +
                '<limit lower="${-sizes.reach}" upper="${sizes.reach}" effort="1" velocity="1"/></joint>' +
                '</xacro:macro>',
            ),
          ),
          'crane/urdf/crane.urdf.xacro': strToU8(
            xacro(
              '<xacro:include filename="$(find crane)/urdf/arm.xacro"/>' +
                '<xacro:property name="sizes" value="${xacro.load_yaml(\'$(find crane)/config/sizes.yaml\')}"/>' +
                '<link name="base"><visual><geometry><mesh filename="package://crane/meshes/base.stl" scale="0.001 0.001 0.001"/></geometry></visual></link>' +
                '<xacro:arm name="arm"><axis xyz="0 1 0"/></xacro:arm>',
            ),
          ),
          'crane/config/sizes.yaml': strToU8('reach: !degrees 45\n'),
          'crane/meshes/base.stl': cube,
          'crane/meshes/arm.stl': cube,
        }),
      },
    ]);
    await expect.poll(() => store(page, (m) => m.getState().doc.robot?.links.length ?? 0), { timeout: 30_000 }).toBe(2);
    await settled(page);
    const robot = await store(page, (m) => ({
      joints: m.getState().doc.robot?.joints.map((j) => ({ name: j.name, lower: j.lower, upper: j.upper, axis: j.axis })),
      links: m.getState().doc.scene.map((n) => ({ name: n.name, type: n.type })),
    }));
    expect(robot).toEqual({ joints: [{ name: 'arm lift', lower: -45, upper: 45, axis: [0, 1, 0] }], links: [{ name: 'base', type: 'import' }, { name: 'arm', type: 'import' }] });
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a xacro with arguments asks for them, and will not import until each without a default has a value', async ({ page, errors }) => {
    await openApp(page);
    await dropFiles(page, [
      {
        name: 'hoist.urdf.xacro',
        bytes: [
          ...strToU8(
            '<?xml version="1.0"?>\n<robot name="hoist" xmlns:xacro="http://www.ros.org/wiki/xacro">' +
              '<xacro:arg name="tool" default="hook"/><xacro:arg name="side"/>' +
              '<link name="$(arg side)"><visual><geometry><box size="0.01 0.01 0.01"/></geometry></visual></link>' +
              '<link name="$(arg tool)"><visual><geometry><box size="0.01 0.01 0.01"/></geometry></visual></link>' +
              '<joint name="grip" type="fixed"><parent link="$(arg side)"/><child link="$(arg tool)"/></joint></robot>\n',
          ),
        ],
      },
    ]);
    const box = page.getByRole('dialog', { name: 'Xacro arguments' });
    await expect(box).toBeVisible();
    // The argument without a default comes first, empty; the other holds its default.
    await expect(box.getByRole('textbox')).toHaveCount(2);
    await expect(box.getByRole('textbox').nth(0)).toHaveAccessibleName('side');
    await expect(box.getByLabel('side')).toHaveValue('');
    await expect(box.getByLabel('tool')).toHaveValue('hook');
    await expect(box.getByRole('button', { name: 'Import' })).toBeDisabled();
    await box.getByLabel('side').fill('port');
    await box.getByLabel('tool').fill('claw');
    await box.getByRole('button', { name: 'Import' }).click();
    await expect(box).toBeHidden();
    await expect.poll(() => store(page, (m) => m.getState().doc.scene.map((n) => n.name)), { timeout: 30_000 }).toEqual(['port', 'claw']);
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('backing out of a xacro\'s arguments imports nothing', async ({ page, errors }) => {
    await openApp(page);
    await dropFiles(page, [{ name: 'hoist.urdf.xacro', bytes: [...strToU8('<?xml version="1.0"?>\n<robot name="hoist" xmlns:xacro="http://www.ros.org/wiki/xacro"><xacro:arg name="side"/><link name="$(arg side)"/></robot>\n')] }]);
    const box = page.getByRole('dialog', { name: 'Xacro arguments' });
    await box.getByRole('button', { name: 'Cancel' }).click();
    await expect(box).toBeHidden();
    await settled(page);
    expect(await store(page, (m) => ({ scene: m.getState().doc.scene.length, busy: m.getState().busy }))).toEqual({ scene: 0, busy: null });
    expect(await notices(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
