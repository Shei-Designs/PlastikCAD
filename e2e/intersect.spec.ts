// Intersecting: the button beside Group makes one object of what the selected ones share, and the
// group's own panel changes it to a merged group and back.
import { expect, notices, openApp, settled, store, test } from './helpers';

test.describe('intersecting', { tag: '@mouse' }, () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await store(page, (m) => {
      m.addShape('box');
      m.nudgeSelected([12, 0, 0]);
      m.addShape('box');
      m.selectAll();
    });
    await settled(page);
  });

  /** The one object of the design: what it is, and how wide. */
  const only = (page: Parameters<typeof store>[0]) =>
    store(page, (m) => {
      const [n, ...rest] = m.getState().doc.scene;
      return { others: rest.length, type: n.type, overlap: n.type === 'group' && Boolean(n.overlap), width: +n.size[0].toFixed(3) };
    });

  test('the button keeps what two boxes share, and the panel turns it into a merged group and back', async ({ page, errors }) => {
    await page.getByRole('button', { name: 'Intersect' }).click();
    await expect.poll(() => only(page)).toEqual({ others: 0, type: 'group', overlap: true, width: 8 });
    await settled(page);
    const ways = page.getByRole('radiogroup', { name: 'How the solids combine' });
    await expect(ways.getByRole('radio', { name: 'Intersect' })).toHaveAttribute('aria-checked', 'true');
    await ways.getByRole('radio', { name: 'Merge' }).click();
    await expect.poll(() => only(page)).toEqual({ others: 0, type: 'group', overlap: false, width: 32 });
    await ways.getByRole('radio', { name: 'Intersect' }).click();
    await expect.poll(() => only(page)).toEqual({ others: 0, type: 'group', overlap: true, width: 8 });
    await settled(page);
    expect((await notices(page)).filter((n) => n.kind === 'error')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('boxes that stand apart are left as they are, and the app says why', async ({ page }) => {
    await store(page, (m) => {
      m.select([m.getState().doc.scene[0].id]);
      m.nudgeSelected([40, 0, 0]);
      m.selectAll();
    });
    await page.getByRole('button', { name: 'Intersect' }).click();
    await expect.poll(async () => (await notices(page)).map((n) => n.text)).toContain('Nothing would be left: the objects do not overlap.');
    expect(await store(page, (m) => m.getState().doc.scene.length)).toBe(2);
  });
});

test('the toolbar stays on the stage in a narrow window: it wraps when one row is too long', { tag: '@mouse' }, async ({ page }) => {
  for (const width of [1400, 1320, 1200, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 1400) await openApp(page);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const stage = document.querySelector('.canvas-host')!.getBoundingClientRect();
          return [...document.querySelectorAll('.toolbar button')].every((b) => {
            const r = b.getBoundingClientRect();
            return r.left >= stage.left && r.right <= stage.right;
          });
        }),
        { message: `every button is over the stage at ${width}` },
      )
      .toBe(true);
  }
});
