import { readFile } from 'node:fs/promises';
// The assistant's panel, with a stand-in for the services: it answers each request with the next of the answers a test
// wrote down, in the format of the first service, and keeps what it was sent. Nothing leaves the page.
import type { Locator, Page } from '@playwright/test';
import { expect, openApp, store, test } from './helpers';

interface Given {
  status: number;
  wait: null;
  text: string;
}
interface Local {
  name: string;
  sees: boolean;
  context: number;
}
interface StandIn {
  answers: (Given | 'never')[];
  sent: { service: string; model: string; body: string }[];
  canceled: number[];
  opened: string[];
  keys: Record<string, string>;
  /** The models of Ollama; null while it is not running. */
  local: Local[] | null;
}
type Win = { __standIn: StandIn; __plastikcadAssistant: unknown };

const panel = (page: Page): Locator => page.getByRole('region', { name: 'Assistant', exact: true });
const opener = (page: Page): Locator => page.locator('.inspector').getByRole('tab', { name: 'Assistant' });
/** The button in the box that says whose model is asked, and the list it opens. */
const model = (page: Page): Locator => panel(page).getByRole('button', { name: /^Model: / });
const models = (page: Page): Locator => panel(page).getByRole('menuitemradio');
async function pick(page: Page, name: string): Promise<void> {
  await model(page).click();
  await models(page).filter({ hasText: name }).click();
}
const context = (page: Page): Locator => panel(page).getByRole('list', { name: 'Context' }).getByRole('listitem');
const request = (page: Page): Locator => panel(page).getByLabel('Request');

/** Puts the stand-in in the page before the app loads, with a key for the first service or none. */
const standIn = (page: Page, keys: Record<string, string> = { anthropic: 'k' }, local: Local[] | null = null): Promise<unknown> =>
  page.addInitScript(({ keys, local }) => {
    const s: StandIn = { answers: [], sent: [], canceled: [], opened: [], keys, local };
    const waiting = new Map<number, (a: Given) => void>();
    const w = window as unknown as Win;
    w.__standIn = s;
    w.__plastikcadAssistant = {
      setKey: (service: string, key: string) => Promise.resolve(Boolean((s.keys[service] = key))),
      removeKey: (service: string) => Promise.resolve(void delete s.keys[service]),
      hasKey: (service: string) => Promise.resolve(service in s.keys),
      request: (id: number, service: string, model: string, body: string) => {
        s.sent.push({ service, model, body });
        const answer = s.answers.shift() ?? { status: 500, wait: null, text: 'No answer was written down for this.' };
        return answer === 'never' ? new Promise((resolve) => waiting.set(id, resolve)) : Promise.resolve(answer);
      },
      localModels: () => (s.local ? Promise.resolve(s.local) : Promise.reject(new Error('No answer'))),
      localContext: () => Promise.resolve(4096),
      openOllama: () => Promise.resolve(void s.opened.push('ollama')),
      openPolicy: (service: string) => Promise.resolve(void s.opened.push(service)),
      cancel: (id: number) => {
        s.canceled.push(id);
        waiting.get(id)?.({ status: 0, wait: null, text: 'Canceled' });
        return Promise.resolve();
      },
    };
  }, { keys, local });

const message = (content: unknown[], stop: string): Given => ({ status: 200, wait: null, text: JSON.stringify({ content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } }) });
const says = (text: string): Given => message([{ type: 'text', text }], 'end_turn');
const gives = (name: string, input: unknown): Given => message([{ type: 'tool_use', id: 'c', name, input }], 'tool_use');
const box = (name: string): Given => gives('add_shape', { shape: 'box', size: [30, 20, 10], name });
const answers = (page: Page, list: (Given | 'never')[]): Promise<void> => page.evaluate((list) => void (window as unknown as Win).__standIn.answers.push(...list), list);
const standing = (page: Page): Promise<StandIn> => page.evaluate(() => (window as unknown as Win).__standIn);
const names = (page: Page): Promise<string[]> => store(page, (m) => m.getState().doc.scene.map((n) => n.name));

async function ask(page: Page, text: string): Promise<void> {
  await opener(page).click();
  await request(page).fill(text);
  await request(page).press('Enter');
}

test.describe('the assistant', () => {
  test('is not there without a native side to send its requests @mouse', async ({ page }) => {
    await openApp(page);
    await expect(opener(page)).toHaveCount(0);
  });

  test.describe('with a stand-in', () => {
    test.beforeEach(async ({ page }) => {
      await standIn(page);
      await openApp(page);
    });

    test('has a tab beside the settings of what is selected, and keeps its chat while that is open @mouse', async ({ page }) => {
      const properties = page.locator('.inspector').getByRole('tab', { name: 'Properties' });
      await expect(panel(page)).toHaveCount(0);
      await opener(page).click();
      await expect(request(page)).toBeFocused();
      await request(page).fill('A box of');
      await store(page, (m) => m.addShape('box'));
      await properties.click();
      await expect(page.locator('.inspector .name-input')).toBeVisible();
      await expect(panel(page)).toHaveCount(0);
      await opener(page).click();
      await expect(request(page)).toHaveValue('A box of');
      await expect(context(page)).toHaveText(['Box']);
    });

    test('shows what it made beside the design, and Accept puts it there in one step @mouse', async ({ page, errors }) => {
      await store(page, (m) => m.addShape('cylinder'));
      const [was] = await names(page);
      await answers(page, [box('Plate'), gives('add_text', { text: 'Hi', width: 20, thickness: 2 }), says('Done.'), says('A plate and a word.')]);
      await ask(page, 'A plate with a word');
      await expect(panel(page)).toContainText('A plate and a word.');
      // Nothing is in the design yet, and nothing of it can be changed.
      expect(await names(page)).toEqual([was]);
      expect(await store(page, (m) => m.getState().ai?.preview?.length)).toBe(3);
      await expect(page.locator('.sidebar')).toHaveAttribute('inert', '');
      await page.locator('.inspector').getByRole('tab', { name: 'Properties' }).click();
      await expect(page.locator('.params')).toHaveAttribute('inert', '');
      await opener(page).click();
      await page.keyboard.press('Delete');
      expect(await names(page)).toEqual([was]);
      await panel(page).getByRole('button', { name: 'Accept' }).click();
      expect(await names(page)).toEqual([was, 'Plate', expect.any(String)]);
      expect(await store(page, (m) => m.getState().selection.length)).toBe(2);
      await store(page, (m) => m.undo());
      expect(await names(page)).toEqual([was]);
      const { sent } = await standing(page);
      expect(sent[0]).toMatchObject({ service: 'anthropic', model: 'claude-sonnet-5-6' });
      expect(sent[0].body).toContain('Write to the user in English');
      expect(sent[3].body).toContain('image/png');
      expect(errors).toEqual([]);
    });

    test('with an object selected, sends and changes that one alone @mouse', async ({ page }) => {
      await store(page, (m) => (m.addShape('box'), m.addShape('cylinder')));
      const [other, mine] = await store(page, (m) => m.getState().doc.scene.map((n) => n.id));
      await store(page, (m, id) => m.select([id]), mine);
      await opener(page).click();
      await expect(context(page)).toHaveText(['Cylinder']);
      await answers(page, [gives('remove', { ids: [other] }), gives('change', { ids: [mine], size: [5, 5, 5] }), says('Done.'), says('Smaller.')]);
      await request(page).fill('Smaller');
      await request(page).press('Enter');
      await panel(page).getByRole('button', { name: 'Accept' }).click();
      expect(await store(page, (m) => m.getState().doc.scene.map((n) => n.id))).toEqual([other, mine]);
      const { sent } = await standing(page);
      expect(sent[0].body).not.toContain(other);
      expect(sent[0].body).toContain('1 more in the design is not shown');
      await store(page, (m) => m.select([]));
      await expect(context(page)).toHaveText(['Workspace']);
    });

    test('Discard leaves the design as it was @mouse', async ({ page }) => {
      await store(page, (m) => m.addShape('cylinder'));
      const before = await store(page, (m) => JSON.stringify(m.getState().doc.scene));
      const undo = await store(page, (m) => m.getState().canUndo);
      await answers(page, [gives('change', { ids: [await store(page, (m) => m.getState().doc.scene[0].id)], size: [5, 5, 5] }), says('Done.'), says('Smaller.')]);
      await ask(page, 'Smaller');
      await panel(page).getByRole('button', { name: 'Discard' }).click();
      expect(await store(page, (m) => JSON.stringify(m.getState().doc.scene))).toBe(before);
      expect(await store(page, (m) => m.getState().canUndo)).toBe(undo);
      await expect(panel(page).getByRole('log')).toContainText('Discarded');
      await expect(request(page)).toHaveValue('');
    });

    test('a reply changes the preview, and one that fails or is called off leaves it as it was @mouse', async ({ page, errors }) => {
      const made = (): Promise<string[]> => store(page, (m) => (m.getState().ai?.preview ?? []).map((n) => n.name));
      const reply = panel(page).getByRole('textbox', { name: 'Reply' });
      await answers(page, [box('Plate'), says('Done.'), says('A plate.')]);
      await ask(page, 'A plate');
      await expect(panel(page).getByRole('log')).toContainText('Claude Sonnet 5.6 · less than $0.01');
      await expect(panel(page).getByRole('button', { name: 'Reply' })).toBeDisabled();

      // It fails halfway: the preview stands, and so do the words.
      await answers(page, [box('Lost'), { status: 0, wait: null, text: 'connection refused' }]);
      await reply.fill('And a peg');
      await reply.press('Enter');
      await expect(panel(page).getByRole('alert')).toContainText('No answer from Anthropic');
      await expect(reply).toHaveValue('And a peg');
      expect(await made()).toEqual(['Plate']);
      // It is called off: the same.
      await answers(page, ['never']);
      await reply.press('Enter');
      await expect.poll(async () => (await standing(page)).sent.length).toBe(6);
      await panel(page).getByRole('button', { name: 'Cancel' }).click();
      await expect(reply).toHaveValue('And a peg');
      await expect(panel(page).getByRole('alert')).toHaveCount(0);
      expect(await made()).toEqual(['Plate']);

      await answers(page, [box('Peg'), says('Done.'), says('A plate and a peg.')]);
      await reply.press('Enter');
      await expect(panel(page)).toContainText('A plate and a peg.');
      await expect(reply).toHaveValue('');
      expect(await made()).toEqual(['Plate', 'Peg']);
      const { sent } = await standing(page);
      // The conversation goes along, without what came to nothing.
      expect(sent[6].body).toContain('The request: A plate');
      expect(sent[6].body).toContain('replies: And a peg');
      expect(sent[6].body).not.toContain('Lost');

      expect(await names(page)).toEqual([]);
      await panel(page).getByRole('button', { name: 'Accept' }).click();
      expect(await names(page)).toEqual(['Plate', 'Peg']);
      await expect(panel(page).getByRole('log')).toContainText('· Accepted');
      await store(page, (m) => m.undo());
      expect(await names(page)).toEqual([]);
      await panel(page).getByRole('button', { name: 'Assistant settings' }).click();
      await expect(page.getByRole('dialog', { name: 'Assistant settings' })).toContainText('Spent since the app started: less than');
      expect(errors).toEqual([]);
    });

    test('a key pasted in a reply is not sent @mouse', async ({ page }) => {
      const key = `sk-ant-${'Ab1_'.repeat(10)}`;
      const reply = panel(page).getByRole('textbox', { name: 'Reply' });
      await answers(page, [box('Plate'), says('Done.'), says('A plate.')]);
      await ask(page, 'A plate');
      await reply.fill(`Use ${key}`);
      await reply.press('Enter');
      await expect(panel(page).getByRole('alert')).toContainText('so it was not sent');
      await expect(reply).toHaveValue('');
      expect((await standing(page)).sent).toHaveLength(3);
      await expect(panel(page).getByRole('button', { name: 'Accept' })).toBeVisible();
    });

    test('puts a question, with its options and room for another answer @mouse', async ({ page }) => {
      const question = gives('ask_user', { question: 'Which phone is it for?', options: ['Pixel 9', 'Another one'] });
      await answers(page, [question, question, says('Good to know.')]);
      await ask(page, 'A phone holder');
      await expect(panel(page)).toContainText('Which phone is it for?');
      await panel(page).getByRole('button', { name: 'Pixel 9' }).click();
      await expect(panel(page).getByRole('button', { name: 'Another one' })).toBeVisible();
      await panel(page).getByRole('textbox', { name: 'Answer' }).fill('75 mm wide');
      await panel(page).getByRole('button', { name: 'Answer' }).click();
      await expect(panel(page)).toContainText('Good to know.');
      const { sent } = await standing(page);
      expect(sent[1].body).toContain('Pixel 9');
      expect(sent[2].body).toContain('75 mm wide');
    });

    test('Cancel calls the request off @mouse', async ({ page }) => {
      await answers(page, [box('Half done'), 'never']);
      await ask(page, 'A box');
      await expect.poll(async () => (await standing(page)).sent.length).toBe(2);
      await panel(page).getByRole('button', { name: 'Cancel' }).click();
      await expect(request(page)).toHaveValue('A box');
      expect((await standing(page)).canceled).toHaveLength(1);
      expect(await names(page)).toEqual([]);
      await expect(panel(page).getByRole('alert')).toHaveCount(0);
    });

    test('drops the request when the design changes under it @mouse', async ({ page }) => {
      await answers(page, [box('Plate'), says('Done.'), says('A plate.')]);
      await ask(page, 'A plate');
      await expect(panel(page).getByRole('button', { name: 'Accept' })).toBeVisible();
      await store(page, (m) => m.addShape('box'));
      await expect(panel(page).getByRole('alert')).toContainText('The design changed meanwhile');
      expect(await names(page)).toHaveLength(1);
      expect(await store(page, (m) => m.assistantHolds())).toBe(false);
    });

    test('says in plain words what went wrong @mouse', async ({ page }) => {
      await answers(page, [
        { status: 401, wait: null, text: '{"error":{"message":"invalid x-api-key"}}' },
        { status: 400, wait: null, text: '{"error":{"message":"Your credit balance is too low"}}' },
        { status: 0, wait: null, text: 'connection refused' },
        message([{ type: 'text', text: 'I was go' }], 'max_tokens'),
      ]);
      await opener(page).click();
      for (const word of ['refused the key', 'no credit left', 'No answer from Anthropic', 'cut off']) {
        await request(page).fill('A box');
        await request(page).press('Enter');
        await expect(panel(page).getByRole('alert')).toContainText(word);
      }
    });

    test('lights up the control it points at, until it is pressed @mouse', async ({ page }) => {
      await answers(page, [gives('show_control', { control: 'units' }), says('Choose inches there.')]);
      await ask(page, 'How do I work in inches?');
      await expect(panel(page)).toContainText('Choose inches there.');
      const lit = page.locator('[data-lit]');
      await expect(lit).toHaveCount(1);
      await lit.getByRole('button', { name: 'File' }).click();
      await expect(lit).toHaveCount(0);
      await expect(page.getByRole('menu').getByText('Units…')).toBeVisible();
    });

    test('goes on with the chat after the preview is taken, and tells the model what changed since @mouse', async ({ page }) => {
      await answers(page, [box('Plate'), says('Done.'), says('A plate.')]);
      await ask(page, 'A plate');
      await panel(page).getByRole('button', { name: 'Accept' }).click();
      await answers(page, [says('It is 10 mm thick.')]);
      await request(page).fill('How thick is it?');
      await request(page).press('Enter');
      await expect(panel(page).getByRole('log')).toContainText('It is 10 mm thick.');
      await expect(panel(page).getByRole('log').getByRole('listitem')).toHaveCount(4);
      const last = async (): Promise<string> => (await standing(page)).sent.slice(-1)[0].body;
      expect(await last()).toContain('The user accepted what you made');
      expect(await last()).not.toContain('as they stand now');
      await store(page, (m) => m.updateSelected((n) => ({ ...n, name: 'Slab' })));
      await answers(page, [says('I see.')]);
      await request(page).fill('And now?');
      await request(page).press('Enter');
      await expect(panel(page).getByRole('log')).toContainText('I see.');
      expect(await last()).toContain('as they stand now');
      expect(await last()).toContain('Slab');
    });

    test('another model goes on from the words of the chat @mouse', async ({ page }) => {
      await answers(page, [says('Forty two.')]);
      await ask(page, 'How many?');
      await expect(panel(page).getByRole('log')).toContainText('Forty two.');
      const warning = panel(page).getByText("reloads this chat's context");
      await expect(warning).toHaveCount(0);
      await pick(page, 'Claude Haiku 5.5');
      await expect(models(page)).toHaveCount(0);
      await expect(request(page)).toBeFocused();
      await expect(warning).toBeVisible();
      await answers(page, [says('Still so.')]);
      await request(page).fill('Sure?');
      await request(page).press('Enter');
      await expect(panel(page).getByRole('log')).toContainText('Still so.');
      await expect(warning).toHaveCount(0);
      const [, second] = (await standing(page)).sent;
      expect(second.model).toBe('claude-haiku-5-5');
      expect(second.body).toContain('Earlier in this conversation');
      expect(second.body).toContain('You: Forty two.');
    });

    test('keeps the chats of a design, to go on with or delete @mouse', async ({ page }) => {
      const log = panel(page).getByRole('log');
      await answers(page, [says('One.'), says('Two.')]);
      await ask(page, 'First question');
      await expect(log).toContainText('One.');
      await panel(page).getByRole('button', { name: 'New chat' }).click();
      await expect(log.getByRole('listitem')).toHaveCount(0);
      await request(page).fill('Second question');
      await request(page).press('Enter');
      await expect(log).toContainText('Two.');
      // The second was asked with nothing of the first.
      expect((await standing(page)).sent[1].body).not.toContain('First question');

      const history = panel(page).getByRole('tab', { name: 'History' });
      const cards = page.locator('.ai-card');
      await history.click();
      await expect(cards).toHaveCount(2);
      await expect(cards.filter({ hasText: 'First question' })).toContainText('Anthropic · Claude Sonnet 5.6');
      await cards.getByRole('button', { name: /^First question/ }).click();
      await expect(log).toContainText('One.');
      await expect(log).not.toContainText('Two.');
      await history.click();
      await cards.filter({ hasText: 'First question' }).getByRole('button', { name: 'Delete chat' }).click();
      await expect(cards).toHaveCount(1);

      // All of them go from the settings, once that is confirmed.
      const settings = page.getByRole('dialog', { name: 'Assistant settings' });
      const clear = settings.getByRole('button', { name: 'Clear', exact: true });
      await panel(page).getByRole('button', { name: 'Assistant settings' }).click();
      page.once('dialog', (d) => void d.dismiss());
      await clear.click();
      await expect(clear).toBeEnabled();
      page.once('dialog', (d) => void d.accept());
      await clear.click();
      await expect(settings).toContainText('Chat history cleared.');
      await expect(clear).toBeDisabled();
      await settings.getByRole('button', { name: 'Close' }).click();
      await expect(panel(page)).toContainText('No chats about this design yet.');
      await panel(page).getByRole('tab', { name: 'Chat' }).click();
      await expect(log.getByRole('listitem')).toHaveCount(0);

      // Another design has chats of its own.
      await answers(page, [says('Three.')]);
      await request(page).fill('Third question');
      await request(page).press('Enter');
      await expect(log).toContainText('Three.');
      await store(page, (m) => m.startProject('Another'));
      await expect(log.getByRole('listitem')).toHaveCount(0);
      await history.click();
      await expect(panel(page)).toContainText('No chats about this design yet.');
    });

    test('lists what is selected, and past a few only how many @mouse', async ({ page }) => {
      await opener(page).click();
      await expect(context(page)).toHaveText(['Workspace']);
      await store(page, (m) => {
        for (let i = 0; i < 8; i++) m.addShape('box');
        m.select(m.getState().doc.scene.slice(0, 2).map((n) => n.id));
      });
      await expect(context(page)).toHaveCount(2);
      await store(page, (m) => m.select(m.getState().doc.scene.map((n) => n.id)));
      await expect(context(page)).toHaveText(['8 objects selected']);
    });

    test.describe('in Robot mode', () => {
      /** A body and a wheel beside it, in Robot mode. */
      const body = async (page: Page): Promise<string[]> => {
        const ids = await store(page, (m) => {
          m.addShape('box');
          m.addShape('cylinder');
          const ids = m.getState().doc.scene.slice(-2).map((n) => n.id);
          m.enterRobotMode();
          return ids;
        });
        return ids;
      };
      const robot = (page: Page) => store(page, (m) => m.getState().doc.robot ?? null);

      test('sets up joints, says what is different, and Accept makes it one step to undo @mouse', async ({ page, errors }) => {
        const [parent, child] = await body(page);
        await answers(page, [gives('add_joint', { parent, child, type: 'continuous', axis: [1, 0, 0], at_middle_of: child, name: 'Left wheel', motor: '37d-70' }), gives('set_links', { ids: [child], material: 'rubber', collides_as: 'cylinder' }), says('Done.'), says('The wheel turns on its axle.')]);
        await store(page, (m) => m.showChecks(true));
        await ask(page, 'Hang the wheel from the body');
        await expect(panel(page).getByRole('log')).toContainText('The wheel turns on its axle.');
        const different = panel(page).getByRole('list', { name: 'What is different' });
        await expect(different).toContainText('New joints: Left wheel');
        await expect(different).toContainText('Weight or collisions:');
        // The checks can be read and not acted on, as what they tell of is not in the design yet.
        await expect(page.locator('.checks-panel')).toHaveAttribute('inert', '');
        // The tree shows the robot as it would be.
        await expect(page.locator('.robot-panel')).toContainText('Left wheel');
        expect(await robot(page)).toBeNull();
        const { sent } = await standing(page);
        const first = JSON.parse(sent[0].body) as { system: { text: string }[]; tools: { name: string }[] };
        expect(first.system[0].text).toContain('in its Robot mode');
        expect(first.tools.map((t) => t.name)).not.toContain('add_shape');
        expect(sent[3].body).toContain('Review by the app');

        await panel(page).getByRole('button', { name: 'Accept' }).click();
        expect((await robot(page))!.joints).toMatchObject([{ name: 'Left wheel', parent, child, type: 'continuous', motor: '37d-70' }]);
        expect((await robot(page))!.root).toBe(parent);
        await store(page, (m) => m.undo());
        expect((await robot(page))?.joints ?? []).toEqual([]);
        expect(errors).toEqual([]);
      });

      test('with a joint selected, changes that one alone, and Discard leaves the robot as it was @mouse', async ({ page }) => {
        const [parent, child] = await body(page);
        const joint = (await store(page, (m, [a, b]) => m.addJoint(a, b), [parent, child]))!;
        const before = await robot(page);
        await answers(page, [gives('set_links', { ids: [parent], grams: 5 }), gives('change_joints', { ids: [joint], upper: 30 }), says('Done.'), says('It goes to 30 degrees.')]);
        await ask(page, 'Only to 30 degrees');
        await expect(panel(page).getByRole('log')).toContainText('It goes to 30 degrees.');
        const { sent } = await standing(page);
        expect(sent[0].body).toContain('The joints selected');
        expect(sent[1].body).toContain('did not select that link');
        await expect(panel(page).getByRole('list', { name: 'What is different' }).getByRole('listitem')).toHaveCount(1);
        await panel(page).getByRole('button', { name: 'Discard' }).click();
        expect(await robot(page)).toEqual(before);
      });

      test('a chat goes on from one mode in the other, by its words @mouse', async ({ page }) => {
        await answers(page, [says('A box.'), says('Two links.')]);
        await ask(page, 'What is this?');
        await expect(panel(page).getByRole('log')).toContainText('A box.');
        await body(page);
        await request(page).fill('And now?');
        await request(page).press('Enter');
        await expect(panel(page).getByRole('log')).toContainText('Two links.');
        const { sent } = await standing(page);
        expect(sent[1].body).toContain('You: A box.');
        expect(sent[1].body).toContain('The robot as it stands now');
      });

      test('points at what Robot mode has @mouse', async ({ page }) => {
        await body(page);
        await answers(page, [gives('show_control', { control: 'test-drive' }), says('Press Test drive.')]);
        await ask(page, 'How do I run it?');
        await expect(panel(page).getByRole('log')).toContainText('Press Test drive.');
        await expect(page.locator('.inspector').getByRole('tab', { name: 'Properties' })).toHaveAttribute('data-lit', '');
        await page.locator('.inspector').getByRole('tab', { name: 'Properties' }).click();
        await expect(page.getByRole('button', { name: 'Test drive', exact: true })).toHaveAttribute('data-lit', '');
      });
    });

    test('a key pasted in the request is not sent, and is not left standing @mouse', async ({ page }) => {
      const key = `sk-ant-${'Ab1_'.repeat(10)}`;
      await ask(page, `Use ${key} and make a cube`);
      await expect(panel(page)).toContainText('so it was not sent');
      expect((await standing(page)).sent).toEqual([]);
      await expect(request(page)).toHaveValue('');
      expect(await page.evaluate(() => document.body.innerHTML + JSON.stringify({ ...localStorage }))).not.toContain(key);
    });

    test('saves a report of all that was sent, pictures too, and opens the data policies @mouse', async ({ page }) => {
      await opener(page).click();
      await panel(page).getByRole('button', { name: 'Assistant settings' }).click();
      const settings = page.getByRole('dialog', { name: 'Assistant settings' });
      // No link or button looks picked as it opens.
      await expect(settings.getByRole('heading', { name: 'Assistant settings' })).toBeFocused();
      const save = settings.getByRole('button', { name: 'Export…' });
      await expect(save).toBeDisabled();
      await settings.getByRole('button', { name: 'Close' }).click();
      await answers(page, [box('Slab'), says('A slab.'), says('A slab.')]);
      await request(page).fill('Make a slab');
      await request(page).press('Enter');
      await panel(page).getByRole('button', { name: 'Discard' }).click();
      await panel(page).getByRole('button', { name: 'Assistant settings' }).click();
      await settings.getByRole('listitem', { name: 'OpenAI' }).getByRole('link', { name: 'Data policy' }).click();
      expect((await standing(page)).opened).toEqual(['openai']);
      const download = page.waitForEvent('download');
      await save.click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/^plastikcad-ai-log-.*\.html$/);
      const html = await readFile(await file.path(), 'utf8');
      expect(html).toContain('The request: Make a slab');
      expect(html).toContain('<img src="data:image/png;base64,');
      expect(html.match(/<section>/g)).toHaveLength((await standing(page)).sent.length);
    });

    test('is not in the viewer for phones @phone', async ({ page }) => {
      await expect(page.getByRole('button', { name: 'Assistant' })).toHaveCount(0);
    });
  });

  test('offers the services there is a key for, and a chat goes on with its own @mouse', async ({ page }) => {
    await standIn(page, { mistral: 'k', gemini: 'k' });
    await openApp(page);
    await opener(page).click();
    await model(page).click();
    await expect(panel(page).getByRole('menu').getByRole('heading')).toHaveText(['Google', 'Mistral']);
    await page.keyboard.press('Escape');
    await expect(models(page)).toHaveCount(0);
    await pick(page, 'Mistral 5 Flash');
    await expect(model(page)).toHaveText('Mistral 5 Flash');
    // A chat is gone on with in its own.
    await store(page, (m) => m.openChat({ id: 'c1', project: m.getState().doc.id, at: 1, model: 'gemini-helium', messages: [{ by: 'user', text: 'Hello' }] }));
    await expect(model(page)).toHaveText('Gemini Helium');
    await store(page, (m) => m.openChat({ id: 'c2', project: m.getState().doc.id, at: 1, model: 'mistral-5-flash', messages: [{ by: 'user', text: 'Hello' }] }));
    await expect(model(page)).toHaveText('Mistral 5 Flash');
    // Without its key it goes on with another.
    await panel(page).getByRole('button', { name: 'Assistant settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Assistant settings' });
    await settings.getByRole('listitem', { name: 'Mistral' }).getByRole('button', { name: 'Remove key' }).click();
    await expect(model(page)).toHaveText(/^Gemini/);
    await settings.getByRole('button', { name: 'Close' }).click();
    await model(page).click();
    await expect(panel(page).getByRole('menu').getByRole('heading')).toHaveText(['Google']);
  });

  test('works with the models of Ollama, without a key, and stays with them while it is off @mouse', async ({ page }) => {
    const local = [{ name: 'gemma4:12b', sees: true, context: 262144 }, { name: 'tiny:1b', sees: false, context: 8192 }];
    await standIn(page, {}, local);
    await openApp(page);
    await opener(page).click();
    await expect(model(page)).toHaveText('gemma4:12b');
    const done = { status: 200, wait: null, text: JSON.stringify({ done_reason: 'stop', message: { role: 'assistant', content: 'Hello.' }, prompt_eval_count: 100, eval_count: 5 }) };
    await answers(page, [done, done]);
    await request(page).fill('Hi');
    await request(page).press('Enter');
    await expect(panel(page).getByRole('log')).toContainText('Hello.');
    // It costs nothing, and none is named.
    await expect(panel(page).getByRole('log')).not.toContainText('$');
    const sent = async (): Promise<Record<string, any>> => JSON.parse((await standing(page)).sent.slice(-1)[0].body) as Record<string, any>;
    // Ollama's own 4096 would not hold the instructions.
    expect((await sent()).options.num_ctx).toBe(32768);
    await panel(page).getByRole('button', { name: 'Assistant settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Assistant settings' });
    const row = settings.getByRole('listitem', { name: 'Ollama' });
    await expect(row).toContainText('2 models that can use tools');
    await row.getByLabel('Context').selectOption('64K');
    await settings.getByRole('button', { name: 'Close' }).click();
    await request(page).fill('Again');
    await request(page).press('Enter');
    await expect(panel(page).getByRole('log').getByText('Hello.')).toHaveCount(2);
    expect((await sent()).options.num_ctx).toBe(65536);

    // With Ollama off and a key for another service, nothing goes there unasked.
    await page.evaluate(() => {
      const s = (window as unknown as Win).__standIn;
      s.local = null;
      s.keys.anthropic = 'k';
    });
    await model(page).click();
    await expect(models(page).first()).toHaveText('Claude Sonnet 5.6');
    await page.keyboard.press('Escape');
    await expect(model(page)).toHaveText('gemma4:12b');
    await expect(panel(page)).toContainText('Ollama is not running.');
    await request(page).fill('More');
    await expect(panel(page).getByRole('button', { name: 'Ask' })).toBeDisabled();
    await panel(page).getByRole('button', { name: 'Assistant settings' }).click();
    await row.getByRole('link', { name: 'Get Ollama' }).click();
    expect((await standing(page)).opened).toEqual(['ollama']);
  });

  test('asks for a key first, and never shows it again @mouse', async ({ page }) => {
    await standIn(page, {});
    await openApp(page);
    await opener(page).click();
    await expect(panel(page)).toContainText('Add an API key to enable AI features.');
    await expect(request(page)).toHaveCount(0);
    await expect(model(page)).toHaveCount(0);
    await expect(panel(page).getByRole('tab')).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: 'Assistant settings' })).toBeVisible();
    await panel(page).getByRole('button', { name: 'Add API key' }).click();
    const settings = page.getByRole('dialog', { name: 'Assistant settings' });
    const mistral = settings.getByRole('listitem', { name: 'Mistral' });
    await mistral.getByRole('button', { name: 'Add key' }).click();
    const key = settings.getByLabel('API key for Mistral');
    await key.fill(' secret-1 ');
    await settings.getByRole('button', { name: 'Save' }).click();
    await expect(settings).toContainText('Key saved in the system keychain.');
    await expect(key).toHaveCount(0);
    await expect(mistral.getByRole('button', { name: 'Remove key' })).toBeVisible();
    expect((await standing(page)).keys).toEqual({ mistral: 'secret-1' });
    await settings.getByRole('button', { name: 'Close' }).click();
    await expect(request(page)).toBeVisible();
    await expect(model(page)).toHaveText(/Mistral/);
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('secret-1');
  });
});
