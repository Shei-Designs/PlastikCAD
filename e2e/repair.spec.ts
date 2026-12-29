import { expect, openApp, settled, store, test } from './helpers';

/** An ASCII STL of a 20 mm cube without some of its sides. */
function openCube(missing: number[]): string {
  const at = (i: number) => [i & 1 ? 20 : 0, i & 2 ? 20 : 0, i & 4 ? 20 : 0].join(' ');
  const sides = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const facets = sides.flatMap(([a, b, c, d], i) => (missing.includes(i) ? [] : [[a, b, c], [a, c, d]]));
  return `solid cube\n${facets.map((f) => `facet normal 0 0 0\nouter loop\n${f.map((v) => `vertex ${at(v)}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid cube\n`;
}

const bring = async (page: import('@playwright/test').Page, name: string, text: string) => {
  const before = await store(page, (m) => m.getState().doc.scene.length);
  await store(page, (m, f) => void m.receiveFiles([{ name: f.name, path: null, bytes: new TextEncoder().encode(f.text) }]), { name, text });
  await expect.poll(() => store(page, (m) => m.getState().doc.scene.length)).toBe(before + 1);
  await settled(page);
};

test('a mesh with a side missing is repaired at a click, with its copies, and taken back by one undo', { tag: '@mouse' }, async ({ page }) => {
  await openApp(page);
  await bring(page, 'lid.stl', openCube([1]));
  await store(page, (m) => m.duplicateSelected());
  await settled(page);
  const fillet = page.getByRole('button', { name: 'Fillet / Chamfer…' });
  await expect(fillet).toBeDisabled();
  await page.getByRole('button', { name: 'Repair mesh' }).click();
  await expect(page.getByText(/is a closed mesh now/)).toBeVisible();
  await expect(fillet).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Repair mesh' })).toHaveCount(0);
  const assets = () => store(page, (m) => m.getState().doc.scene.map((n) => (n.type === 'import' ? n.asset : '')));
  const [one, other] = await assets();
  expect(one).toBe(other);
  await store(page, (m) => m.undo());
  await expect(page.getByRole('button', { name: 'Repair mesh' })).toBeVisible();
  expect((await assets())[0]).not.toBe(one);
});

test('a wide hole is asked about, and filled as shown when the filling is clicked', { tag: '@mouse' }, async ({ page }) => {
  await openApp(page);
  // The top and the front are gone: one hole, round a corner.
  await bring(page, 'corner.stl', openCube([1, 2]));
  const bar = page.locator('.mode-bar');
  const repair = page.getByRole('button', { name: 'Repair mesh' });
  await repair.click();
  await expect(bar).toContainText('This hole is wide and not flat');
  await expect(repair).toBeDisabled();
  await bar.getByRole('button', { name: 'Leave open' }).click();
  await expect(bar).toHaveCount(0);
  await repair.click();
  await expect(bar).toBeVisible();
  await settled(page);
  // The hole was turned to, so its filling is at the middle of the plate.
  const canvas = page.locator('.canvas-host canvas');
  const box = (await canvas.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  let step = 0;
  await expect
    .poll(async () => {
      await page.mouse.move(x + (step++ % 2), y);
      return canvas.evaluate((e) => e.style.cursor);
    })
    .toBe('pointer');
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByText(/is a closed mesh now/)).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(repair).toHaveCount(0);
});

test('several wide holes are asked about one by one', { tag: '@mouse' }, async ({ page }) => {
  await openApp(page);
  // Two such corners in one file, the second beside the first.
  const beside = openCube([1, 2]).replace(/vertex (\d+)/g, (_, x) => `vertex ${Number(x) + 40}`);
  await bring(page, 'corners.stl', openCube([1, 2]) + beside);
  const bar = page.locator('.mode-bar');
  const repair = page.getByRole('button', { name: 'Repair mesh' });
  await repair.click();
  await expect(bar).toContainText('Hole 1 of 2');
  await bar.getByRole('button', { name: 'Leave open' }).click();
  await expect(bar).toContainText('Hole 2 of 2');
  await bar.getByRole('button', { name: 'Fill hole' }).click();
  await expect(bar).toHaveCount(0);
  // The one that was left is still there to be filled.
  await repair.click();
  await expect(bar).toContainText('This hole is wide');
  await bar.getByRole('button', { name: 'Fill hole' }).click();
  await expect(page.getByText(/is a closed mesh now/)).toBeVisible();
  await expect(repair).toHaveCount(0);
});

test('a single sheet is told of and left alone', { tag: '@mouse' }, async ({ page }) => {
  await openApp(page);
  // A strip with a dent up and one as deep down: its back covered, there is as much of it inside out as not.
  const dent = (x: number, z: number) => {
    const ring = [[x, 0, 0], [x + 20, 0, 0], [x + 20, 20, 0], [x, 20, 0]];
    return ring.map((p, i) => [p, ring[(i + 1) % 4], [x + 10, 10, z]]);
  };
  const facets = [...dent(0, 5), ...dent(20, -5)].map((f) => `facet normal 0 0 0\nouter loop\n${f.map((v) => `vertex ${v.join(' ')}`).join('\n')}\nendloop\nendfacet`);
  await bring(page, 'strip.stl', `solid strip\n${facets.join('\n')}\nendsolid strip\n`);
  await page.getByRole('button', { name: 'Repair mesh' }).click();
  await expect(page.getByText(/is a sheet with no inside/)).toBeVisible();
  expect(await store(page, (m) => m.getState().canUndo && m.getState().doc.scene.length)).toBe(1);
  await expect(page.getByRole('button', { name: 'Repair mesh' })).toBeEnabled();
});

test('the checks of a robot repair every open link at once', { tag: '@mouse' }, async ({ page }) => {
  await openApp(page);
  await bring(page, 'one.stl', openCube([1]));
  await bring(page, 'two.stl', openCube([4]));
  await store(page, (m) => {
    m.enterRobotMode();
    const [a, b] = m.getState().doc.scene;
    m.setRobotRoot(a.id);
    m.addJoint(a.id, b.id);
    m.select([]);
  });
  await settled(page);
  await page.getByRole('button', { name: '2 warnings' }).click();
  await page.getByRole('button', { name: 'Repair all' }).click();
  await expect(page.getByText('2 objects are closed meshes now.')).toBeVisible();
  await expect(page.locator('.checks-panel')).toContainText('Nothing stands in the way of an export.');
  await store(page, (m) => m.undo());
  await expect(page.getByRole('button', { name: '2 warnings' })).toBeVisible();
});

test('an object that cannot be built says so, can be gone to, and is mended or the message closed', { tag: '@mouse' }, async ({ page }) => {
  await openApp(page);
  await bring(page, 'open.stl', openCube([1]));
  // Edges to finish on a mesh that is open, as a design changed elsewhere may ask for.
  const spoil = (size: number) =>
    store(page, (m, s) => {
      const [n] = m.getState().doc.scene;
      m.replaceNodes([{ ...n, edges: [{ style: 'round', size: s, spots: [{ at: [0, 0, 0.5], out: [0, 0, 1] }] }] }]);
      m.select([]);
    }, size);
  await spoil(1);
  const alert = page.locator('.overlay .notice.error');
  await expect(alert).toContainText('is not a watertight mesh');
  await alert.getByRole('button', { name: 'Close' }).click();
  await expect(alert).toHaveCount(0);
  // Changed and still failing, it is told of again.
  await spoil(2);
  await expect(alert).toHaveCount(1);
  await alert.getByRole('button', { name: /is not a watertight mesh/ }).click();
  expect(await store(page, (m) => m.getState().selection.length)).toBe(1);
  await alert.getByRole('button', { name: 'Make its edges sharp' }).click();
  await expect(alert).toHaveCount(0);
  expect(await store(page, (m) => m.getState().doc.scene[0].edges)).toBeUndefined();
});
