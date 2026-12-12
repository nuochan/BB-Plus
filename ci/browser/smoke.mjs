import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import { checkQueueDatabase } from './queue-db-smoke.mjs';

const extension = resolve('build');
const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.incognito, 'not_allowed');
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
        if (url.pathname === '/i/api/graphql/fixture/HomeTimeline') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{}}' });
        } else {
          await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body>Fixture</body></html>' });
        }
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
  const origin = 'chrome-extension://' + id;
  const popupUrl = origin + '/' + manifest.action.default_popup;
  const consentUrl = origin + '/src/pages/consent/index.html';

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto(consentUrl);
  assert.equal(await page.evaluate(() => chrome.runtime.id), id);
  await page.evaluate(() => chrome.storage.sync.set({ suspendedBlockCollection: true, skipVerified: false }));
  const response = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'claim_user_from_queue' }));
  assert.equal(response.status, 'ERROR', 'the background refuses a claim before startup consent');
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get({ startupConsentVersion: 0 })).startupConsentVersion), 0);
  await page.evaluate(() => chrome.storage.local.set({
    BlockQueue: [{ user_id: '1003', user: { name: 'Migrated account', screen_name: 'migrated' }, reason: 1 }],
  }));
  const queuePage = await context.newPage();
  await queuePage.goto(origin + '/src/pages/queue/index.html');
  // The popup counter can fall back to legacy storage. Check the index the claim actually reads.
  await page.waitForFunction(async () => {
    if ((await chrome.storage.local.get('BlockQueue')).BlockQueue !== null) return false;
    const stored = await new Promise(resolve => {
      const request = indexedDB.open('blue-blocker-db');
      request.onerror = () => resolve(-1);
      request.onsuccess = () => {
        const database = request.result;
        try {
          const transaction = database.transaction('block_queue', 'readonly');
          const count = transaction.objectStore('block_queue').index('queue').count();
          count.onsuccess = () => { const rows = count.result; database.close(); resolve(rows); };
          count.onerror = () => { database.close(); resolve(-1); };
        } catch {
          database.close();
          resolve(-1);
        }
      };
    });
    return stored === 1;
  });
  const initialXPage = await context.newPage();
  const probeInterception = fixturePage => fixturePage.evaluate(async () => {
    const clone = Response.prototype.clone;
    let calls = 0;
    Response.prototype.clone = function () { calls++; return clone.apply(this, arguments); };
    try {
      await fetch('/i/api/graphql/fixture/HomeTimeline');
      return calls;
    } finally {
      Response.prototype.clone = clone;
    }
  });
  await initialXPage.goto('https://x.com/');
  assert.equal(await initialXPage.locator('#injected-blue-block-xhr').count(), 0, 'no interception before startup consent');
  assert.equal(await probeInterception(initialXPage), 0, 'no page traffic cloned before startup consent');
  await initialXPage.close();

  const consentPage = await context.newPage();
  await consentPage.goto(consentUrl);
  await consentPage.locator('#accept').click();
  await page.waitForFunction(async () => (await chrome.storage.local.get('startupConsentVersion')).startupConsentVersion === 1);
  await page.goto(popupUrl);
  await page.locator('#button-general').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#blocked-user-queue-length').textContent === '1');

  const migrated = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'claim_user_from_queue' }));
  assert.equal(migrated.status, 'SUCCESS');
  if (migrated.result?.status !== 'claimed') {
    // A run that fails here must explain itself: dump the queue store, the
    // control record and the storage the counter reads.
    const diagnostics = await page.evaluate(async () => {
      const storage = await chrome.storage.local.get(null);
      return await new Promise(resolve => {
        const request = indexedDB.open('blue-blocker-db');
        request.onerror = () => resolve({ storage, db: 'open failed' });
        request.onsuccess = () => {
          const database = request.result;
          const out = { version: database.version };
          try {
            const transaction = database.transaction('block_queue', 'readonly');
            const store = transaction.objectStore('block_queue');
            const rows = store.getAll();
            rows.onsuccess = () => { out.rows = rows.result; };
            const control = store.get(['bb-plus', 'delivery']);
            control.onsuccess = () => { out.control = control.result ?? null; };
            // The claim limits its cursor to ReadyQueueRange (MIN_VALUE..MAX_VALUE);
            // run the same range from a page to tell a range problem from a worker problem.
            const ranged = store.index('queue').getAllKeys(IDBKeyRange.bound(Number.MIN_VALUE, Number.MAX_VALUE));
            ranged.onsuccess = () => { out.rangeKeys = ranged.result.map(String); };
            const allKeys = store.index('queue').getAllKeys();
            allKeys.onsuccess = () => { out.allKeys = allKeys.result.map(String); };
            transaction.oncomplete = () => { database.close(); resolve({ storage, db: out }); };
          } catch (error) {
            database.close();
            resolve({ storage, db: String(error) });
          }
        };
      });
    });
    console.log('claim diagnostics:', JSON.stringify({ migrated, diagnostics }));
    // Does the worker see the row on a second attempt? A claim that succeeds after a
    // delay points at the worker's database connection rather than at the data.
    const retried = await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 400));
      return chrome.runtime.sendMessage({ action: 'claim_user_from_queue' });
    });
    console.log('claim retry:', JSON.stringify(retried));
  }
  assert.equal(migrated.result.status, 'claimed', 'the worker can claim a migrated row after startup consent');
  assert.equal(migrated.result.user.user_id, '1003', 'the worker must see the row migrated by the queue page');
  const removed = await page.evaluate(token => chrome.runtime.sendMessage({
    action: 'finish_queued_action', data: { token, outcome: { kind: 'discard' } },
  }), migrated.result.token);
  assert.deepEqual(removed, { status: 'SUCCESS', result: true });
  await queuePage.close();

  const xPage = await context.newPage();
  await xPage.goto('https://x.com/');
  await xPage.locator('#injected-blue-block-xhr[data-active="true"]').waitFor({ state: 'attached' });
  await xPage.waitForFunction(() => !window.fetch.toString().includes('[native code]'));
  assert.equal(await probeInterception(xPage), 1, 'the enabled hook clones the matched response');

  const privacyPage = await context.newPage();
  await privacyPage.goto(origin + '/src/pages/consent/index.html');
  const resetFixture = { user_id: '1008', user: { name: 'Reset fixture', screen_name: 'reset_fixture' }, reason: 0 };
  const seeded = await page.evaluate(async user => {
    await chrome.storage.sync.set({ unblocked: { 1009: 'synced_fixture' } });
    await chrome.storage.local.set({ mxgaWhitelist: ['1010'], BlockCounter: 3, resetFixture: true });
    return Promise.all([
      chrome.runtime.sendMessage({ action: 'add_user_to_queue', data: user }),
      chrome.runtime.sendMessage({ action: 'add_user_to_history', data: { ...user, state: 0, time: Date.now() } }),
    ]);
  }, resetFixture);
  assert.ok(seeded.every(result => result.status === 'SUCCESS'));
  const historyPage = await context.newPage();
  await historyPage.goto(origin + '/src/pages/history/index.html');
  await historyPage.getByRole('button', { name: 'Match History count' }).click();
  await page.waitForFunction(async () => (await chrome.storage.local.get('BlockCounter')).BlockCounter === 1);
  const wrongSenderMatch = await page.evaluate(() => chrome.runtime.sendMessage({
    action: 'match_history_count', data: { toolbar: 1, history: 1 },
  }));
  assert.equal(wrongSenderMatch.status, 'ERROR', 'only the History page may match the toolbar count');
  await historyPage.close();
  const lateImport = await context.newPage();
  await lateImport.goto(origin + '/src/pages/queue/index.html#importer');
  await lateImport.evaluate(user => {
    const read = File.prototype.text;
    File.prototype.text = function() {
      if (this.name !== 'delayed.json') return read.call(this);
      return new Promise(resolve => { window.finishFixtureImport = () => resolve(JSON.stringify([user])); });
    };
    const transfer = new DataTransfer();
    transfer.items.add(new File([], 'delayed.json'));
    const input = document.querySelector('#block-import');
    input.files = transfer.files;
    input.dispatchEvent(new Event('input'));
  }, resetFixture);
  await lateImport.waitForFunction(() => typeof window.finishFixtureImport === 'function');
  await page.locator('#button-advanced').click();
  await page.locator('#advanced').waitFor({ state: 'visible' });
  const maskedDisplay = await page.locator('#advanced').evaluate(tab => {
    document.body.classList.remove('settings-ready');
    const display = getComputedStyle(tab).display;
    document.body.classList.add('settings-ready');
    return display;
  });
  assert.equal(maskedDisplay, 'none', 'the consent mask overrides the active tab before reload');
  privacyPage.once('dialog', dialog => dialog.dismiss());
  await privacyPage.locator('#withdraw').click();
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('resetFixture')).resetFixture), true,
    'dismissal must retain data');
  privacyPage.once('dialog', dialog => dialog.accept());
  await privacyPage.locator('#withdraw').click();
  await privacyPage.getByText('Consent withdrawn. Local BB-Plus data cleared.').waitFor();
  await page.getByRole('heading', { name: 'Consent required' }).waitFor();
  await page.locator('#advanced').waitFor({ state: 'hidden' });
  await page.locator('.blocked-users-count').waitFor({ state: 'hidden' });
  await lateImport.evaluate(() => window.finishFixtureImport());
  await lateImport.getByText('Import interrupted by the local data reset.').waitFor();
  await lateImport.close();
  assert.deepEqual(await page.evaluate(() => chrome.storage.local.get(['resetFixture', 'mxgaWhitelist', 'BlockCounter'])), {});
  assert.deepEqual(await page.evaluate(async () => (await chrome.storage.sync.get('unblocked')).unblocked), { 1009: 'synced_fixture' });
  const cleared = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('blue-blocker-db');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['block_queue', 'blocked_users']);
      const queue = tx.objectStore('block_queue').index('queue').count();
      const history = tx.objectStore('blocked_users').count();
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => { db.close(); resolve([queue.result, history.result]); };
    };
  }));
  assert.deepEqual(cleared, [0, 0], 'withdrawal must erase queued accounts and History in IndexedDB');
  await xPage.locator('#injected-blue-block-xhr[data-active="false"]').waitFor({ state: 'attached' });
  assert.equal(await probeInterception(xPage), 0, 'the hook stops cloning traffic after withdrawal');
  const withdrawn = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'claim_user_from_queue' }));
  assert.equal(withdrawn.status, 'ERROR', 'withdrawal pauses the queue');
  await privacyPage.close();
  const reopenedPopup = await context.newPage();
  const reviewDisclosure = async () => {
    await reopenedPopup.goto(popupUrl);
    await reopenedPopup.getByRole('heading', { name: 'Consent required' }).waitFor();
    assert.equal(await reopenedPopup.locator('.tabs').isVisible(), false, 'settings require startup consent');
    assert.equal(await reopenedPopup.locator('.blocked-users-count').isVisible(), false, 'Queue and History links require startup consent');
    await reopenedPopup.evaluate(() => {
      chrome.management.uninstallSelf = async options => {
        window.uninstallOptions = options;
        throw new Error('Uninstall cancelled in fixture');
      };
    });
    const uninstall = reopenedPopup.getByRole('button', { name: 'Uninstall BB-Plus' });
    await uninstall.click();
    await reopenedPopup.getByText('BB-Plus is still installed.', { exact: true }).waitFor();
    assert.equal(await uninstall.isEnabled(), true, 'cancelling uninstall restores the button');
    assert.deepEqual(await reopenedPopup.evaluate(() => window.uninstallOptions), { showConfirmDialog: true });
    const [disclosure] = await Promise.all([
      reopenedPopup.waitForEvent('popup'),
      reopenedPopup.getByRole('link', { name: 'Review disclosure' }).click(),
    ]);
    await disclosure.waitForURL(consentUrl);
    await disclosure.locator('#accept').waitFor({ state: 'visible' });
    return disclosure;
  };
  await (await reviewDisclosure()).close();
  const reopenedConsent = await reviewDisclosure();
  await reopenedConsent.locator('#accept').click();
  await reopenedPopup.close();
  await xPage.locator('#injected-blue-block-xhr[data-active="true"]').waitFor({ state: 'attached' });
  assert.equal(await probeInterception(xPage), 1, 'the existing hook resumes after renewed acceptance');
  await page.locator('#button-general').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#consent-required').isVisible(), false, 'acceptance restores settings');
  const leaseKey = 'QueueConsumerCriticalPoint';
  assert.equal(await page.evaluate(async key => (await chrome.storage.local.get(key))[key] ?? null, leaseKey), null,
    'an accepted X tab without headers does not take the consumer lease');
  const readyTab = await context.newPage();
  await readyTab.goto('https://x.com/');
  await readyTab.waitForFunction(() => !window.fetch.toString().includes('[native code]'));
  await readyTab.evaluate(() => fetch('/i/api/graphql/fixture/HomeTimeline', {
    headers: { authorization: 'Bearer fixture', 'x-csrf-token': 'fixture_csrf' },
  }));
  await page.waitForFunction(async key => Boolean((await chrome.storage.local.get(key))[key]), leaseKey);
  await readyTab.close();
  await xPage.close();

  const uncertain = {
    user_id: '1004', user: { name: 'Unconfirmed account', screen_name: 'unconfirmed' }, reason: 1,
  };
  await page.evaluate(user => chrome.runtime.sendMessage({ action: 'add_user_to_queue', data: user }), uncertain);
  const pending = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'claim_user_from_queue' }));
  assert.equal(pending.result.user.user_id, uncertain.user_id);
  const finishHold = await page.evaluate(async token => {
    const begin = await chrome.runtime.sendMessage({ action: 'begin_queued_action', data: { token } });
    if (!Number.isFinite(begin.result)) throw new Error('Dispatch could not start with consent');
    return chrome.runtime.sendMessage({
      action: 'finish_queued_action', data: { token, outcome: { kind: 'hold' } },
    });
  }, pending.result.token);
  assert.deepEqual(finishHold, { status: 'SUCCESS', result: true });

  const reviewPage = await context.newPage();
  await reviewPage.goto(origin + '/src/pages/queue/index.html');
  await reviewPage.getByText('Outcome unknown.', { exact: false }).waitFor();
  const exportPage = await context.newPage();
  await exportPage.goto(origin + '/src/pages/import/index.html');
  await exportPage.locator('#export-queue').check();
  const downloaded = exportPage.waitForEvent('download');
  await exportPage.locator('#export-mxga').click();
  const backup = JSON.parse(await readFile(await (await downloaded).path(), 'utf8'));
  assert.deepEqual(backup.data.hidden.ids, [], 'a held action must not export as a hidden account');
  await exportPage.close();
  reviewPage.once('dialog', dialog => dialog.accept());
  await reviewPage.getByRole('button', { name: 'retry', exact: true }).click();
  await reviewPage.getByText('Outcome unknown.', { exact: false }).waitFor({ state: 'hidden' });
  await reviewPage.getByRole('button', { name: 'remove', exact: true }).click();
  await reviewPage.getByText('your block queue is empty').waitFor();
  await reviewPage.close();

  for (const [userId, action] of [['1011', 'mute'], ['1012', 'block']]) {
    // Advance the fixture clock past the preceding action's dispatch gap.
    await worker.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 60_000;
    });
    const confirmedDelivery = await page.evaluate(async ({ userId, action }) => {
      const user = { user_id: userId, user: { name: action + ' fixture', screen_name: action + '_fixture' }, reason: 1 };
      const send = (action, data) => chrome.runtime.sendMessage({ action, data });
      await send('add_user_to_queue', user);
      const claim = await send('claim_user_from_queue');
      if (claim.result?.user?.user_id !== userId) throw new Error('Confirmed fixture could not reserve its account');
      const token = claim.result.token;
      const begin = await send('begin_queued_action', { token });
      if (!Number.isFinite(begin.result)) throw new Error('Confirmed fixture could not start dispatch');
      const data = { token, userId, outcome: { kind: 'record', state: 0, action } };
      return [await send('finish_queued_action', data), await send('finish_queued_action', data)];
    }, { userId, action });
    assert.deepEqual(confirmedDelivery, [{ status: 'SUCCESS', result: true }, { status: 'SUCCESS', result: false }]);
  }
  await page.waitForFunction(async () => {
    const { BlockCounter, BlockCounterApplied } = await chrome.storage.local.get(['BlockCounter', 'BlockCounterApplied']);
    return BlockCounter === 2 && BlockCounterApplied === 2;
  });

  const legacyHistory = await page.evaluate(() => chrome.runtime.sendMessage({
    action: 'add_user_to_history',
    data: { user_id: '1013', user: { name: 'Legacy fixture', screen_name: 'legacy_fixture' }, reason: 1, state: 0, time: Date.now() },
  }));
  assert.equal(legacyHistory.status, 'SUCCESS');
  const unavailableHistory = await page.evaluate(() => chrome.runtime.sendMessage({
    action: 'add_user_to_history',
    data: { user_id: '1014', user: { name: 'Unavailable fixture', screen_name: 'unavailable_fixture' }, reason: 1, state: 2, time: Date.now() },
  }));
  assert.equal(unavailableHistory.status, 'SUCCESS');
  const actionHistoryPage = await context.newPage();
  await actionHistoryPage.goto(origin + '/src/pages/history/index.html');
  const historyState = (handle, description) => actionHistoryPage.locator('#block-history > div')
    .filter({ hasText: '@' + handle }).getByText('current state: ' + description, { exact: true });
  for (const [handle, description] of [['mute_fixture', 'muted'], ['block_fixture', 'blocked'], ['legacy_fixture', 'handled']]) {
    await historyState(handle, description).waitFor();
  }
  const wrongReversal = await page.evaluate(() => chrome.runtime.sendMessage({
    action: 'remove_user_from_history', data: { user_id: '1011', action: 'block' },
  }));
  assert.equal(wrongReversal.status, 'SUCCESS');
  await actionHistoryPage.reload();
  await historyState('mute_fixture', 'muted').waitFor();
  const reversals = await page.evaluate(async () => {
    const send = (action, data) => chrome.runtime.sendMessage({ action, data });
    return Promise.all([
      send('remove_user_from_history', { user_id: '1011', action: 'mute' }),
      send('remove_user_from_history', { user_id: '1012', action: 'block' }),
      send('remove_user_from_history', { user_id: '1013', action: 'mute' }),
      send('remove_user_from_history', { user_id: '1014', action: 'mute' }),
    ]);
  });
  assert.ok(reversals.every(result => result.status === 'SUCCESS'));
  await actionHistoryPage.reload();
  for (const [handle, description] of [['mute_fixture', 'unmuted'], ['block_fixture', 'unblocked'], ['legacy_fixture', 'action reversed']]) {
    await historyState(handle, description).waitFor();
  }
  await historyState('unavailable_fixture', 'user no longer exists').waitFor();
  await actionHistoryPage.close();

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
