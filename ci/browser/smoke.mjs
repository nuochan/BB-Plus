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
          await route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html><body>
            <script id="injected-blue-block-xhr" data-active="false"></script>
            <script>
              window.legacyCallbackCalls = 0;
              window.legacyEventCalls = 0;
              window.blueBlockerRequest = () => { window.legacyCallbackCalls++; };
              document.addEventListener('blue-blocker-event', () => { window.legacyEventCalls++; });
            </script>Fixture</body></html>` });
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
  const diagnosticsUrl = origin + '/src/pages/diagnostics/index.html';

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  const preConsentPopup = await context.newPage();
  preConsentPopup.on('pageerror', error => errors.push(error.message));
  await preConsentPopup.goto(popupUrl);
  await preConsentPopup.getByRole('heading', { name: 'Consent required' }).waitFor();
  assert.equal(await preConsentPopup.locator('.tabs').isVisible(), false, 'settings must be masked before startup consent');
  assert.equal(await preConsentPopup.locator('.blocked-users-count').isVisible(), false, 'History and Queue pills must be masked before startup consent');
  await preConsentPopup.close();

  const preConsentDiagnostics = await context.newPage();
  preConsentDiagnostics.on('pageerror', error => errors.push(error.message));
  await preConsentDiagnostics.goto(diagnosticsUrl);
  await preConsentDiagnostics.waitForFunction(() => !document.querySelector('#generate')?.disabled);
  await preConsentDiagnostics.locator('#generate').click();
  await preConsentDiagnostics.getByText('Accept the startup disclosure before generating a report.').waitFor();
  assert.equal(await preConsentDiagnostics.locator('#result').isVisible(), false, 'diagnostics require startup consent');
  await preConsentDiagnostics.close();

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
  let migratedStored = -1;
  for (let attempt = 0; attempt < 60; attempt++) {
    migratedStored = await page.evaluate(async () => {
      if ((await chrome.storage.local.get('BlockQueue')).BlockQueue !== null) return -1;
      return await new Promise(resolve => {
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
    });
    if (migratedStored === 1) break;
    await page.waitForTimeout(100);
  }
  assert.equal(migratedStored, 1, 'legacy BlockQueue row must migrate into the queue index');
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
  assert.equal(await initialXPage.locator('script[data-bb-plus-injection]').count(), 0, 'no interception before startup consent');
  assert.equal(await probeInterception(initialXPage), 0, 'no page traffic cloned before startup consent');
  await initialXPage.close();

  const consentPage = await context.newPage();
  await consentPage.goto(consentUrl);
  await consentPage.locator('#accept').click();
  let consentVersion = 0;
  for (let attempt = 0; attempt < 40; attempt++) {
    consentVersion = await page.evaluate(async () => (await chrome.storage.local.get('startupConsentVersion')).startupConsentVersion ?? 0);
    if (consentVersion === 1) break;
    await page.waitForTimeout(100);
  }
  assert.equal(consentVersion, 1, 'accepting startup consent must persist startupConsentVersion');
  await page.goto(popupUrl);
  await page.locator('#button-general').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#consent-required').isVisible(), false, 'consent mask must stay hidden after acceptance');
  const historyPill = page.locator('a.header-pill[href="/src/pages/history/index.html"]');
  const queuePill = page.locator('a.header-pill[href="/src/pages/queue/index.html"]');
  assert.equal(await historyPill.isVisible(), true, 'History pill must be visible after consent');
  assert.equal(await queuePill.isVisible(), true, 'Queue pill must be visible after consent');
  assert.match((await historyPill.innerText()).trim(), /History/);
  assert.equal(await historyPill.locator('#blocked-users-count').count(), 1);
  assert.match((await queuePill.innerText()).trim(), /Queue/);
  assert.equal(await queuePill.locator('#blocked-user-queue-length').count(), 1);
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
  await xPage.locator('script[data-bb-plus-injection][data-active="true"][data-load="loaded"][data-hooks="installed"]').waitFor({ state: 'attached' });
  await xPage.waitForFunction(() => !window.fetch.toString().includes('[native code]'));
  const waitForBridgeReceipt = fixturePage => fixturePage.waitForFunction(() => {
    const script = document.querySelector('script[data-bb-plus-injection]');
    return script?.dataset.forwarded === 'true' && script.dataset.received === 'true';
  });
  const initialBridge = await xPage.evaluate(() => {
    const script = document.querySelector('script[data-bb-plus-injection]');
    window.bridgeAtDispatch = null;
    document.addEventListener(script.dataset.responseEvent, () => {
      window.bridgeAtDispatch = { forwarded: script.dataset.forwarded, received: script.dataset.received };
    }, { once: true });
    return { transport: script.dataset.transport, forwarded: script.dataset.forwarded, received: script.dataset.received,
      legacyActive: document.getElementById('injected-blue-block-xhr')?.dataset.active,
      foreignCallback: typeof window.blueBlockerRequest };
  });
  assert.deepEqual(initialBridge, { transport: 'dom', forwarded: 'false', received: 'false',
    legacyActive: 'false', foreignCallback: 'function' });
  assert.equal(await probeInterception(xPage), 1, 'the enabled hook clones the matched response');
  await waitForBridgeReceipt(xPage);
  const deliveredBridge = await xPage.evaluate(() => ({ atDispatch: window.bridgeAtDispatch,
    legacyCallbackCalls: window.legacyCallbackCalls, legacyEventCalls: window.legacyEventCalls,
    legacyActive: document.getElementById('injected-blue-block-xhr').dataset.active }));
  assert.deepEqual(deliveredBridge, { atDispatch: { forwarded: 'false', received: 'false' },
    legacyCallbackCalls: 0, legacyEventCalls: 0, legacyActive: 'false' },
    'foreign callback/legacy event must not receive traffic; receipt is acknowledged asynchronously by content');

  const nonCallablePage = await context.newPage();
  await nonCallablePage.goto('https://x.com/');
  await nonCallablePage.locator('script[data-bb-plus-injection][data-load="loaded"][data-hooks="installed"]').waitFor({ state: 'attached' });
  await nonCallablePage.evaluate(() => { window.blueBlockerRequest = { foreign: true }; });
  assert.equal(await probeInterception(nonCallablePage), 1, 'a non-callable foreign callback cannot drop DOM traffic');
  await waitForBridgeReceipt(nonCallablePage);
  assert.equal(await nonCallablePage.evaluate(() => window.legacyEventCalls), 0);
  await nonCallablePage.close();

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
  await historyPage.locator('#queue-status[data-state="session"]').waitFor();
  await historyPage.getByRole('link', { name: 'Diagnostic report' }).waitFor({ state: 'visible' });
  await historyPage.getByRole('button', { name: 'Match History count' }).click();
  await page.waitForFunction(async () => (await chrome.storage.local.get('BlockCounter')).BlockCounter === 1);
  const wrongSenderMatch = await page.evaluate(() => chrome.runtime.sendMessage({
    action: 'match_history_count', data: { toolbar: 1, history: 1 },
  }));
  assert.equal(wrongSenderMatch.status, 'ERROR', 'only the History page may match the toolbar count');
  await historyPage.close();
  const lateImport = await context.newPage();
  await lateImport.goto(origin + '/src/pages/queue/index.html#importer');
  await lateImport.getByRole('link', { name: 'Diagnostic report' }).waitFor({ state: 'visible' });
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
  const diagnosticsDecline = await context.newPage();
  diagnosticsDecline.on('pageerror', error => errors.push(error.message));
  await diagnosticsDecline.goto(diagnosticsUrl);
  await diagnosticsDecline.waitForFunction(() => !document.querySelector('#generate')?.disabled);
  await diagnosticsDecline.locator('#decline').click();
  if (!diagnosticsDecline.isClosed()) {
    await diagnosticsDecline.getByText('Report cancelled. You can close this tab.').waitFor();
    await diagnosticsDecline.close();
  }
  const diagnosticsPage = await context.newPage();
  diagnosticsPage.on('pageerror', error => errors.push(error.message));
  await diagnosticsPage.goto(diagnosticsUrl);
  await diagnosticsPage.waitForFunction(() => !document.querySelector('#generate')?.disabled);
  await diagnosticsPage.locator('#generate').click();
  await diagnosticsPage.locator('#result').waitFor({ state: 'visible' });
  const reportText = await diagnosticsPage.locator('textarea').inputValue();
  assert.ok(!reportText.includes('reset_fixture') && !reportText.includes('1008'), 'diagnostics must exclude account details');
  assert.deepEqual(JSON.parse(reportText), {
    schema: 'bb-plus/1',
    version: manifest.version,
    browserFamily: 'chromium',
    processor: 'session',
    queueSize: '1-10',
    action: 'mute',
    collection: 'paused',
    pacing: 'randomized',
  });
  await page.evaluate(() => chrome.storage.sync.set({ language: 'zh-Hans' }));
  await diagnosticsPage.getByRole('heading', { name: '诊断报告' }).waitFor();
  assert.equal(await diagnosticsPage.locator('#result').isVisible(), true, 'live locale switch keeps the preview open');
  await page.evaluate(() => chrome.storage.sync.set({ language: 'auto' }));
  await diagnosticsPage.getByRole('heading', { name: 'Diagnostic report' }).waitFor();
  await diagnosticsPage.locator('#discard').click();
  await diagnosticsPage.locator('#result').waitFor({ state: 'hidden' });
  assert.equal(await diagnosticsPage.locator('textarea').inputValue(), '', 'discard must clear the preview');
  await diagnosticsPage.locator('#generate').click();
  await diagnosticsPage.locator('#result').waitFor({ state: 'visible' });
  privacyPage.once('dialog', dialog => dialog.accept());
  await privacyPage.locator('#withdraw').click();
  await privacyPage.getByText('Consent withdrawn. Local BB-Plus data cleared.').waitFor();
  await diagnosticsPage.locator('#result').waitFor({ state: 'hidden' });
  assert.equal(await diagnosticsPage.locator('textarea').inputValue(), '', 'withdrawal must clear an open diagnostics preview');
  await diagnosticsPage.close();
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
  await xPage.locator('script[data-bb-plus-injection][data-active="false"]').waitFor({ state: 'attached' });
  assert.equal(await probeInterception(xPage), 0, 'the hook stops cloning traffic after withdrawal');
  assert.deepEqual(await xPage.evaluate(() => {
    const { forwarded, received } = document.querySelector('script[data-bb-plus-injection]').dataset;
    return { forwarded, received };
  }), { forwarded: 'false', received: 'false' }, 'withdrawal resets both bridge stages');
  const withdrawn = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'claim_user_from_queue' }));
  assert.equal(withdrawn.status, 'ERROR', 'withdrawal pauses the queue');
  await privacyPage.close();
  const reopenedPopup = await context.newPage();
  reopenedPopup.on('pageerror', error => errors.push(error.message));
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
  // Verify the masked popup follows a saved Simplified Chinese preference, then restore auto.
  await reopenedPopup.evaluate(() => chrome.storage.sync.set({ language: 'zh-Hans' }));
  await reopenedPopup.getByRole('heading', { name: '需要隐私同意' }).waitFor();
  await reopenedPopup.getByRole('link', { name: '查看披露说明' }).waitFor();
  await reopenedPopup.evaluate(() => chrome.storage.sync.set({ language: 'auto' }));
  await reopenedPopup.getByRole('heading', { name: 'Consent required' }).waitFor();
  const reopenedConsent = await reviewDisclosure();
  await reopenedConsent.locator('#accept').click();
  await reopenedPopup.close();
  await xPage.locator('script[data-bb-plus-injection][data-active="true"][data-load="loaded"][data-hooks="installed"]').waitFor({ state: 'attached' });
  assert.equal(await probeInterception(xPage), 1, 'the existing hook resumes after renewed acceptance');
  await waitForBridgeReceipt(xPage);
  assert.equal(await xPage.evaluate(() => window.legacyCallbackCalls + window.legacyEventCalls), 0);
  await page.locator('#button-general').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#consent-required').isVisible(), false, 'acceptance restores settings');
  await page.bringToFront();
  await page.locator('#queue-status[data-state="empty"]').waitFor();
  const leaseKey = 'QueueConsumerCriticalPoint';
  assert.equal(await page.evaluate(async key => (await chrome.storage.local.get(key))[key] ?? null, leaseKey), null,
    'an accepted X tab without headers does not take the consumer lease');
  // An empty queue releases its lease immediately. Keep an actual mock
  // delivery pending while checking contention, then simulate a logout.
  await page.evaluate(async () => {
    await chrome.storage.sync.set({ actionPacing: { mode: 'fixed', intervalSeconds: 45 } });
    await chrome.runtime.sendMessage({ action: 'add_user_to_queue', data: {
      user_id: '1098', user: { name: 'Lease fixture', screen_name: 'lease_fixture' }, reason: 1,
    } });
  });
  const readyTab = await context.newPage();
  const actionUrl = /\/i\/api\/1\.1\/(?:blocks|mutes\/users)\/create\.json/;
  let releaseResponse;
  const pendingResponse = new Promise(resolve => { releaseResponse = resolve; });
  await readyTab.route(actionUrl, async route => {
    await pendingResponse;
    await route.fulfill({ status: 401, body: '{}' });
  });
  await readyTab.goto('https://x.com/');
  await readyTab.waitForFunction(() => !window.fetch.toString().includes('[native code]'));
  const dispatched = readyTab.waitForRequest(actionUrl, { timeout: 8000 });
  await readyTab.evaluate(() => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/i/api/graphql/fixture/HomeTimeline');
    xhr.setRequestHeader('authorization', 'Bearer fixture');
    xhr.setRequestHeader('x-csrf-token', 'fixture_csrf');
    // Simulate another page script using these common property names.
    xhr._url = '/other';
    xhr._requestHeaders = {};
    xhr.onload = () => resolve();
    xhr.onerror = () => reject(new Error('XHR fixture failed'));
    xhr.send();
  }));
  assert.equal((await dispatched).postData(), 'user_id=1098', 'first eligible action starts immediately');
  await page.bringToFront();
  await page.locator('#queue-status:is([data-state="mute"], [data-state="block"])').waitFor();
  let firstLease = null;
  for (let attempt = 0; attempt < 40; attempt++) {
    firstLease = await page.evaluate(async key => (await chrome.storage.local.get(key))[key] ?? null, leaseKey);
    if (firstLease?.refId) break;
    await page.waitForTimeout(100);
  }
  assert.ok(firstLease?.refId, 'an authenticated X tab must acquire the consumer lease');
  // A second authenticated X tab must respect the existing consumer lease.
  const secondTab = await context.newPage();
  await secondTab.goto('https://x.com/');
  await secondTab.waitForFunction(() => !window.fetch.toString().includes('[native code]'));
  await secondTab.evaluate(() => fetch('/i/api/graphql/fixture/HomeTimeline', {
    headers: { authorization: 'Bearer fixture', 'x-csrf-token': 'fixture_csrf' },
  }));
  await secondTab.waitForTimeout(250);
  const contestedLease = await page.evaluate(async key => (await chrome.storage.local.get(key))[key], leaseKey);
  assert.equal(contestedLease?.refId, firstLease.refId, 'a second X tab must not steal an active consumer lease');
  // A 401/403 logout broadcast must clear tab credentials and release the lease.
  releaseResponse();
  let leaseAfterLogout = firstLease;
  for (let attempt = 0; attempt < 40; attempt++) {
    leaseAfterLogout = await page.evaluate(async key => (await chrome.storage.local.get(key))[key] ?? null, leaseKey);
    if (leaseAfterLogout === null) break;
    await page.waitForTimeout(100);
  }
  assert.equal(leaseAfterLogout, null, 'UserLogoutEvent must release the active consumer lease');
  await secondTab.close();
  // Wait for the failed request to return its row before advancing time.
  await page.waitForFunction(async () => {
    const db = await new Promise(resolve => {
      const open = indexedDB.open('blue-blocker-db');
      open.onsuccess = () => resolve(open.result);
    });
    const req = db.transaction('block_queue').objectStore('block_queue').get(['bb-plus', 'delivery']);
    db.close();
    return new Promise(resolve => { req.onsuccess = () => resolve(!req.result?.active); });
  });
  await worker.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 60_000;
  });
  await page.evaluate(async () => {
    const claim = await chrome.runtime.sendMessage({ action: 'claim_user_from_queue' });
    if (claim.result?.user?.user_id !== '1098') throw new Error('401 must return the pending row');
    await chrome.runtime.sendMessage({
      action: 'finish_queued_action', data: { token: claim.result.token, outcome: { kind: 'discard' } },
    });
  });
  await readyTab.close();
  await xPage.close();

  // Protection check: manual and MXGA safelists persist, MXGA removes queued rows,
  // and queue import skips both safelists.
  const protectedManual = { user_id: '1015', user: { name: 'Protected manual', screen_name: 'protected_manual' }, reason: 1 };
  const protectedMxga = { user_id: '1016', user: { name: 'Protected mxga', screen_name: 'protected_mxga' }, reason: 1 };
  const safelistResult = await page.evaluate(async mxgaUser => {
    const added = await chrome.runtime.sendMessage({ action: 'add_user_to_queue', data: mxgaUser });
    if (added.status !== 'SUCCESS') throw new Error('Could not enqueue safelist fixture');
    const manual = await chrome.runtime.sendMessage({
      action: 'change_safelist',
      data: { kind: 'manual-add', entries: [['1015', 'protected_manual']] },
    });
    const mxga = await chrome.runtime.sendMessage({
      action: 'change_safelist',
      data: { kind: 'mxga-add', ids: ['1016'] },
    });
    const unblocked = (await chrome.storage.sync.get('unblocked')).unblocked;
    return { manual, mxga, unblocked };
  }, protectedMxga);
  assert.equal(safelistResult.manual.status, 'SUCCESS');
  assert.equal(safelistResult.unblocked?.['1015'], 'protected_manual');
  assert.equal(safelistResult.mxga.status, 'SUCCESS');
  assert.equal(safelistResult.mxga.result.queueUpdate, 'complete');
  const afterSafelist = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'claim_user_from_queue' }));
  assert.deepEqual(afterSafelist, { status: 'SUCCESS', result: { status: 'empty' } },
    'MXGA safelisted account must be removed from the queue');
  const safelistImportPage = await context.newPage();
  await safelistImportPage.goto(origin + '/src/pages/queue/index.html');
  const safelistImport = await safelistImportPage.evaluate(users => chrome.runtime.sendMessage({
    action: 'import_queue',
    data: { users },
  }), [protectedManual, protectedMxga]);
  assert.equal(safelistImport.status, 'SUCCESS');
  assert.equal(safelistImport.result.added, 0, 'safelisted accounts must not be imported');
  assert.equal(safelistImport.result.safelisted, 2, 'both manual and MXGA safelists must exclude imports');
  await safelistImportPage.close();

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
  await reviewPage.locator('#queue-status[data-state="review"]').waitFor();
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
  await historyState('unavailable_fixture', 'request failed (HTTP 404)').waitFor();
  const duplicate = await page.evaluate(() => chrome.runtime.sendMessage({
    action: 'add_user_to_history',
    data: { user_id: '1018', user: { name: 'Reused handle', screen_name: 'UNAVAILABLE_FIXTURE' }, reason: 1, state: 2, time: Date.now() },
  }));
  assert.equal(duplicate.status, 'SUCCESS');
  await actionHistoryPage.reload();
  for (const userId of ['1014', '1018']) {
    await actionHistoryPage.getByText('Same handle in multiple records · X user ID ' + userId).waitFor();
  }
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

  // Seed state before a full browser + MV3 service worker restart on the same profile:
  // one held action, one pending action under a shared 429 cooldown, History, and synced safelist.
  const cooldownDeadline = Date.now() + 120_000;
  await worker.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 120_000;
  });
  await page.evaluate(async ({ retryAt }) => {
    const send = (action, data) => chrome.runtime.sendMessage({ action, data });
    const heldUser = { user_id: '2001', user: { name: 'Restart held', screen_name: 'restart_held' }, reason: 1 };
    const queuedUser = { user_id: '2002', user: { name: 'Restart queued', screen_name: 'restart_queued' }, reason: 1 };
    await send('add_user_to_queue', heldUser);
    const heldClaim = await send('claim_user_from_queue');
    if (heldClaim.result?.user?.user_id !== '2001') throw new Error('Restart held fixture could not claim');
    const heldBegin = await send('begin_queued_action', { token: heldClaim.result.token });
    if (!Number.isFinite(heldBegin.result)) throw new Error('Restart held fixture could not begin');
    const heldDone = await send('finish_queued_action', { token: heldClaim.result.token, outcome: { kind: 'hold' } });
    if (!heldDone.result) throw new Error('Restart held fixture could not hold');
    // Advance past the per-block gap in IndexedDB control only by adding the queued user and
    // writing a shared 429 cooldown via a second reservation.
    await send('add_user_to_queue', queuedUser);
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('blue-blocker-db');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('block_queue', 'readwrite');
        const store = tx.objectStore('block_queue');
        const req = store.get(['bb-plus', 'delivery']);
        req.onsuccess = () => {
          const control = req.result ?? { user_id: ['bb-plus', 'delivery'] };
          control.notBefore = 0;
          store.put(control);
        };
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    const limitedClaim = await send('claim_user_from_queue');
    if (limitedClaim.result?.user?.user_id !== '2002') throw new Error('Restart cooldown fixture could not claim');
    const limitedBegin = await send('begin_queued_action', { token: limitedClaim.result.token });
    if (!Number.isFinite(limitedBegin.result)) throw new Error('Restart cooldown fixture could not begin');
    const limitedDone = await send('finish_queued_action', {
      token: limitedClaim.result.token,
      userId: '2002',
      outcome: { kind: 'release', retryAt },
    });
    if (!limitedDone.result) throw new Error('Restart cooldown fixture could not persist 429 cooldown');
  }, { retryAt: cooldownDeadline });

  await checkQueueDatabase(context);
  await context.close();
  context = null;

  // Relaunch Chromium on the same persistent profile to verify real browser + MV3 service
  // worker restart recovery of IndexedDB (held row, pending row, shared 429 cooldown) and
  // synced safelist. Note: --load-extension fires onInstalled(reason='install') on launch,
  // so re-accept startup consent before querying the restarted worker.
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
    ],
  });
  context.setDefaultTimeout(15000);
  const restartedWorker = context.serviceWorkers().find(isExtensionWorker)
    ?? await context.waitForEvent('serviceworker', {
      predicate: isExtensionWorker,
      timeout: 30000,
    });
  const restartedId = new URL(restartedWorker.url()).host;
  assert.equal(restartedId, id, 'restarted profile must preserve extension identity');
  const restartedPage = await context.newPage();
  const restartedErrors = [];
  restartedPage.on('pageerror', error => restartedErrors.push(error.message));
  await restartedPage.goto('chrome-extension://' + restartedId + '/' + manifest.action.default_popup);
  await restartedPage.getByRole('heading', { name: 'Consent required' }).waitFor();
  const restartedConsent = await context.newPage();
  await restartedConsent.goto('chrome-extension://' + restartedId + '/src/pages/consent/index.html');
  await restartedConsent.locator('#accept').click();
  await restartedPage.locator('#button-general').waitFor({ state: 'visible' });
  const restartedState = await restartedPage.evaluate(async () => {
    const unblocked = (await chrome.storage.sync.get('unblocked')).unblocked;
    const waiting = await chrome.runtime.sendMessage({ action: 'claim_user_from_queue' });
    return { unblocked, waiting };
  });
  assert.equal(restartedState.unblocked?.['1015'], 'protected_manual', 'synced safelist must survive browser restart');
  assert.equal(restartedState.waiting.status, 'SUCCESS');
  assert.equal(restartedState.waiting.result.status, 'waiting', 'shared 429 cooldown must survive browser restart');
  assert.ok(restartedState.waiting.result.retryAt >= cooldownDeadline, 'persisted cooldown deadline must survive restart');
  const restartedQueue = await context.newPage();
  await restartedQueue.goto('chrome-extension://' + restartedId + '/src/pages/queue/index.html');
  await restartedQueue.getByText('Outcome unknown.', { exact: false }).waitFor();
  await restartedQueue.getByText('@restart_queued', { exact: false }).waitFor();
  await restartedQueue.close();
  await restartedPage.close();
  assert.deepEqual(restartedErrors, [], 'restarted extension pages must not throw uncaught errors');
  console.log('Chromium smoke passed: service worker, popup, consent page, integration warning/accept/revoke, cross-tab lease/logout, safelist, and restart recovery');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
