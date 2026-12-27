// An object's origin with a mouse: put on the center of a round edge by a click, turned about, and
// lined up with another object's from the bar of the align mode.
import { expect, fitView, openApp, sceneIds, screenPoint, settled, store, test } from './helpers';

test('an origin is picked on a rim, turned about and lined up', { tag: '@mouse' }, async ({ page, errors }) => {
  await openApp(page);
  await store(page, (m) => {
    m.addShape('box');
    m.addShape('cylinder');
    m.nudgeSelected([60, 0, 0]);
    m.select([]);
  });
  await settled(page);
  await fitView(page);
  const [box, cylinder] = await sceneIds(page);
  await store(page, (m, id) => m.select([id]), cylinder);
  const place = () => store(page, (m, id) => m.getState().doc.scene.find((n) => n.id === id)!.pos.map((v) => +v.toFixed(2)), cylinder);

  const panel = page.getByRole('group', { name: 'Size, position and rotation' });
  await expect(panel.getByLabel('X of the origin')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Pick the origin' }).click();
  // The near side of the top rim, between two of the circle's quadrants: the origin goes to its center.
  const half = 10 * Math.SQRT1_2;
  const rim = await screenPoint(page, [60 + half, -half, 20]);
  await page.mouse.move(rim[0], rim[1] + 1);
  await page.mouse.click(rim[0], rim[1] + 1);
  await expect(page.getByText(/^Circle/)).toBeHidden();
  await expect(panel.getByLabel('Z of the origin')).toHaveValue('20');
  await expect(panel.getByLabel('X of the origin')).toHaveValue('60');
  await expect(panel.getByRole('button', { name: 'Turn about the origin' })).toHaveAttribute('aria-pressed', 'true');

  // On its side, it hangs from where its top was.
  await store(page, (m) => m.rotateSelected(1, 90));
  expect(await place()).toEqual([50, 0, 20]);

  await store(page, (m, ids) => {
    m.select(ids);
    m.startAligning();
  }, [box, cylinder]);
  const origins = page.getByRole('group', { name: 'Line up origins' });
  await expect(origins.getByRole('button', { name: 'All' })).toBeDisabled();
  const onBox = await screenPoint(page, [0, 0, 20]);
  await page.mouse.click(onBox[0], onBox[1]);
  await origins.getByRole('button', { name: 'All' }).click();
  // The box has no origin of its own: its middle, 10 mm up, is what the cylinder's comes to.
  expect(await place()).toEqual([-10, 0, 10]);
  expect(errors).toEqual([]);
});
