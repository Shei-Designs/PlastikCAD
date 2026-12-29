import { expect, openApp, settled, store, test } from './helpers';

test('each mode is named in a bar with its way out, and a line round the plate', async ({ page }) => {
  await openApp(page);
  await store(page, (m) => {
    m.addShape('box');
    m.addShape('cylinder');
    m.select(m.getState().doc.scene.map((n) => n.id));
  });
  await settled(page);
  const bar = page.locator('.mode-bar');
  const frame = page.locator('.mode-frame');
  await expect(bar).toHaveCount(0);
  await expect(frame).toHaveCount(0);
  const leave = async (name: 'Done' | 'Cancel') => {
    await expect(frame).toHaveCount(1);
    // Inside the plate, whatever it says.
    const [a, b] = [(await bar.boundingBox())!, (await page.locator('.viewport').boundingBox())!];
    expect(a.x).toBeGreaterThanOrEqual(b.x);
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + b.width);
    await bar.getByRole('button', { name, exact: true }).click();
    await expect(bar).toHaveCount(0);
    await expect(frame).toHaveCount(0);
  };

  await store(page, (m) => m.toggleAligning());
  await expect(bar).toContainText('Align');
  await leave('Done');

  await store(page, (m) => m.toggleMeasuring());
  await expect(bar).toContainText('Measure');
  await leave('Done');

  await store(page, (m) => m.select([m.getState().doc.scene[0].id]));
  await page.getByRole('button', { name: 'Fillet / Chamfer…' }).click();
  await expect(bar).toContainText('Click the edges to fillet or chamfer');
  await leave('Done');

  await store(page, (m) => m.startPlacing('box'));
  await expect(bar).toContainText('Click on the plate to place the box');
  await leave('Cancel');
  expect(await store(page, (m) => m.getState().doc.scene.length)).toBe(2);
});
