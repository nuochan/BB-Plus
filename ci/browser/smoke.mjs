import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import { checkQueueDatabase } from './queue-db-smoke.mjs';

const extension = resolve('build');
const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
const profile = await mkdtemp(join(tmpdir(), 'bb-plus-ci-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
    ],
  });
  context.setDefaultTimeout(15000);

  // Never require a real X account or live X responses.
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      if (url.hostname === 'x.com') {
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body>Fixture</body></html>' });
      } else {
        await route.abort();
      }
    } else {
      await route.continue();
    }
  });

  const isExtensionWorker = w => {
    const url = new URL(w.url());
    return url.protocol === 'chrome-extension:' &&
      url.pathname === '/' + manifest.background.service_worker.replace(/^\//, '');
  };
  const worker = context.serviceWorkers().find(isExtensionWorker)
    ?? await context.waitForEvent('serviceworker', {
      predicate: isExtensionWorker,
      timeout: 30000,
    });
  const id = new URL(worker.url()).host;

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('chrome-extension://' + id + '/' + manifest.action.default_popup);
  await page.locator('body').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => chrome.runtime.id), id);
  await page.evaluate(() => chrome.storage.sync.set({ suspendedBlockCollection: true, skipVerified: false }));
  const response = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'pop_user_from_queue' }));
  assert.deepEqual(response, { status: 'SUCCESS', result: null }, 'background messaging must work');
  assert.ok((await page.locator('body').innerText()).trim().length > 0, 'popup must render');

  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get({ canLoad: false })).canLoad), false);
  const origin = 'chrome-extension://' + id;
  await page.waitForFunction(() => document.querySelector('#blocked-user-queue-length').textContent === '0');
  await page.evaluate(() => chrome.storage.local.set({
    BlockQueue: [{ user_id: '1003', user: { name: 'Migrated account', screen_name: 'migrated' }, reason: 1 }],
  }));
  const queuePage = await context.newPage();
  await queuePage.goto(origin + '/src/pages/queue/index.html');
  await page.waitForFunction(async () =>
    (await chrome.storage.local.get('BlockQueue')).BlockQueue === null &&
    document.querySelector('#blocked-user-queue-length').textContent === '1'
  );
  const migrated = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'pop_user_from_queue' }));
  assert.equal(migrated.status, 'SUCCESS');
  assert.equal(migrated.result?.user_id, '1003', 'the worker must see the row migrated by the queue page');
  await queuePage.close();

  const xPage = await context.newPage();
  await xPage.goto('https://x.com/');
  await xPage.waitForLoadState('load');
  assert.equal(await xPage.locator('#injected-blue-block-xhr').count(), 0, 'no interception before startup consent');

  const consentPage = await context.newPage();
  await consentPage.goto(origin + '/src/pages/consent/index.html');
  await consentPage.locator('#accept').click();
  await page.waitForFunction(async () => (await chrome.storage.local.get({ canLoad: false })).canLoad === true);
  await xPage.reload();
  await xPage.locator('#injected-blue-block-xhr').waitFor({ state: 'attached' });
  await xPage.close();

  await page.goto('chrome-extension://' + id + '/src/pages/consent/index.html');
  await page.locator('body').waitFor({ state: 'visible' });
  assert.ok(await page.locator('#accept').count(), 'consent accept control must exist');
  assert.ok(await page.locator('#refuse').count(), 'consent refuse control must exist');

  await page.goto('chrome-extension://' + id + '/src/pages/integrations/index.html');
  await page.locator('#integrations-warning').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#integrations-ui').isVisible(), false, 'integration settings require consent');
  await page.locator('#consent-check').check();
  await page.locator('#consent-accept').click();
  await page.locator('#integrations-ui').waitFor({ state: 'visible' });
  await page.locator('#revoke-button').click();
  await page.locator('#integrations-warning').waitFor({ state: 'visible' });

  assert.deepEqual(errors, [], 'extension pages must not throw uncaught errors');
  await checkQueueDatabase(context);
  console.log('Chromium smoke passed: service worker, popup, consent page, integration warning/accept/revoke');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
