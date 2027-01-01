import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { build } from 'vite';

export async function checkQueueDatabase(context, entry = 'src/background/db.ts') {
  const entryPath = resolve(entry);
  const bundle = await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    plugins: [{
      name: 'queue-test-extension-api',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === './api' && importer?.endsWith('/constants.ts')) {
          return '\0queue-test-extension-api';
        }
      },
      load(id) {
        if (id === '\0queue-test-extension-api') {
          return 'export const resolveExtensionApi = () => globalThis.queueTestExtensionApi;';
        }
      },
      transform(source, id) {
        if (resolve(id) === entryPath) {
          const count = /const expectedVerifiedUsersCount = \d+;/;
          assert.match(source, count, 'the smoke fixture needs its own snapshot row count');
          return source.replace(count, 'const expectedVerifiedUsersCount = 2;');
        }
      },
    }],
    build: { write: false, lib: { entry: entryPath, formats: ['es'] } },
  });
  const code = bundle[0].output.find(part => part.type === 'chunk').code;
  const page = await context.newPage();
  try {
    await page.route('http://localhost:4280/**', route =>
      route.fulfill({
        contentType: route.request().url().endsWith('.js') ? 'text/javascript' : 'text/html',
        body: route.request().url().endsWith('.js') ? code : '<!doctype html><title>Queue database test</title>',
      }),
    );
    await page.goto('http://localhost:4280/');

    const result = await page.evaluate(async () => {
      let legacyQueue = [
        {
          user_id: '1001',
          user: { legacy: { name: 'First account', screen_name: 'first' } },
          reason: 1,
          external_reason: 'Imported reason',
        },
        { user_id: '1002', user: { name: 'Second account', screen_name: 'second' }, reason: 2 },
      ];
      let failCleanup = false;
      let failUnsafeWrite = false;
      let cleanupAttempts = 0;
      let startupConsentVersion = 0;
      let legacyHistoryEvent = null;
      let activeAccount = null;
      let accountStores = {};
      let unsafePacing = null;
      let localResetPending = false;
      globalThis.queueTestExtensionApi = {
        runtime: {},
        storage: {
          sync: { get: async options => ({ ...options, actionPacing: { mode: 'fixed', intervalSeconds: 45 } }) },
          local: {
            get: async defaults => ({
              ...defaults,
              BlockQueue: legacyQueue,
              startupConsentVersion,
              MultiTabEvent: legacyHistoryEvent,
              activeAccount,
              accountStores,
              unsafePacing,
              bbPlusLocalResetPending: localResetPending,
            }),
            remove: async key => {
              if (key === 'MultiTabEvent') legacyHistoryEvent = null;
            },
            set: async items => {
              if (Object.hasOwn(items, 'unsafePacing')) {
                if (failUnsafeWrite) throw new Error('fixture unsafePacing write failed');
                unsafePacing = items.unsafePacing;
              }
              if (Object.hasOwn(items, 'activeAccount')) activeAccount = items.activeAccount;
              if (Object.hasOwn(items, 'accountStores')) accountStores = items.accountStores;
              if (Object.hasOwn(items, 'bbPlusLocalResetPending')) localResetPending = items.bbPlusLocalResetPending;
              if (!Object.hasOwn(items, 'BlockQueue')) return;
              cleanupAttempts++;
              if (failCleanup) throw new Error('fixture storage write failed');
              legacyQueue = items.BlockQueue;
            },
          },
        },
      };
      let instance = 0;
      const importDb = () => import('/queue-' + ++instance + '.js');
      const openDb = version => new Promise((resolve, reject) => {
        const request = indexedDB.open('blue-blocker-db', version);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('Fixture database upgrade was blocked'));
      });
      const countPersistedRows = async () => {
        const database = await openDb(2);
        try {
          return await new Promise((resolve, reject) => {
            const request = database.transaction('block_queue').objectStore('block_queue').count();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
        } finally {
          database.close();
        }
      };
      const settle = async action => {
        let timeout;
        try {
          return await Promise.race([
            action.then(value => ({ value }), error => ({ error: error?.name, message: error?.message })),
            new Promise(resolve => { timeout = setTimeout(() => resolve({ timeout: true }), 3000); }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      };

      const db = await importDb();
      const originalFetch = globalThis.fetch;
      let downloads = 0;
      let signalDownload;
      let releaseDownload;
      const downloadStarted = new Promise(resolve => { signalDownload = resolve; });
      const allowResponse = new Promise(resolve => { releaseDownload = resolve; });
      globalThis.fetch = async url => {
        if (!String(url).endsWith('/legacy-verified.csv')) return originalFetch(url);
        downloads++;
        signalDownload();
        await allowResponse;
        return new Response('Twitter ID, Screen name, Followers\n1001,legacy_one,500\n1002,legacy_two,700');
      };
      let legacyVerification;
      try {
        const beforeConsent = await Promise.all([
          settle(db.PopulateVerifiedDb()),
          settle(db.CheckDbIsUserLegacyVerified('1001', 'legacy_one')),
        ]);
        const downloadsBeforeConsent = downloads;
        startupConsentVersion = 1;
        const results = Promise.allSettled([
          db.PopulateVerifiedDb(),
          db.CheckDbIsUserLegacyVerified('1001', 'legacy_one'),
          db.CheckDbIsUserLegacyVerified('1001', 'another_handle'),
          db.CheckDbIsUserLegacyVerified('1003', 'absent_account'),
        ]);
        if ((await settle(downloadStarted)).timeout) {
          throw new Error('The legacy snapshot download did not begin');
        }
        releaseDownload();
        const resolved = (await results).map(result =>
          result.status === 'fulfilled' ? result.value : String(result.reason),
        );
        const reopened = await importDb();
        const fromCache = await settle(reopened.CheckDbIsUserLegacyVerified('1002', 'legacy_two'));
        legacyVerification = { beforeConsent, downloadsBeforeConsent, resolved, fromCache, downloads };
      } finally {
        globalThis.fetch = originalFetch;
      }
      const originalAdd = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (...args) {
        const request = originalAdd.apply(this, args);
        request.addEventListener('success', () => this.transaction.abort(), { once: true });
        return request;
      };
      let abort;
      try {
        abort = await settle(db.ConnectDb());
      } finally {
        IDBObjectStore.prototype.add = originalAdd;
      }
      const afterAbort = [legacyQueue?.length ?? 0, await countPersistedRows(), cleanupAttempts];

      failCleanup = true;
      const cleanupFailure = await settle(db.ConnectDb());
      const afterCleanupFailure = [legacyQueue?.length ?? 0, await countPersistedRows(), cleanupAttempts];

      failCleanup = false;
      const second = await importDb();
      const retry = await settle(Promise.all([db.ConnectDb(), second.ConnectDb()]));
      if (!('value' in retry)) {
        throw new Error('Concurrent migration retry failed: ' + JSON.stringify(retry));
      }
      const rows = await db.WholeQueue();
      const afterRetry = [legacyQueue, rows.map(row => row.user_id).sort(), cleanupAttempts];
      const first = rows.find(row => row.user_id === '1001');

      const restarted = await importDb();
      const coldClaim = await settle(restarted.ClaimUserFromQueue());
      const reservedCount = await restarted.QueueLength();
      await restarted.FinishQueuedAction(coldClaim.value.token, { kind: 'discard' });
      const remaining = await restarted.QueueLength();


      const malformed = {
        user_id: null,
        user: { name: 'Malformed account', screen_name: 'malformed' },
        reason: 1,
      };
      const existing = { user_id: 1004, user: { name: 'Older database row', screen_name: 'older' }, reason: 1 };
      const priorDatabase = await openDb(2);
      try {
        await new Promise((resolve, reject) => {
          const transaction = priorDatabase.transaction('block_queue', 'readwrite');
          transaction.oncomplete = resolve;
          transaction.onabort = () => reject(transaction.error);
          transaction.objectStore('block_queue').add({ ...existing, queue: 1 });
        });
      } finally {
        priorDatabase.close();
      }
      legacyQueue = [
        malformed,
        existing,
        { user_id: 1006, user: { name: 'New numeric legacy ID', screen_name: 'numeric' }, reason: 1 },
      ];
      const olderProfile = await importDb();
      await olderProfile.AddUserToQueue({
        user_id: '1005',
        user: { name: 'New account', screen_name: 'new' },
        reason: 1,
      });
      const afterMalformed = [
        legacyQueue,
        (await olderProfile.WholeQueue()).map(row => String(row.user_id)).sort(),
        await olderProfile.WholeHistory(),
      ];

      const originalNow = Date.now;
      let now = originalNow();
      Date.now = () => now;
      let delivery;
      try {
        const competing = await Promise.all([olderProfile.ClaimUserFromQueue(), second.ClaimUserFromQueue()]);
        const reservation = competing.find(claim => claim.status === 'claimed');
        if (!reservation) throw new Error('No queue reservation acquired');
        now += 30_001;
        const recovered = await second.ClaimUserFromQueue();
        if (recovered.status !== 'claimed') throw new Error('Unused reservation was not recovered');
        const expiredBegin = await olderProfile.BeginQueuedAction(reservation.token);
        const started = await second.BeginQueuedAction(recovered.token);
        const activeRemoval = await restarted.RemoveUsersFromQueue(['1004']);
        await restarted.AddUserToQueue({ ...existing, user_id: '1004' });
        await restarted.AddUserToQueue(existing);
        const activeAccount = (await restarted.WholeQueue()).find(row => row.user_id === '1004');
        const activeCount = await restarted.QueueLength();

        const originalPut = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          const request = originalPut.apply(this, args);
          if (this.name === 'blocked_users') {
            request.addEventListener('success', () => this.transaction.abort(), { once: true });
          }
          return request;
        };
        let historyAbort;
        try {
          historyAbort = await settle(second.FinishQueuedAction(recovered.token, { kind: 'record', state: 0 }));
        } finally {
          IDBObjectStore.prototype.put = originalPut;
        }
        const afterFailedCommit = [await restarted.QueueLength(), await restarted.WholeHistory()];

        // Simulate an older profile containing the other IndexedDB key type.
        const olderKeys = await openDb(2);
        try {
          await new Promise((resolve, reject) => {
            const transaction = olderKeys.transaction('block_queue', 'readwrite');
            transaction.oncomplete = resolve;
            transaction.onabort = reject;
            transaction.objectStore('block_queue').add({ ...existing, user_id: '1004', queue: 2 });
          });
        } finally {
          olderKeys.close();
        }
        const legacyDuplicateCount = await second.QueueLength();
        now += 60_001;
        const next = await restarted.ClaimUserFromQueue();
        const held = (await second.WholeQueue()).find(row => row.user_id === '1004');
        const deduplicatedCount = await second.QueueLength();
        if (next.status !== 'claimed') throw new Error('Queue did not proceed past a held action');
        await restarted.FinishQueuedAction(next.token, { kind: 'release' });
        const restored = await olderProfile.RetryHeldQueueUser('1004');
        const replay = await restarted.ClaimUserFromQueue();
        if (replay.status !== 'claimed') throw new Error('Explicit retry did not restore the queue row');
        await restarted.BeginQueuedAction(replay.token);
        const recorded = await restarted.FinishQueuedAction(replay.token, { kind: 'record', state: 0 });
        const afterRecording = [await olderProfile.QueueLength(), (await olderProfile.WholeHistory()).map(row => [row.user_id, row.state])];
        const minimumWait = await second.ClaimUserFromQueue();
        const minimumDelay = minimumWait.retryAt - now;
        now += 50_001;
        const rateLimited = await olderProfile.ClaimUserFromQueue();
        if (rateLimited.status !== 'claimed') throw new Error('Queue did not resume after the dispatch interval');
        await olderProfile.BeginQueuedAction(rateLimited.token);
        const retryAt = now + 120_000;
        await olderProfile.FinishQueuedAction(rateLimited.token, { kind: 'release', retryAt });
        const latest = await importDb();
        const sharedWait = await latest.ClaimUserFromQueue();
        now = retryAt;
        const afterCooldown = await latest.ClaimUserFromQueue();
        const late = await (async () => {
          if (afterCooldown.status !== 'claimed') throw new Error('Missing row after cooldown');
          const sent = await latest.BeginQueuedAction(afterCooldown.token);
          if (!sent) throw new Error('Could not start the fixture action');
          now += 60_001;
          const successor = await second.ClaimUserFromQueue();
          if (successor.status !== 'claimed') throw new Error('Missing successor claim');
          const lateRetryAt = now + 120_000;
          const acceptedRateLimit = await latest.FinishQueuedAction(
            afterCooldown.token, { kind: 'release', retryAt: lateRetryAt }, afterCooldown.user.user_id,
          );
          const duringRateLimit = await second.BeginQueuedAction(successor.token);
          await second.FinishQueuedAction(successor.token, { kind: 'release' });
          const lateWait = await olderProfile.ClaimUserFromQueue();
          now = lateRetryAt;
          const claimed = await olderProfile.ClaimUserFromQueue();
          if (claimed.status !== 'claimed') throw new Error('Missing row after late cooldown');
          await olderProfile.BeginQueuedAction(claimed.token);
          now += 60_001;
          const later = await second.ClaimUserFromQueue();
          if (later.status !== 'claimed') throw new Error('Missing claim after interrupted action');
          const acceptedResult = await olderProfile.FinishQueuedAction(
            claimed.token, { kind: 'record', state: 0, action: 'mute' }, claimed.user.user_id,
          );
          const historyAction = (await restarted.WholeHistory()).find(row => row.user_id === claimed.user.user_id)?.action;
          const delayed = await second.BeginQueuedAction(later.token);
          const owning = await second.FinishQueuedAction(later.token, { kind: 'release' });
          return {
            acceptedRateLimit, duringRateLimit, lateWait, lateRetryAt, acceptedResult, historyAction, delayed, owning,
          };
        })();
        delivery = {
          statuses: competing.map(claim => claim.status).sort(),
          recoveredId: recovered.user.user_id, expiredBegin, started, activeRemoval, activeAccount, activeCount,
          historyAbort, afterFailedCommit, nextId: next.user.user_id, held, restored, replayId: replay.user.user_id,
          recorded, afterRecording, minimumWait, minimumDelay, sharedWait, retryAt, afterCooldown,
          deferredAccount: rateLimited.user.user_id, legacyDuplicateCount, deduplicatedCount, late,
        };
      } finally {
        Date.now = originalNow;
      }
      // Date, numeric, and older ISO keys sort separately in IndexedDB.
      const historyFixtureTime = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;
      for (const [id, age, format] of [
        ['5001', 31, 'date'], ['5002', 29, 'date'],
        ['5003', 31, 'number'], ['5004', 29, 'number'],
        ['5005', 31, 'iso'], ['5006', 29, 'iso'],
      ]) {
        const time = historyFixtureTime - age * dayMs;
        await db.AddUserToHistory({
          user_id: id, user: { name: 'Retention fixture', screen_name: 'retention_fixture' },
          reason: 1, state: 0, time: format === 'number' ? time : format === 'iso' ? new Date(time).toISOString() : new Date(time),
        });
      }
      legacyHistoryEvent = { type: 'UserBlockedEvent', user_id: '5001' };
      await db.PruneHistory(historyFixtureTime);
      const removedLegacyEvent = legacyHistoryEvent === null;
      const retainedHistoryIds = (await db.WholeHistory()).map(row => row.user_id).filter(id => id.startsWith('500'));
      const undoBegan = Date.now();
      await db.RemoveUserFromHistory('5002');
      const undone = (await db.WholeHistory()).find(row => row.user_id === '5002');
      const undoneState = undone?.state;
      const undoRefreshedTime = undone?.time instanceof Date && undone.time.valueOf() >= undoBegan;
      await db.AddUserToQueue({
        user_id: '5100', user: { name: 'Queue fixture', screen_name: 'queue_fixture' }, reason: 1,
      });
      const queueBeforeClear = await db.WholeQueue();
      await db.ClearHistory();
      await db.RemoveUserFromHistory('5002');
      const cleared = (await db.WholeHistory()).length === 0;
      const queueAfterClear = await db.WholeQueue();

      let bulkClear;
      try {
        now = originalNow() + 600_000;
        Date.now = () => now;
        const account = id => ({ user_id: id, user: { name: 'Clear fixture', screen_name: 'clear_' + id }, reason: 1 });
        const dispatchNext = async () => {
          const action = await second.ClaimUserFromQueue();
          if (action.status !== 'claimed' || !await second.BeginQueuedAction(action.token)) {
            throw new Error('Clear fixture needs a started action');
          }
          return action;
        };
        await db.AddUserToHistory({ ...account('6000'), state: 0, time: new Date(now) });
        const reserved = await second.ClaimUserFromQueue();
        if (reserved.status !== 'claimed') throw new Error('Clear fixture needs a pending reservation');
        const withoutSend = await db.ClearQueue();
        const cancelledBegin = await second.BeginQueuedAction(reserved.token);
        const remainingAfterClear = await db.QueueLength();

        await db.AddUserToQueue(account('6001'));
        const started = await dispatchNext();
        await db.AddUserToQueue(account('6002'));
        const withSend = await db.ClearQueue();
        const sendingRows = (await second.WholeQueue()).map(row => [row.user_id, row.delivery]);
        const recorded = await second.FinishQueuedAction(started.token, { kind: 'record', state: 0 });
        const clearHistoryIds = (await db.WholeHistory()).map(row => row.user_id);

        now += 50_001;
        await db.AddUserToQueue(account('6003'));
        const limited = await dispatchNext();
        await db.ClearQueue();
        now += 60_001;
        await db.ClaimUserFromQueue();
        const retryAt = now + 120_000;
        const acceptedRelease = await second.FinishQueuedAction(limited.token, { kind: 'release', retryAt }, '6003');
        const remainingAfterRelease = await db.QueueLength();
        await db.AddUserToQueue(account('6004'));
        await db.ClearQueue();
        await db.AddUserToQueue(account('6005'));
        const cooldownAfterClear = await second.ClaimUserFromQueue();

        now = retryAt;
        const unknown = await dispatchNext();
        await db.ClearQueue();
        await second.FinishQueuedAction(unknown.token, { kind: 'hold' });
        const rowsForReview = (await db.WholeQueue()).map(row => [row.user_id, row.delivery]);
        await db.ClearQueue();
        const remainingAfterReview = await db.QueueLength();

        now += 50_001;
        await db.AddUserToQueue(account('6006'));
        const released = await dispatchNext();
        await db.ClearQueue();
        await second.FinishQueuedAction(released.token, { kind: 'release' });
        const remainingAfterImmediateRelease = await db.QueueLength();

        now += 50_001;
        await db.AddUserToQueue(account('6007'));
        const interrupted = await dispatchNext();
        await db.AddUserToQueue(account('6008'));
        // Simulate a tab resuming after its dispatch lease expired.
        now += 60_001;
        const nextReservation = await db.ClaimUserFromQueue();
        if (nextReservation.status !== 'claimed') throw new Error('Cooldown fixture needs a second reservation');
        const resumeAt = now + 240_000;
        const wrongTokenAccepted = await second.FinishQueuedAction('wrong-token', { kind: 'hold', retryAt: resumeAt }, '6007');
        const interruptedHeld = await second.FinishQueuedAction(interrupted.token, { kind: 'hold', retryAt: resumeAt }, '6007');
        const beganDuringCooldown = await db.BeginQueuedAction(nextReservation.token);
        const releasedAfterInterruption = await db.FinishQueuedAction(nextReservation.token, { kind: 'release' });
        const interruptionCooldown = await db.ClaimUserFromQueue();
        now = resumeAt;
        const resumed = await second.ClaimUserFromQueue();
        const interruptedDelivery = (await db.WholeQueue()).find(row => row.user_id === '6007')?.delivery;
        await db.ClearQueue();
        await db.AddUserToQueue(account('6009'));
        const liveInterruption = await dispatchNext();
        const liveResumeAt = now + 240_000;
        const liveHeld = await second.FinishQueuedAction(liveInterruption.token, { kind: 'hold', retryAt: liveResumeAt }, '6009');
        const liveCooldown = await db.ClaimUserFromQueue();
        bulkClear = {
          withoutSend, cancelledBegin, remainingAfterClear, withSend, sendingRows, recorded, clearHistoryIds,
          acceptedRelease, remainingAfterRelease, retryAt, cooldownAfterClear, rowsForReview, remainingAfterReview,
          remainingAfterImmediateRelease, resumeAt, interruptedHeld, beganDuringCooldown, interruptionCooldown,
          resumed, interruptedDelivery, wrongTokenAccepted, releasedAfterInterruption, liveHeld, liveCooldown, liveResumeAt,
        };
      } finally {
        Date.now = originalNow;
      }
      await db.ClearQueue();
      const RealDate = Date;
      const originalRandom = Math.random;
      let importTime = originalNow() + 3_600_000;
      let rankedImport;
      try {
        globalThis.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : [importTime])); }
          static now() { return importTime; }
        };
        Math.random = () => 0.5;
        const existing = { user_id: '7100', user: { name: 'Live fixture', screen_name: 'live_fixture_7100' }, reason: 1 };
        await db.AddUserToQueue(existing);
        importTime += 2;
        await db.AddUserToQueue({ ...existing, user_id: '7099', user: { name: 'Live fixture', screen_name: 'live_fixture_7099' } });
        importTime += 2;
        // Each batch starts with an ID that would sort before the preceding tail if keys tied.
        const ranked = ['7097', '7103', '7101'].map(user_id => ({
          user_id, user: { name: 'Ranked fixture', screen_name: 'ranked_' + user_id }, reason: 1,
        }));
        const inserted = await db.AddImportedUsersToQueue([...ranked, ranked[1]], new Set(), true);
        const repeated = await second.AddImportedUsersToQueue(ranked, new Set(), true);
        importTime += 2;
        const laterBatch = ['7098', '7096'].map(user_id => ({
          ...ranked[0],
          user_id,
          user: { name: 'Ranked fixture', screen_name: 'ranked_' + user_id },
        }));
        await second.AddImportedUsersToQueue(laterBatch, new Set(), true);
        const displayed = (await db.WholeQueue()).map(row => row.user_id);
        const claimed = [];
        for (let index = 0; index < ranked.length + laterBatch.length + 2; index++) {
          const claim = await second.ClaimUserFromQueue();
          if (claim.status !== 'claimed') throw new Error('Ranked fixture needs a ready account');
          claimed.push(claim.user.user_id);
          await second.FinishQueuedAction(claim.token, { kind: 'discard' });
        }
        rankedImport = { displayed, claimed, inserted, repeated };
      } finally {
        globalThis.Date = RealDate;
        Math.random = originalRandom;
      }
      let purgeChecks;
      Date.now = () => importTime;
      try {
        const purgeScope = 'purge-scope';
        const makeRow = (user_id, screen_name) => ({
          user_id,
          user: { name: 'Name ' + user_id, screen_name },
          reason: 1,
        });
        // Put 9110 into held state with a deliveryToken first so it is unambiguously claimed.
        await db.AddUserToQueue(makeRow('9110', 'active_safelisted'), purgeScope);
        const claimHeld = await db.ClaimUserFromQueue(purgeScope);
        if (claimHeld.status !== 'claimed' || claimHeld.user.user_id !== '9110') {
          throw new Error('Expected claim of 9110, got ' + JSON.stringify(claimHeld));
        }
        await db.BeginQueuedAction(claimHeld.token, 'mute', purgeScope);
        await db.FinishQueuedAction(claimHeld.token, { kind: 'hold' }, '9110', purgeScope);
        await db.AddUserToQueue(makeRow('9101', 'safe_user'), purgeScope);
        await db.AddUserToQueue(makeRow('9102', 'gone_user'), purgeScope);
        await db.AddUserToQueue(makeRow('9103', 'same_action_muted'), purgeScope);
        await db.AddUserToQueue(makeRow('9104', 'other_action_blocked'), purgeScope);
        await db.AddUserToQueue(makeRow('9105', 'legacy_no_action'), purgeScope);
        await db.AddUserToQueue(makeRow('9106', 'undone_muted'), purgeScope);
        await db.AddUserToQueue(makeRow('9107', 'ConflictHandle'), purgeScope);
        await db.AddUserToQueue(makeRow('9108', '@conflicthandle'), purgeScope);
        await db.AddUserToQueue(makeRow('9109', 'clean_keep'), purgeScope);
        // Inject legacy numeric duplicate pair for 9111 (held numeric + pending string).
        const purgeDb = await new Promise((resolve, reject) => {
          const req = indexedDB.open('blue-blocker-db:' + purgeScope, 2);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        await new Promise((resolve, reject) => {
          const tx = purgeDb.transaction(['block_queue', 'blocked_users'], 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onabort = tx.onerror = () => reject(tx.error);
          const qStore = tx.objectStore('block_queue');
          qStore.put({ user_id: 9111, user: { name: 'Held num', screen_name: 'dup_9111' }, reason: 1, queue: -50 });
          qStore.put({ user_id: '9111', user: { name: 'Pending str', screen_name: 'dup_9111' }, reason: 1, queue: 50 });
          const hStore = tx.objectStore('blocked_users');
          hStore.put({ ...makeRow('9102', 'gone_user'), state: 2, time: new Date(importTime - 1000) });
          hStore.put({ ...makeRow('9103', 'same_action_muted'), state: 0, action: 'mute', time: new Date(importTime - 1000) });
          hStore.put({ ...makeRow('9104', 'other_action_blocked'), state: 0, action: 'block', time: new Date(importTime - 1000) });
          hStore.put({ ...makeRow('9105', 'legacy_no_action'), state: 0, time: new Date(importTime - 1000) });
          hStore.put({ ...makeRow('9106', 'undone_muted'), state: 1, action: 'mute', time: new Date(importTime - 1000) });
        });
        purgeDb.close();

        const purgeSummary = await db.PurgeAccountQueue(purgeScope, {
          safelisted: new Set(['9101', '9110']),
          targetAction: 'mute',
          now: importTime,
        });
        const queueAfterPurge = await db.WholeQueue(purgeScope);
        // Test B4: manual Retry on a purge-marked held row must delete it and return false.
        const retryPurgedHeld = await db.RetryHeldQueueUser('9110', purgeScope);
        const queueAfterRetry = await db.WholeQueue(purgeScope);

        // Also test late 429 on a purge-marked held row 9120 in a clean scope.
        const lateScope = 'purge-scope-late';
        await db.AddUserToQueue(makeRow('9120', 'late_429_purged'), lateScope);
        const claim9120 = await db.ClaimUserFromQueue(lateScope);
        if (claim9120.status !== 'claimed' || claim9120.user.user_id !== '9120') {
          throw new Error('Expected claim of 9120, got ' + JSON.stringify(claim9120));
        }
        await db.BeginQueuedAction(claim9120.token, 'mute', lateScope);
        await db.FinishQueuedAction(claim9120.token, { kind: 'hold' }, '9120', lateScope);
        await db.PurgeAccountQueue(lateScope, { safelisted: new Set(['9120']), targetAction: 'mute', now: importTime });
        const late429At = importTime + 600_000;
        const late429Accepted = await db.FinishQueuedAction(
          claim9120.token,
          { kind: 'release', retryAt: late429At },
          '9120',
          lateScope,
        );
        const queueAfterLate429 = await db.WholeQueue(lateScope);
        const waitAfterLate429 = await db.ClaimUserFromQueue(lateScope);

        // Test AddImportedUsersToQueue limit + parity + auto-purge.
        const mxgaBatch = [
          makeRow('9201', 'batch_one'),
          makeRow('9201', 'BATCH_ONE'),
          makeRow('9202', 'batch_two'),
          makeRow('9203', 'batch_three'),
          makeRow('9103', 'same_action_muted'),
          makeRow('9204', 'shared_conflict'),
          makeRow('9205', 'SHARED_CONFLICT'),
        ];
        const mxgaImport = await db.AddImportedUsersToQueue(
          mxgaBatch,
          new Set(['9202']),
          true,
          purgeScope,
          { limit: 1, targetAction: 'mute', now: importTime },
        );
        purgeChecks = {
          purgeSummary,
          queueAfterPurge: queueAfterPurge.map(r => [r.user_id, r.delivery ?? 'ready']),
          retryPurgedHeld,
          has9110AfterRetry: queueAfterRetry.some(r => r.user_id === '9110'),
          late429Accepted,
          has9120AfterLate429: queueAfterLate429.some(r => r.user_id === '9120'),
          waitAfterLate429,
          late429At,
          mxgaImport,
        };
      } finally {
        Date.now = originalNow;
      }
      let unsafePacingChecks;
      Date.now = () => importTime;
      try {
        const uScope = 'unpaced-scope';
        const session = 'sess-unpaced-1';
        activeAccount = { actor: '999', key: uScope, session };
        accountStores = { '999': uScope };
        unsafePacing = null;
        localResetPending = false;
        const makeBatch = (start, count) => Array.from({ length: count }, (_, idx) => ({
          user_id: String(start + idx),
          user: { name: 'U ' + (start + idx), screen_name: 'u_' + (start + idx) },
          reason: 1,
        }));
        await db.AddImportedUsersToQueue(makeBatch(30001, 102), new Set(), false, uScope);
        // Set an existing control.notBefore timer to prove EnableUnsafePacing preserves it (L14).
        const existingNotBefore = importTime + 120_000;
        const uDb = await new Promise((resolve, reject) => {
          const req = indexedDB.open('blue-blocker-db:' + uScope, 2);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        await new Promise((resolve, reject) => {
          const tx = uDb.transaction('block_queue', 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onabort = tx.onerror = () => reject(tx.error);
          const s = tx.objectStore('block_queue');
          const r = s.get(['bb-plus', 'delivery']);
          r.onsuccess = () => {
            const ctrl = r.result ?? { user_id: ['bb-plus', 'delivery'] };
            ctrl.notBefore = existingNotBefore;
            ctrl.waitReason = 'rate';
            s.put(ctrl);
          };
        });
        uDb.close();

        // N1: stale expectedRevision must fail.
        const staleAttempt = await db.EnableUnsafePacing(uScope, {
          action: 'block',
          expectedRevision: 99,
          session,
          safelisted: new Set(),
          now: importTime,
        });
        // N1: failed storage write must advance minAuthorizedRevision fence.
        failUnsafeWrite = true;
        const storageFailAttempt = await db.EnableUnsafePacing(uScope, {
          action: 'block',
          expectedRevision: 0,
          session,
          safelisted: new Set(),
          now: importTime,
        });
        failUnsafeWrite = false;
        const metaAfterFence = await db.ReadQueueControlMeta(uScope);

        // Now enable cleanly at the fenced revision.
        const enableOk = await db.EnableUnsafePacing(uScope, {
          action: 'block',
          expectedRevision: metaAfterFence.minAuthorizedRevision,
          session,
          safelisted: new Set(),
          now: importTime,
        });
        // L14: existing control.notBefore must remain intact.
        const claimWhileOldTimer = await db.ClaimUserFromQueue(uScope);
        // Advance past existingNotBefore.
        importTime = existingNotBefore + 1;

        // B1: unpaced skips 50_000 ms floor AND ordinaryGap; consecutive claims run at same timestamp.
        const c1 = await db.ClaimUserFromQueue(uScope);
        if (c1.status !== 'claimed') throw new Error('Expected unpaced claim c1');
        const b1 = await db.BeginQueuedAction(c1.token, c1.effectiveAction, uScope);
        if (!b1) throw new Error('Expected unpaced begin b1');
        await db.FinishQueuedAction(c1.token, { kind: 'record', state: 0, action: 'block' }, c1.user.user_id, uScope);
        const c2 = await db.ClaimUserFromQueue(uScope);
        if (c2.status !== 'claimed') throw new Error('Expected immediate unpaced claim c2 (no 50s floor / no ordinaryGap)');
        // N7: defer c2 (definite 4xx) to tail and verify unpaced skips it.
        await db.BeginQueuedAction(c2.token, c2.effectiveAction, uScope);
        await db.FinishQueuedAction(c2.token, { kind: 'defer' }, c2.user.user_id, uScope);
        // Now 100 eligible remain (30003..30102); 30002 is unpacedDeferred at tail.
        const c3 = await db.ClaimUserFromQueue(uScope);
        if (c3.status !== 'claimed') throw new Error('Expected unpaced claim c3 at exact 100 eligible');

        // B2 / N3: simulate accumulated owedPause='cap' surviving an unpaced afterSuccess and consumed on turn-off.
        const uDb2 = await new Promise((resolve, reject) => {
          const req = indexedDB.open('blue-blocker-db:' + uScope, 2);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        await new Promise((resolve, reject) => {
          const tx = uDb2.transaction('block_queue', 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onabort = tx.onerror = () => reject(tx.error);
          const s = tx.objectStore('block_queue');
          const r = s.get(['bb-plus', 'delivery']);
          r.onsuccess = () => {
            const ctrl = r.result;
            ctrl.owedPause = 'cap';
            s.put(ctrl);
          };
        });
        uDb2.close();

        // Add 2 more rows so c3 completion stays >= 100 eligible first, verifying owedPause survives afterSuccess.
        await db.AddImportedUsersToQueue(makeBatch(30201, 2), new Set(), false, uScope);
        await db.BeginQueuedAction(c3.token, c3.effectiveAction, uScope);
        await db.FinishQueuedAction(c3.token, { kind: 'record', state: 0, action: 'block' }, c3.user.user_id, uScope);
        const metaAfterSuccess = await db.ReadQueueControlMeta(uScope);

        // N2: RemoveUsersFromQueue dropping eligible below 100 must atomically invalidate grant & consume owedPause='cap'.
        const toRemove = ['30201', '30202', '30004'];
        await db.RemoveUsersFromQueue(toRemove, uScope);
        const metaAfterDrop = await db.ReadQueueControlMeta(uScope);
        const waitAfterCapDrop = await db.ClaimUserFromQueue(uScope);
        // Refill above 100 with stale grant object restored -> minAuthorizedRevision must reject revival (N2).
        const staleGrantCopy = { ...enableOk.grant };
        unsafePacing = staleGrantCopy;
        await db.AddImportedUsersToQueue(makeBatch(30301, 10), new Set(), false, uScope);
        importTime = waitAfterCapDrop.retryAt + 1;
        const claimAfterRefill = await db.ClaimUserFromQueue(uScope);
        if (claimAfterRefill.status === 'claimed') {
          await db.FinishQueuedAction(claimAfterRefill.token, { kind: 'release' }, claimAfterRefill.user.user_id, uScope);
        }

        // B5 / C6: DeactivateUnsafePacingForAccount sets direct account-scoped control.notBefore.
        const metaBeforeReenable = await db.ReadQueueControlMeta(uScope);
        const reEnable = await db.EnableUnsafePacing(uScope, {
          action: 'mute',
          expectedRevision: metaBeforeReenable.minAuthorizedRevision,
          session,
          safelisted: new Set(),
          now: importTime,
        });
        await db.DeactivateUnsafePacingForAccount(uScope, session, 'manual', importTime);
        const waitAfterDeactivate = await db.ClaimUserFromQueue(uScope);

        // B5: RetainUnpacedCooldownBeforeReset persists anonymous cooldown before withdrawal reset.
        importTime = waitAfterDeactivate.retryAt + 1;
        const metaBeforeWithdraw = await db.ReadQueueControlMeta(uScope);
        await db.EnableUnsafePacing(uScope, {
          action: 'mute',
          expectedRevision: metaBeforeWithdraw.minAuthorizedRevision,
          session,
          safelisted: new Set(),
          now: importTime,
        });
        await db.RetainUnpacedCooldownBeforeReset(importTime);
        const postResetScope = 'post-reset-scope';
        await db.AddUserToQueue(
          { user_id: '39999', user: { name: 'After reset', screen_name: 'after_reset' }, reason: 1 },
          postResetScope,
        );
        const waitAfterReset = await db.ClaimUserFromQueue(postResetScope);
        const retainedDelayMs = waitAfterReset.status === 'waiting' ? waitAfterReset.retryAt - importTime : 0;

        // N7: verify deferred row 30002 was placed at tail relative to pre-deferral rows.
        const tailQueue = (await db.WholeQueue(uScope)).map(r => r.user_id);

        unsafePacingChecks = {
          staleAttempt,
          storageFailAttempt,
          metaAfterFence,
          enableOk,
          claimWhileOldTimer,
          existingNotBefore,
          c1Action: c1.effectiveAction,
          c1Unpaced: c1.unpaced,
          c2Id: c2.user.user_id,
          c3Id: c3.user.user_id,
          owedPauseSurvived: metaAfterSuccess.owedPause,
          owedPauseClearedOnDrop: metaAfterDrop.owedPause,
          revAfterDrop: metaAfterDrop.minAuthorizedRevision,
          waitAfterCapDrop,
          capDelayMs: waitAfterCapDrop.retryAt - (existingNotBefore + 1),
          claimAfterRefillUnpaced: claimAfterRefill.status === 'claimed' ? Boolean(claimAfterRefill.unpaced) : null,
          reEnableOk: reEnable.ok,
          waitAfterDeactivate,
          deactivateDelayMs: waitAfterDeactivate.retryAt - (waitAfterCapDrop.retryAt + 1),
          waitAfterReset,
          retainedDelayMs,
          deferredIndex: tailQueue.indexOf('30002'),
          tailAnchorIndex: tailQueue.indexOf('30102'),
        };
        activeAccount = null;
        accountStores = {};
        unsafePacing = null;
        // Advance importTime past the retained cooldown so subsequent DB tests start unblocked.
        if (waitAfterReset.status === 'waiting') {
          importTime = waitAfterReset.retryAt + 1;
        }
      } finally {
        Date.now = originalNow;
      }
      // Stay beyond the earlier simulated cooldowns when testing new databases.
      Date.now = () => importTime;
      try {
        // Same target, separate leases, receipts and History across a cold restart.
        const target = { user_id: '8901', user: { name: 'Test', screen_name: 'test' }, reason: 1 };
        await db.AddUserToQueue(target);
        await db.AddUserToQueue(target, 'first');
        await second.AddImportedUsersToQueue([target], new Set(), true, 'second');
        const cold = await importDb();
        const a = await cold.ClaimUserFromQueue('first');
        const b = await db.ClaimUserFromQueue('second');
        if (a.status !== 'claimed' || b.status !== 'claimed') throw new Error('Missing account claim');
        if (await db.BeginQueuedAction(a.token, 'block', 'second')) throw new Error('Foreign token accepted');
        if (!await db.BeginQueuedAction(a.token, 'block', 'first')) throw new Error('Owner could not send');
        await second.FinishQueuedAction(a.token, { kind: 'record', state: 0, action: 'block' }, target.user_id, 'first');
        if (!await cold.BeginQueuedAction(b.token, 'mute', 'second')) throw new Error('Second owner could not send');
        await cold.FinishQueuedAction(b.token, { kind: 'hold' }, target.user_id, 'second');
        if ((await db.WholeHistory('first')).length !== 1 || (await cold.WholeHistory('second')).length ||
            (await db.WholeQueue('first')).length || (await db.WholeQueue('second'))[0]?.delivery !== 'needs-review' ||
            !(await db.WholeQueue()).some(row => row.user_id === target.user_id)) throw new Error('Account stores mixed');
        await db.ClearQueue('first');
        if (!await cold.RetryHeldQueueUser(target.user_id, 'second')) throw new Error('Foreign clear removed held row');
        const local = globalThis.queueTestExtensionApi.storage.local;
        const get = local.get;
        local.get = async defaults => ({ ...await get(defaults), accountStores: { '11': 'first', '22': 'second' } });
        local.clear = async () => {};
        await db.ClearLocalData();
        if ((await cold.WholeQueue('second')).length || (await cold.WholeHistory('first')).length ||
            (await cold.WholeQueue()).length) throw new Error('Withdrawal left account data');
      } finally {
        Date.now = originalNow;
      }
      const higherVersion = await openDb(3);
      higherVersion.close();
      const failedStart = await importDb();
      const openFailure = await settle(failedStart.ClaimUserFromQueue());
      return { legacyVerification, abort, afterAbort, cleanupFailure, afterCleanupFailure, afterRetry, first, coldClaim, reservedCount, remaining, afterMalformed, malformed, delivery, bulkClear, rankedImport, purgeChecks, unsafePacingChecks, openFailure, retainedHistoryIds, undoneState, undoRefreshedTime, removedLegacyEvent, cleared, queueBeforeClear, queueAfterClear };
    });

    assert.equal(result.legacyVerification.downloadsBeforeConsent, 0, 'neither legacy entry point may fetch before acceptance');
    assert.deepEqual(result.legacyVerification.beforeConsent, [
      { value: undefined }, { error: 'Error', message: 'Startup disclosure acceptance is required' },
    ]);
    assert.deepEqual(result.legacyVerification.resolved, [undefined, true, false, false],
      'concurrent cold lookups must wait for the snapshot and preserve the ID-and-handle check');
    assert.deepEqual(result.legacyVerification.fromCache, { value: true },
      'a fresh module must reopen the saved legacy snapshot');
    assert.equal(result.legacyVerification.downloads, 1, 'concurrent checks must share one download');
    assert.deepEqual(result.retainedHistoryIds, ['5002', '5004', '5006'], 'expiry must keep recent Date, numeric, and ISO timestamps');
    assert.equal(result.removedLegacyEvent, true, 'cleanup removes duplicate account details left by old notification code');
    assert.equal(result.cleared, true, 'Clear History must remove the remaining records');
    assert.ok(result.queueBeforeClear.some(account => account.user_id === '5100'));
    assert.deepEqual(result.queueAfterClear, result.queueBeforeClear, 'clearing History must preserve the Queue');
    assert.equal(result.undoneState, 1, 'Undo must update an existing History row');
    assert.equal(result.undoRefreshedTime, true, 'Undo must refresh the History timestamp');
    assert.equal(result.abort.error, 'AbortError', 'migration must reject an aborted transaction');
    assert.deepEqual(result.afterAbort, [2, 0, 0], 'abort must preserve the source and roll back all writes');
    assert.equal(result.cleanupFailure.message, 'fixture storage write failed');
    assert.deepEqual(result.afterCleanupFailure, [2, 2, 1], 'cleanup failure must leave two committed rows and both legacy entries');
    assert.deepEqual(result.afterRetry, [null, ['1001', '1002'], 2], 'retry must clear the source once and keep one row per account');
    assert.deepEqual(result.first.user, { name: 'First account', screen_name: 'first' });
    assert.equal(result.first.external_reason, 'Imported reason');
    assert.ok(['1001', '1002'].includes(result.coldClaim.value?.user.user_id), 'a fresh module must wait for the database before claiming');
    assert.equal(result.reservedCount, 2, 'claiming must retain the queue row');
    assert.equal(result.remaining, 1, 'explicit discard must remove exactly one row');
    assert.deepEqual(result.afterMalformed[0], [result.malformed], 'unreadable legacy rows must be preserved');
    assert.equal(result.afterMalformed[1].length, 4, 'queue operations must work alongside unreadable legacy rows');
    assert.equal(result.afterMalformed[1].filter(id => id === '1004').length, 1, 'retry must preserve an existing numeric key once');
    assert.ok(result.afterMalformed[1].includes('1006'), 'a new numeric legacy ID must migrate as an account ID');
    assert.ok(result.afterMalformed[1].includes('1005'), 'a fresh enqueue must succeed');
    assert.deepEqual(result.afterMalformed[2], [], 'history must remain readable');
    const delivery = result.delivery;
    assert.deepEqual(delivery.statuses, ['claimed', 'waiting'], 'concurrent contexts must issue one reservation');
    assert.equal(delivery.recoveredId, '1004', 'unused reservations can be reclaimed with normalized numeric IDs');
    assert.equal(delivery.expiredBegin, null, 'the stale owner cannot dispatch');
    assert.ok(Number.isFinite(delivery.started), 'dispatch must report its deadline');
    assert.equal(delivery.activeRemoval, false, 'a dispatched row cannot be removed while settling');
    assert.equal(delivery.activeAccount.delivery, 'sending');
    assert.equal(delivery.activeCount, 4, 'older numeric account keys must not be queued twice');
    assert.ok(delivery.historyAbort.error, 'interrupted History commit must reject');
    assert.deepEqual(delivery.afterFailedCommit, [4, []], 'History abort must preserve the queue row');
    assert.equal(delivery.legacyDuplicateCount, 5, 'the old-profile test must contain both key types');
    assert.notEqual(delivery.nextId, '1004', 'uncertain actions must not be dispatched automatically');
    assert.equal(delivery.deduplicatedCount, 4, 'only the held copy of a historical duplicate may remain');
    assert.equal(delivery.held.delivery, 'needs-review');
    assert.equal(delivery.restored, true, 'explicit review can requeue an uncertain action');
    assert.equal(delivery.replayId, '1004');
    assert.equal(delivery.recorded, true);
    assert.deepEqual(delivery.afterRecording, [3, [['1004', 0]]], 'completion must record History and remove the original key');
    assert.equal(delivery.minimumWait.status, 'waiting', 'another context must honour the minimum send gap');
    assert.equal(delivery.minimumDelay, 50_000, 'the send gap must include the full dispatch window');
    assert.deepEqual(delivery.sharedWait, { status: 'waiting', retryAt: delivery.retryAt }, 'rate-limit delay must survive reconnecting');
    assert.equal(delivery.afterCooldown.status, 'claimed');
    assert.equal(delivery.afterCooldown.user.user_id, delivery.deferredAccount);
    assert.equal(delivery.late.acceptedRateLimit, true, 'late rate limits must still pause future dispatch');
    assert.equal(delivery.late.duringRateLimit, null, 'a reserved successor must check the shared cooldown');
    assert.deepEqual(delivery.late.lateWait, { status: 'waiting', retryAt: delivery.late.lateRetryAt });
    assert.equal(delivery.late.acceptedResult, true, 'a late confirmed result may settle its unchanged held row');
    assert.equal(delivery.late.historyAction, 'mute', 'the late completion must keep its action type in History');
    assert.equal(delivery.late.delayed, null, 'a late confirmation starts the shared pacing interval');
    assert.equal(delivery.late.owning, true, 'settling a held row must leave the successor reservation intact');
    const bulkClear = result.bulkClear;
    assert.deepEqual(bulkClear.withoutSend, { inProgress: false });
    assert.equal(bulkClear.cancelledBegin, null, 'Clear Queue must cancel a pending reservation');
    assert.equal(bulkClear.remainingAfterClear, 0, 'Clear Queue must remove queued and held accounts');
    assert.deepEqual(bulkClear.withSend, { inProgress: true });
    assert.deepEqual(bulkClear.sendingRows, [['6001', 'sending']], 'Clear Queue must retain only the active dispatch');
    assert.equal(bulkClear.recorded, true);
    assert.deepEqual(bulkClear.clearHistoryIds, ['6000', '6001'], 'confirmed results must still reach History');
    assert.equal(bulkClear.acceptedRelease, true);
    assert.equal(bulkClear.remainingAfterRelease, 0, 'a cleared dispatch must stay out of the queue after a late release');
    assert.deepEqual(bulkClear.cooldownAfterClear, { status: 'waiting', retryAt: bulkClear.retryAt },
      'Clear Queue must preserve a shared cooldown for later imports');
    assert.deepEqual(bulkClear.rowsForReview, [['6005', 'needs-review']], 'an uncertain result must still be reviewed');
    assert.equal(bulkClear.remainingAfterReview, 0, 'Clear Queue must allow explicit removal of held rows');
    assert.equal(bulkClear.remainingAfterImmediateRelease, 0, 'an immediate release must also honour Clear Queue');
    assert.equal(bulkClear.interruptedHeld, true, 'a late interruption must retain the matching held row');
    assert.equal(bulkClear.wrongTokenAccepted, false, 'only the token that dispatched a held row may update its cooldown');
    assert.equal(bulkClear.beganDuringCooldown, null, 'a prior reservation must respect the shared cooldown');
    assert.equal(bulkClear.releasedAfterInterruption, true, 'a late interruption must preserve the successor reservation');
    assert.deepEqual(bulkClear.interruptionCooldown, { status: 'waiting', retryAt: bulkClear.resumeAt });
    assert.equal(bulkClear.resumed.user?.user_id, '6008', 'delivery should resume with another account');
    assert.equal(bulkClear.interruptedDelivery, 'needs-review', 'the interrupted account must remain held');
    assert.equal(bulkClear.liveHeld, true, 'an interruption with an active token must hold its row');
    assert.deepEqual(bulkClear.liveCooldown, { status: 'waiting', retryAt: bulkClear.liveResumeAt }, 'an active interruption must persist the cooldown');
    const rankedOrder = ['7099', '7100', '7097', '7103', '7101', '7098', '7096'];
    assert.deepEqual(result.rankedImport.displayed, rankedOrder, 'the Queue must append each MXGA import in rank order');
    assert.deepEqual(result.rankedImport.claimed, rankedOrder, 'claims must serve existing accounts before ranked MXGA imports');
    assert.deepEqual(result.rankedImport.inserted, {
      added: 3, safelisted: 0, unavailable: 0, duplicates: 1, queued: 0, alreadyHandled: 0, conflictingHandles: 0, conflicts: [],
    });
    assert.deepEqual(result.rankedImport.repeated, {
      added: 0, safelisted: 0, unavailable: 0, duplicates: 0, queued: 3, alreadyHandled: 0, conflictingHandles: 0, conflicts: [],
    });
    const pc = result.purgeChecks;
    assert.equal(pc.purgeSummary.duplicates, 1, 'same-ID numeric/string pair must purge one duplicate');
    assert.equal(pc.purgeSummary.safelisted, 2, 'safelisted purge must cover pending and token-owned held rows');
    assert.equal(pc.purgeSummary.unavailable, 1, 'recent 7-day gone row must be purged');
    assert.equal(pc.purgeSummary.alreadyHandled, 1, 'same-action HistoryStateBlocked row must be purged');
    assert.equal(pc.purgeSummary.heldConflicts, 2, 'distinct-ID handle collision must be held, not deleted');
    assert.equal(pc.purgeSummary.eligibleRemaining, 4, 'other-action, legacy, undone, and clean rows remain eligible');
    assert.deepEqual(pc.purgeSummary.conflictingHandles, [{ handle: 'conflicthandle', userIds: ['9107', '9108'] }]);
    assert.ok(pc.queueAfterPurge.some(([id, st]) => id === '9111' && st === 'needs-review'), 'held duplicate must win over pending copy');
    assert.ok(pc.queueAfterPurge.some(([id, st]) => id === '9107' && st === 'needs-review'), 'conflicting handle 9107 must be held');
    assert.ok(pc.queueAfterPurge.some(([id, st]) => id === '9108' && st === 'needs-review'), 'conflicting handle 9108 must be held');
    assert.equal(pc.retryPurgedHeld, false, 'B4: manual Retry must delete purge-marked held row and return false');
    assert.equal(pc.has9110AfterRetry, false, 'B4: purged held row must not be resurrected by manual Retry');
    assert.equal(pc.late429Accepted, true, 'N6: late 429 correlation on purge-marked held row must succeed');
    assert.equal(pc.has9120AfterLate429, false, 'N6: purge-marked held row must be deleted on late release');
    assert.deepEqual(pc.waitAfterLate429, { status: 'waiting', retryAt: pc.late429At }, 'N6: late 429 cooldown must persist');
    assert.deepEqual(pc.mxgaImport, {
      added: 1,
      safelisted: 1,
      unavailable: 0,
      duplicates: 1,
      queued: 0,
      alreadyHandled: 1,
      conflictingHandles: 2,
      conflicts: [{ handle: 'shared_conflict', userIds: ['9204', '9205'] }],
    });
    const up = result.unsafePacingChecks;
    assert.equal(up.staleAttempt.ok, false, 'N1: stale expectedRevision must fail');
    assert.equal(up.staleAttempt.reason, 'stale');
    assert.equal(up.storageFailAttempt.ok, false, 'N1: failed storage write must fail enable');
    assert.equal(up.storageFailAttempt.reason, 'storage-error');
    assert.ok(up.metaAfterFence.minAuthorizedRevision >= 2, 'N1: storage error must advance revision fence');
    assert.equal(up.enableOk.ok, true, 'valid enable above 100 must succeed');
    assert.deepEqual(up.claimWhileOldTimer, { status: 'waiting', retryAt: up.existingNotBefore }, 'L14: enable must preserve existing control.notBefore');
    assert.equal(up.c1Action, 'block', 'N4: unpaced claim carries chosen effectiveAction');
    assert.equal(up.c1Unpaced, true, 'unpaced claim marks unpaced=true');
    assert.notEqual(up.c3Id, up.c2Id, 'N7: unpaced skips unpacedDeferred row');
    assert.equal(up.owedPauseSurvived, 'cap', 'B2/N3: owedPause must survive unpaced afterSuccess');
    assert.equal(up.owedPauseClearedOnDrop, undefined, 'B2/N3: owedPause must be consumed on turn-off');
    assert.ok(up.revAfterDrop > up.enableOk.revision, 'N2: dropping below 100 must bump minAuthorizedRevision');
    assert.equal(up.waitAfterCapDrop.status, 'waiting', 'N3: cap owedPause must impose cooldown on turn-off');
    assert.ok(up.capDelayMs >= 2 * 60 * 60 * 1000 && up.capDelayMs <= 4 * 60 * 60 * 1000, 'N3: cap owedPause cooldown must be in the 2-4 hour capPause band');
    assert.equal(up.claimAfterRefillUnpaced, false, 'N2: refilling above 100 must never revive invalidated grant');
    assert.equal(up.reEnableOk, true);
    assert.equal(up.waitAfterDeactivate.status, 'waiting', 'B5/C6: DeactivateUnsafePacingForAccount must set direct account-scoped cooldown');
    assert.ok(up.deactivateDelayMs >= 8 * 60 * 1000, 'B5/C6: manual turn-off cooldown must be at least 8 minutes');
    assert.equal(up.waitAfterReset.status, 'waiting', 'B5: consent withdrawal must retain unpaced turn-off cooldown for future accounts');
    assert.ok(up.retainedDelayMs >= 8 * 60 * 1000, 'B5: retained withdrawal cooldown must be at least 8 minutes');
    assert.ok(up.deferredIndex > up.tailAnchorIndex, 'N7: deferred row must sit after prior tail row');
    assert.equal(result.openFailure.error, 'VersionError', 'database open failure must settle the queue claim');
    console.log('Queue database smoke passed: migration, reservation recovery, atomic History, review, cooldown and bulk clear');
  } finally {
    await page.close();
  }
}
