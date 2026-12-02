#!/usr/bin/env node
// Screenshots of the writing-language picker for PR #9, taken from the production build
// (`npm run build`, no test stubs) at 1280×800 in light and dark.
// Usage: npm run build && node scripts/screenshots-writing-languages.mjs
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const ROOT = new URL('..', import.meta.url).pathname;
const EXTENSION = join(ROOT, 'packages/extension/.output/chrome-mv3');
const OUT = join(ROOT, 'docs/images/writing-languages');
const viewport = { width: 1280, height: 800 };

async function launch(colorScheme, locale) {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    viewport,
    colorScheme,
    locale,
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  return { context, id: new URL(worker.url()).host };
}

async function settled(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() =>
    [...document.querySelectorAll('img.flag')].every((i) => i.complete && i.naturalWidth > 0),
  );
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
}

async function options(colorScheme) {
  const { context, id } = await launch(colorScheme, 'en-US');
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html#writing`);
  const box = (name) => page.getByRole('checkbox', { name, exact: true });
  await page.getByLabel('English variant').selectOption('en-GB');
  await box('Portuguese').check();
  await box('French').check();
  await page.locator('#languages').scrollIntoViewIfNeeded();
  await settled(page);
  await page.screenshot({ path: join(OUT, `options-writing-${colorScheme}.png`) });
  if (colorScheme === 'light') {
    await page.getByLabel('Portuguese variant').selectOption('pt-PT');
    await settled(page);
    await page.screenshot({ path: join(OUT, 'options-writing-portugal-light.png') });
  }
  await context.close();
}

async function onboarding(colorScheme) {
  // A Brazilian browser: onboarding preselects Portuguese (Brazil) plus English.
  const { context, id } = await launch(colorScheme, 'pt-BR');
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/onboarding.html`);
  await page.getByRole('heading', { name: 'Which languages do you write in?' }).waitFor();
  await page.locator('#language-rows input:checked').first().waitFor();
  await settled(page);
  await page.screenshot({ path: join(OUT, `onboarding-languages-${colorScheme}.png`) });
  await context.close();
}

for (const scheme of ['light', 'dark']) {
  await options(scheme);
  await onboarding(scheme);
}
console.log(`Screenshots in ${OUT}`);
