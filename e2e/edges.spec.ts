// Rounding and chamfering picked edges: the tool opened from the object's panel, edges clicked on the
// plate, the set changed in the panel, and what becomes of it when the object is resized.
import { expect, notices, openApp, screenPoint, settled, store, tap, test } from './helpers';
import type { Page } from '@playwright/test';

const SHOTS = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

/** A plate of 60 by 40 by 12 mm on the origin with a post of 20 mm on it, 40 mm high from the plate's foot. */
async function boss(page: Page): Promise<void> {
  await openApp(page);
  await store(page, async (m) => {
    m.addShape('box');
    m.addShape('cylinder');
    const [plate, post] = m.getState().doc.scene;
    m.updateNode(plate.id, { size: [60, 40, 12], pos: [0, 0, 6] });
    m.updateNode(post.id, { size: [20, 20, 40], pos: [0, 0, 20] });
    m.selectAll();
    await m.groupSelected();
  });
  await settled(page);
}

/** The sets of the one object: style, size and how many edges. */
const sets = (page: Page) => store(page, (m) => (m.getState().doc.scene[0].edges ?? []).map((s) => [s.style, s.size, s.spots.length]));

/** Opens the edge mode, and waits until there are edges to pick: a click before that finds none. */
async function startEdges(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Fillet / Chamfer…' }).click();
  await expect(page.getByText('Click the edges to fillet or chamfer')).toBeVisible();
}

test.describe('finishing edges', () => {
  test('edges clicked are rounded together, changed in the panel, and stay their size', { tag: '@mouse' }, async ({ page, errors }) => {
    await boss(page);
    await startEdges(page);
    await expect(page.getByText('Click the edges to fillet or chamfer')).toBeVisible();
    await shot(page, 'open');
    // The near side of the plate, the rim of the post, and its foot.
    const front = await screenPoint(page, [12, -20, 12]);
    const rim = await screenPoint(page, [0, -10, 40]);
    const foot = await screenPoint(page, [0, -10, 12]);
    await page.mouse.move(...front);
    await shot(page, 'hover');
    for (const at of [front, rim, foot]) await page.mouse.click(...at);
    await expect.poll(() => sets(page)).toEqual([['round', 2, 3]]);
    await settled(page);
    await shot(page, 'picked');
    // The same edge again leaves the set.
    await page.mouse.click(...front);
    await expect.poll(() => sets(page)).toEqual([['round', 2, 2]]);
    await page.getByRole('radio', { name: 'Chamfer' }).click();
    await expect.poll(() => sets(page)).toEqual([['chamfer', 2, 2]]);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Chamfer 2 mm, 2 edges' })).toBeVisible();
    await settled(page);
    await shot(page, 'done');
    await store(page, (m) => {
      const [n] = m.getState().doc.scene;
      m.updateNode(n.id, { size: [n.size[0] * 2, n.size[1], n.size[2]] });
    });
    await settled(page);
    await expect(page.locator('.edge-note')).toHaveCount(0);
    await shot(page, 'wide');
    await page.getByRole('button', { name: 'Make these edges sharp again' }).click();
    await expect.poll(() => sets(page)).toEqual([]);
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a second set is its own, and a size too large is held to what fits', { tag: '@mouse' }, async ({ page }) => {
    await boss(page);
    await startEdges(page);
    await page.mouse.click(...(await screenPoint(page, [0, -10, 40])));
    await expect.poll(() => sets(page)).toEqual([['round', 2, 1]]);
    await store(page, (m) => m.setEdges(m.getState().doc.scene[0].id, 0, { size: 50 }));
    await expect(page.getByText(/^Held to 9\.9\d mm$/)).toBeVisible();
    // The reason is behind the line, which stays one.
    await page.locator('.edge-note .hint').hover();
    await expect(page.locator('.tooltip')).toHaveText(/^9\.9\d mm is the most that fits\.$/);
    await page.getByRole('button', { name: 'Done' }).click();
    await startEdges(page);
    await page.mouse.click(...(await screenPoint(page, [12, -20, 12])));
    await expect.poll(() => sets(page)).toEqual([
      ['round', 50, 1],
      ['round', 50, 1],
    ]);
    // Escape puts the tool away, and leaves the object selected.
    await page.keyboard.press('Escape');
    await expect(page.getByText('Click the edges to fillet or chamfer')).toHaveCount(0);
    expect(await store(page, (m) => m.getState().selection.length)).toBe(1);
  });

  test('the edges a chamfer made are chamfered in turn, and the first one is still there to change', { tag: '@mouse' }, async ({ page, errors }) => {
    await openApp(page);
    await store(page, (m) => {
      m.addShape('box');
      m.updateNode(m.getState().doc.scene[0].id, { size: [40, 40, 40], pos: [0, 0, 20] });
    });
    await settled(page);
    await startEdges(page);
    await page.getByRole('radio', { name: 'Chamfer' }).click();
    await store(page, (m) => m.setEdges(m.getState().doc.scene[0].id, null, { size: 10 }));
    await page.mouse.click(...(await screenPoint(page, [5, -20, 40])));
    await expect.poll(() => sets(page)).toEqual([['chamfer', 10, 1]]);
    await page.getByRole('button', { name: 'Done' }).click();
    await settled(page);
    // Where the slope meets the top there was no edge before.
    await startEdges(page);
    await store(page, (m) => m.setEdges(m.getState().doc.scene[0].id, null, { size: 3 }));
    await page.mouse.click(...(await screenPoint(page, [5, -10, 40])));
    await expect.poll(() => sets(page)).toEqual([
      ['chamfer', 10, 1],
      ['chamfer', 3, 1],
    ]);
    await settled(page);
    await shot(page, 'twice');
    await page.getByRole('button', { name: 'Done' }).click();
    // The first one is opened on the edges it was picked from: its own is where the corner of the box was.
    await page.getByRole('button', { name: 'Chamfer 10 mm, 1 edge' }).click();
    await expect(page.getByText('Click the edges to fillet or chamfer')).toBeVisible();
    await store(page, (m) => m.setEdges(m.getState().doc.scene[0].id, 0, { size: 11 }));
    await settled(page);
    await expect(page.locator('.edge-note')).toHaveCount(0);
    await page.mouse.click(...(await screenPoint(page, [5, 20, 40])));
    await expect.poll(() => sets(page)).toEqual([
      ['chamfer', 11, 2],
      ['chamfer', 3, 1],
    ]);
    await settled(page);
    await shot(page, 'first');
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('all edges at once make a box rounded all over, with a crease at its corners only when asked for', { tag: '@mouse' }, async ({ page, errors }) => {
    await openApp(page);
    await store(page, (m) => m.addShape('box'));
    await settled(page);
    // The radius a box once had of its own is no longer offered.
    await expect(page.getByLabel('Edge radius')).toHaveCount(0);
    await startEdges(page);
    await page.getByRole('button', { name: 'Select all' }).click();
    await expect.poll(() => sets(page)).toEqual([['round', 2, 12]]);
    await settled(page);
    await shot(page, 'smooth');
    const smooth = () => store(page, (m) => m.getState().doc.scene[0].edges![0].smooth === true);
    expect(await smooth()).toBe(true);
    await page.getByRole('switch', { name: 'Smooth corners' }).click();
    expect(await smooth()).toBe(false);
    await settled(page);
    await shot(page, 'creased');
    await page.getByRole('switch', { name: 'Smooth corners' }).click();
    // A straight cut has no corners to round.
    await page.getByRole('radio', { name: 'Chamfer' }).click();
    await expect(page.getByRole('switch', { name: 'Smooth corners' })).toHaveCount(0);
    await page.getByRole('radio', { name: 'Fillet' }).click();
    await page.getByRole('button', { name: 'Select none' }).click();
    await expect.poll(() => sets(page)).toEqual([]);
    await page.keyboard.press('Control+a');
    await expect.poll(() => sets(page)).toEqual([['round', 2, 12]]);
    await expect(page.getByText('Click the edges to fillet or chamfer')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('an object with no edges has nothing to finish, and an earlier rounded box keeps its setting', { tag: '@mouse' }, async ({ page }) => {
    await openApp(page);
    const button = page.getByRole('button', { name: 'Fillet / Chamfer…' });
    await store(page, (m) => m.addShape('sphere'));
    await settled(page);
    await expect(page.getByLabel('Segments').first()).toBeVisible();
    await expect(button).toHaveCount(0);
    await store(page, (m) => m.addShape('box'));
    await settled(page);
    await expect(button).toBeVisible();
    await store(page, (m) => {
      const node = m.getState().doc.scene[1];
      if (node.type === 'shape') m.updateNode(node.id, { params: { ...node.params, radius: 3 } });
    });
    await settled(page);
    await expect(page.getByLabel('Edge radius').first()).toBeVisible();
  });

  test('changing the size makes no shader again, which would hold up every step of the slider', { tag: '@mouse' }, async ({ page }) => {
    await page.addInitScript(() => {
      const gl = WebGL2RenderingContext.prototype;
      const link = gl.linkProgram;
      const w = window as unknown as { linked: number };
      w.linked = 0;
      gl.linkProgram = function (program) {
        w.linked++;
        link.call(this, program);
      };
    });
    const linked = () => page.evaluate(() => (window as unknown as { linked: number }).linked);
    const resize = async (size: number) => {
      await store(page, (m, size) => m.setEdges(m.getState().doc.scene[0].id, 0, { size }), size);
      await settled(page);
    };
    await boss(page);
    await startEdges(page);
    await page.mouse.click(...(await screenPoint(page, [0, -10, 40])));
    await expect.poll(() => sets(page)).toEqual([['round', 2, 1]]);
    await resize(2.5);
    const before = await linked();
    expect(before).toBeGreaterThan(0);
    for (const size of [3, 3.5, 4]) await resize(size);
    expect(await linked()).toBe(before);
  });

  test('a finger picks an edge from further off', { tag: '@touch' }, async ({ page }) => {
    await boss(page);
    await tap(page.getByRole('button', { name: 'Fillet / Chamfer…' }));
    await expect(page.getByText('Click the edges to fillet or chamfer')).toBeVisible();
    const [x, y] = await screenPoint(page, [0, -10, 40]);
    await page.touchscreen.tap(x, y + 12);
    await expect.poll(() => sets(page)).toEqual([['round', 2, 1]]);
    await shot(page, 'touch');
  });
});
