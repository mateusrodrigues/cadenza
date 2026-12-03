import type { Page, Worker } from '@playwright/test';
import { expect, PAGE_URL, test } from './fixtures';
import { type StubServer, startStubServer } from './stub-server';

// Writing languages: the picker in Settings and onboarding, migration from the single English
// `dialect`, and the selection reaching the check request.

// The port test builds are granted host access to (E2E_STUB_ORIGIN in wxt.config.ts).
const STUB = 'http://127.0.0.1:4600';
let stub: StubServer;

test.beforeAll(async () => {
  stub = await startStubServer(4600);
});
test.afterAll(async () => {
  await stub.close();
});

const box = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const flagOf = (page: Page, name: string) =>
  page
    .locator('.lang-row')
    .filter({ has: box(page, name) })
    .locator('img.flag');
const checkedLanguages = (page: Page) =>
  page
    .locator('#language-rows input[type="checkbox"]:checked')
    .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));

async function storedLanguages(worker: Worker): Promise<unknown> {
  return worker.evaluate(
    async () =>
      ((await chrome.storage.local.get('settings')).settings as { languages?: unknown } | undefined)
        ?.languages,
  );
}

async function openWriting(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/options.html#writing`);
  await expect(page.locator('#language-rows .lang-row')).toHaveCount(6);
}

test.describe('Settings: languages you write in', () => {
  test.use({ browserLocale: 'en-US' });

  test('every language shows its flag; check and uncheck are saved', async ({
    context,
    extensionId,
    worker,
  }) => {
    const page = await context.newPage();
    await openWriting(page, extensionId);
    for (const [name, flag] of [
      ['English', 'us'],
      ['Portuguese', 'br'],
      ['Spanish', 'es'],
      ['French', 'fr'],
      ['German', 'de'],
      ['Italian', 'it'],
    ] as const) {
      await expect(flagOf(page, name)).toHaveAttribute('src', new RegExp(`/flags/${flag}\\.svg$`));
      // The flag is decorative: the language name labels the row.
      await expect(flagOf(page, name)).toHaveAttribute('alt', '');
      expect(
        await flagOf(page, name).evaluate((img: HTMLImageElement) => img.naturalWidth),
      ).toBeGreaterThan(0);
    }
    await expect(box(page, 'English')).toBeChecked();

    await box(page, 'French').check();
    await box(page, 'German').check();
    await expect.poll(() => storedLanguages(worker)).toEqual(['en-US', 'fr', 'de']);

    await box(page, 'French').uncheck();
    await expect.poll(() => storedLanguages(worker)).toEqual(['en-US', 'de']);
  });

  test('the last language cannot be unchecked', async ({ context, extensionId, worker }) => {
    const page = await context.newPage();
    await openWriting(page, extensionId);
    await box(page, 'Spanish').check();
    await box(page, 'English').uncheck();
    await expect.poll(() => storedLanguages(worker)).toEqual(['es']);

    const spanish = box(page, 'Spanish');
    await expect(spanish).toHaveAttribute('aria-disabled', 'true');
    await expect(spanish).toHaveAttribute('title', 'Cadenza needs at least one language.');
    // Refused by mouse and by keyboard. (aria-disabled, so Playwright needs force to click it.)
    await spanish.click({ force: true });
    await expect(spanish).toBeChecked();
    await spanish.focus();
    await page.keyboard.press('Space');
    await expect(spanish).toBeChecked();
    await page.waitForTimeout(300);
    expect(await storedLanguages(worker)).toEqual(['es']);

    // Once another is checked, it can go again.
    await box(page, 'Italian').check();
    await expect(spanish).not.toHaveAttribute('aria-disabled', 'true');
    await spanish.uncheck();
    await expect.poll(() => storedLanguages(worker)).toEqual(['it']);
  });

  test('changing the variant swaps the flag, checks the language, and survives a reload', async ({
    context,
    extensionId,
    worker,
  }) => {
    const page = await context.newPage();
    await openWriting(page, extensionId);
    await expect(box(page, 'Portuguese')).not.toBeChecked();
    await expect(flagOf(page, 'Portuguese')).toHaveAttribute('src', /\/flags\/br\.svg$/);

    // Picking a variant of an unchecked language checks it.
    await page.getByLabel('Portuguese variant').selectOption('pt-PT');
    await expect(flagOf(page, 'Portuguese')).toHaveAttribute('src', /\/flags\/pt\.svg$/);
    await expect(box(page, 'Portuguese')).toBeChecked();

    await page.getByLabel('English variant').selectOption('en-GB');
    await expect(flagOf(page, 'English')).toHaveAttribute('src', /\/flags\/gb\.svg$/);
    await page.getByLabel('English variant').selectOption('en-AU');
    await expect(flagOf(page, 'English')).toHaveAttribute('src', /\/flags\/au\.svg$/);
    await box(page, 'French').check();
    await expect.poll(() => storedLanguages(worker)).toEqual(['en-AU', 'pt-PT', 'fr']);

    await page.reload();
    await expect(page.locator('#language-rows .lang-row')).toHaveCount(6);
    expect(await checkedLanguages(page)).toEqual(['en', 'pt', 'fr']);
    await expect(page.getByLabel('English variant')).toHaveValue('en-AU');
    await expect(page.getByLabel('Portuguese variant')).toHaveValue('pt-PT');
    await expect(flagOf(page, 'English')).toHaveAttribute('src', /\/flags\/au\.svg$/);
    await expect(flagOf(page, 'Portuguese')).toHaveAttribute('src', /\/flags\/pt\.svg$/);

    // An unchecked language keeps its variant: uncheck Portuguese, reload, check it again.
    await box(page, 'Portuguese').uncheck();
    await expect.poll(() => storedLanguages(worker)).toEqual(['en-AU', 'fr']);
    await page.reload();
    await expect(page.locator('#language-rows .lang-row')).toHaveCount(6);
    await expect(box(page, 'Portuguese')).not.toBeChecked();
  });
});

test.describe('onboarding preselects the browser languages plus English', () => {
  test.describe('Brazilian browser', () => {
    test.use({ browserLocale: 'pt-BR' });
    test('Portuguese (Brazil) and English (US) are checked; Continue saves them', async ({
      context,
      extensionId,
      worker,
    }) => {
      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/onboarding.html`);
      await expect(
        page.getByRole('heading', { name: 'Which languages do you write in?' }),
      ).toBeVisible();
      await expect(page.locator('#language-rows .lang-row')).toHaveCount(6);
      await expect.poll(() => checkedLanguages(page)).toEqual(['en', 'pt']);
      await expect(page.getByLabel('Portuguese variant')).toHaveValue('pt-BR');
      await expect(page.getByLabel('English variant')).toHaveValue('en-US');
      await expect(flagOf(page, 'Portuguese')).toHaveAttribute('src', /\/flags\/br\.svg$/);

      await box(page, 'Spanish').check();
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.locator('#step-choose')).toBeVisible();
      await expect.poll(() => storedLanguages(worker)).toEqual(['en-US', 'pt-BR', 'es']);

      // Back returns to the languages step with the choice kept.
      await page.locator('#step-choose').getByRole('button', { name: 'Back' }).click();
      await expect(page.locator('#step-languages')).toBeVisible();
      expect(await checkedLanguages(page)).toEqual(['en', 'pt', 'es']);
    });
  });

  test.describe('British browser', () => {
    test.use({ browserLocale: 'en-GB' });
    test('only English, in the browser variant', async ({ context, extensionId }) => {
      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/onboarding.html`);
      await expect(page.locator('#language-rows .lang-row')).toHaveCount(6);
      await expect.poll(() => checkedLanguages(page)).toEqual(['en']);
      await expect(page.getByLabel('English variant')).toHaveValue('en-GB');
      await expect(flagOf(page, 'English')).toHaveAttribute('src', /\/flags\/gb\.svg$/);
    });
  });
});

test('settings saved with the old English dialect move to languages', async ({
  context,
  extensionId,
  worker,
}) => {
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      settings: {
        version: 2,
        enabled: true,
        providers: [],
        activeProviderId: null,
        dialect: 'en-GB',
        categories: ['correctness', 'clarity', 'style', 'tone'],
        disabledSites: [],
      },
    });
  });
  const page = await context.newPage();
  await openWriting(page, extensionId);
  expect(await checkedLanguages(page)).toEqual(['en']);
  await expect(page.getByLabel('English variant')).toHaveValue('en-GB');
  await expect(flagOf(page, 'English')).toHaveAttribute('src', /\/flags\/gb\.svg$/);

  // The first save writes `languages` and drops the old `dialect`.
  await box(page, 'Italian').check();
  await expect.poll(() => storedLanguages(worker)).toEqual(['en-GB', 'it']);
  const stored = await worker.evaluate(
    async () => (await chrome.storage.local.get('settings')).settings,
  );
  expect(stored).not.toHaveProperty('dialect');
});

test('the chosen languages reach the check request', async ({ context, extensionId, worker }) => {
  await worker.evaluate(async (baseURL) => {
    await chrome.storage.local.set({
      settings: {
        version: 2,
        enabled: true,
        providers: [
          {
            id: 'stub',
            name: 'Stub',
            presetId: 'custom',
            kind: 'openai-compatible',
            baseURL,
            apiKey: null,
            model: 'stub-model',
            explanations: false,
            slowMode: false,
          },
        ],
        activeProviderId: 'stub',
        languages: ['en-US'],
        categories: ['correctness', 'clarity', 'style', 'tone'],
        disabledSites: [],
      },
    });
  }, `${STUB}/v1`);

  // Choose Portuguese (Brazil) in Settings, next to the American English already there.
  const options = await context.newPage();
  await openWriting(options, extensionId);
  await options.evaluate(
    (origin) => chrome.runtime.sendMessage({ type: 'cadenza/allow-origin', origin }),
    STUB,
  );
  await box(options, 'Portuguese').check();
  await expect.poll(() => storedLanguages(worker)).toEqual(['en-US', 'pt-BR']);

  const page = await context.newPage();
  await page.goto(PAGE_URL);
  await page.locator('#textarea').click();
  await page.keyboard.type('Vejo você amanhã. See you tomorow.');
  await expect(page.locator('cadenza-overlay')).toHaveAttribute('data-count', '1', {
    timeout: 15_000,
  });
  const prompt = stub.prompts.at(-1) ?? '';
  expect(prompt).toContain('copy editor for American English and Brazilian Portuguese');
  expect(prompt).toContain(
    'Use American English for English and Brazilian Portuguese for Portuguese.',
  );
  expect(prompt).not.toContain('European Portuguese');

  // Switching to Portugal changes the next request.
  await options.getByLabel('Portuguese variant').selectOption('pt-PT');
  await expect.poll(() => storedLanguages(worker)).toEqual(['en-US', 'pt-PT']);
  const sent = stub.prompts.length;
  await page.locator('#textarea').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Teh end.');
  await expect.poll(() => stub.prompts.length, { timeout: 15_000 }).toBeGreaterThan(sent);
  await expect
    .poll(() => stub.prompts.at(-1) ?? '', { timeout: 15_000 })
    .toContain('American English and European Portuguese');
});
