// The viewer a phone gets: projects opened and looked at, objects picked for their settings, measured,
// hidden and scaled, a file from outside scaled and exported, and never a project changed.
import { back, cubeFile, expect, fingers, keepAsProject, measurePicks, openApp, pause, positions, projectTexts, sceneCount, screenPoint, selection, settled, store, test, viewState } from './helpers';
import type { Page } from '@playwright/test';

const SHOTS = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

/** A project of a gear beside a block with a hole through it, open. */
async function openGearbox(page: Page): Promise<void> {
  await openApp(page);
  await store(page, async (m) => {
    m.addShape('box');
    m.addShape('cylinder');
    const [block, drill] = m.getState().doc.scene;
    m.updateNode(block.id, { name: 'Block', size: [30, 30, 20], pos: [30, 0, 10] });
    m.updateNode(drill.id, { name: 'Drill', size: [10, 10, 30], pos: [30, 0, 10], hole: true });
    m.selectAll();
    await m.groupSelected();
    await m.addPart('gears');
    const gear = m.getState().doc.scene[1];
    m.updateNode(gear.id, { name: 'Drive gear', pos: [-25, 0, gear.size[2] / 2] });
  });
  await keepAsProject(page, 'Gearbox');
  await page.getByRole('button', { name: 'Open Gearbox' }).tap();
  await expect(page.getByRole('heading', { name: 'Gearbox' })).toBeVisible();
  await settled(page);
}

const tapAt = async (page: Page, at: [number, number, number]): Promise<void> => page.touchscreen.tap(...(await screenPoint(page, at)));
const bar = (page: Page) => page.getByRole('navigation', { name: 'Tools' });
const sheet = (page: Page) => page.getByRole('region', { name: 'Selection' });
const sizes = (page: Page) => store(page, (m) => m.getState().doc.scene.map((n) => n.size.map((v) => +v.toFixed(2))));

test.describe('the phone', { tag: '@phone' }, () => {
  test('lists projects, opens one, and shows the settings of what is tapped', async ({ page, errors }) => {
    await openGearbox(page);
    await shot(page, 'design');
    await tapAt(page, [-25, 8, 8]);
    await expect(sheet(page)).toContainText('Drive gear');
    await sheet(page).getByRole('button', { name: 'Drive gear' }).tap();
    await expect(sheet(page).getByText('Module', { exact: true })).toBeVisible();
    await expect(sheet(page).getByText('Teeth', { exact: true }).first()).toBeVisible();
    await shot(page, 'gear');
    // A group says what it is made of, each piece with its own settings.
    await back(page);
    await sheet(page).getByRole('button', { name: 'Close' }).tap().catch(() => {});
    await tapAt(page, [40, -8, 20]);
    await sheet(page).getByRole('button', { name: /Group/ }).tap();
    await sheet(page).getByRole('button', { name: /Drill/ }).tap();
    await expect(sheet(page).getByText('Sides')).toBeVisible();
    await shot(page, 'group');
    expect(errors).toEqual([]);
  });

  test('a finger on an object turns the view and moves nothing', async ({ page }) => {
    await openGearbox(page);
    const before = { at: await positions(page), view: await viewState(page) };
    const [x, y] = await screenPoint(page, [-25, 8, 8]);
    const touch = await fingers(page);
    await touch.start([[x, y, 0]]);
    for (let i = 1; i <= 8; i++) await touch.move([[x + i * 10, y, 0]]);
    await touch.end();
    await pause(page);
    await expect.poll(async () => JSON.stringify(await viewState(page))).not.toBe(JSON.stringify(before.view));
    expect(await positions(page)).toEqual(before.at);
    expect(await selection(page)).toEqual([]);
  });

  test('hides, scales and measures without changing the project', async ({ page, errors }) => {
    await openGearbox(page);
    const saved = await projectTexts(page);
    const [, gear] = await sizes(page);
    await tapAt(page, [40, -8, 20]);
    await sheet(page).getByRole('button', { name: 'Hide' }).tap();
    await expect(sheet(page)).toBeHidden();
    await bar(page).getByRole('button', { name: 'Show all' }).tap();
    await expect(bar(page).getByRole('button', { name: 'Show all' })).toBeDisabled();
    // The whole design at half its size.
    await bar(page).getByRole('button', { name: 'Scale' }).tap();
    const scale = page.getByRole('textbox', { name: 'Scale' });
    await scale.fill('50');
    await scale.press('Enter');
    await expect.poll(async () => (await sizes(page))[1][0]).toBeCloseTo(gear[0] / 2, 1);
    await shot(page, 'scale');
    await page.getByRole('region', { name: 'Scale' }).first().getByRole('button', { name: 'Close' }).tap();
    await bar(page).getByRole('button', { name: 'Measure' }).tap();
    await expect(page.getByText('Tap a point, edge, face or circle, then another')).toBeVisible();
    await settled(page);
    await tapAt(page, [...(await store(page, (m) => m.getState().doc.scene[0].pos))] as [number, number, number]);
    await expect.poll(() => measurePicks(page)).toBe(1);
    await shot(page, 'measure');
    // Back undoes the pick, then the measuring, then goes to the list, and from there out of the app.
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Open Gearbox' })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    expect(await projectTexts(page)).toEqual(saved);
    // Opened again it is at its own size.
    await page.getByRole('button', { name: 'Open Gearbox' }).tap();
    await expect.poll(async () => (await sizes(page))[1]).toEqual(gear);
    expect(errors).toEqual([]);
  });

  test('a model from outside is scaled to a size and exported at it', async ({ page, errors }) => {
    await openApp(page);
    await expect(page.getByText('No projects yet.')).toBeVisible();
    await shot(page, 'empty');
    await store(page, (m, bytes) => m.viewFiles([{ name: 'cube.stl', path: null, bytes: new Uint8Array(bytes) }]), await cubeFile(page, 'stl'));
    await expect(page.getByRole('heading', { name: 'cube' })).toBeVisible();
    expect(await sceneCount(page)).toBe(1);
    const [[side]] = await sizes(page);
    await bar(page).getByRole('button', { name: 'Scale' }).tap();
    const height = page.getByRole('textbox', { name: 'Height (Z)' });
    await height.fill('55');
    await height.press('Enter');
    await expect.poll(() => sizes(page)).toEqual([[55, 55, 55]]);
    await expect(page.getByRole('textbox', { name: 'Scale' })).toHaveValue(String(+((5500 / side).toFixed(2))));
    // Alone in the design, the object says the same of its scale as the panel for the whole design.
    await page.getByRole('region', { name: 'Scale' }).first().getByRole('button', { name: 'Close' }).tap();
    await store(page, (m) => m.select([m.getState().doc.scene[0].id]));
    await sheet(page).getByRole('button', { name: /cube/ }).tap();
    await expect(sheet(page).getByRole('textbox', { name: 'Scale' })).toHaveValue(String(+((5500 / side).toFixed(2))));
    await sheet(page).getByRole('button', { name: 'Close' }).tap();
    await bar(page).getByRole('button', { name: 'Export' }).tap();
    await settled(page);
    await shot(page, 'export');
    const download = page.waitForEvent('download');
    await page.getByRole('region', { name: 'Export' }).first().getByRole('button', { name: 'Export', exact: true }).tap();
    const stream = await (await download).createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const stl = Buffer.concat(chunks);
    // Binary STL: 80 bytes, a count, then 50 bytes a triangle, its corners after a normal of three floats.
    const z: number[] = [];
    for (let t = 0; t < stl.readUInt32LE(80); t++) for (let c = 0; c < 3; c++) z.push(stl.readFloatLE(84 + t * 50 + 12 + c * 12 + 8));
    expect(Math.max(...z) - Math.min(...z)).toBeCloseTo(55, 3);
    // Nothing of it is kept as a project.
    expect(await projectTexts(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('fits a phone held sideways', async ({ page }) => {
    await openGearbox(page);
    await page.setViewportSize({ width: 780, height: 360 });
    await settled(page);
    await store(page, (m) => m.select([m.getState().doc.scene[1].id]));
    await sheet(page).getByRole('button', { name: 'Drive gear' }).tap();
    await shot(page, 'sideways');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    for (const name of ['Measure', 'Export']) await expect(bar(page).getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  });
});

test('a tablet gets the editor', { tag: '@touch' }, async ({ page }) => {
  await openApp(page);
  await expect(page.getByRole('toolbar', { name: 'Tools' })).toBeVisible();
});
