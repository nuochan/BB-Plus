import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { build } from 'vite';

export async function checkQueueDatabase(context, entry = 'src/background/db.ts') {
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
    }],
    build: { write: false, lib: { entry: resolve(entry), formats: ['es'] } },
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
      let cleanupAttempts = 0;
      globalThis.queueTestExtensionApi = {
        runtime: {},
        storage: {
          local: {
            get: async () => ({ BlockQueue: legacyQueue }),
            set: async ({ BlockQueue }) => {
              cleanupAttempts++;
              if (failCleanup) throw new Error('fixture storage write failed');
              legacyQueue = BlockQueue;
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
      const coldPop = await settle(restarted.PopUserFromQueue());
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

      const priorPop = await olderProfile.PopUserFromQueue();
      const higherVersion = await openDb(3);
      higherVersion.close();
      const failedStart = await importDb();
      const openFailure = await settle(failedStart.PopUserFromQueue());
      return { abort, afterAbort, cleanupFailure, afterCleanupFailure, afterRetry, first, coldPop, remaining, afterMalformed, malformed, priorPop, openFailure };
    });

    assert.equal(result.abort.error, 'AbortError', 'migration must reject an aborted transaction');
    assert.deepEqual(result.afterAbort, [2, 0, 0], 'abort must preserve the source and roll back all writes');
    assert.equal(result.cleanupFailure.message, 'fixture storage write failed');
    assert.deepEqual(result.afterCleanupFailure, [2, 2, 1], 'cleanup failure must leave two committed rows and both legacy entries');
    assert.deepEqual(result.afterRetry, [null, ['1001', '1002'], 2], 'retry must clear the source once and keep one row per account');
    assert.deepEqual(result.first.user, { name: 'First account', screen_name: 'first' });
    assert.equal(result.first.external_reason, 'Imported reason');
    assert.ok(['1001', '1002'].includes(result.coldPop.value?.user_id), 'a fresh module must wait for the database before popping');
    assert.equal(result.remaining, 1, 'successful pop must remove exactly one row');
    assert.deepEqual(result.afterMalformed[0], [result.malformed], 'unreadable legacy rows must be preserved');
    assert.equal(result.afterMalformed[1].length, 4, 'queue operations must work alongside unreadable legacy rows');
    assert.equal(result.afterMalformed[1].filter(id => id === '1004').length, 1, 'retry must preserve an existing numeric key once');
    assert.equal(result.priorPop?.user_id, '1004', 'queue responses must use string IDs for existing numeric keys');
    assert.ok(result.afterMalformed[1].includes('1006'), 'a new numeric legacy ID must migrate as an account ID');
    assert.ok(result.afterMalformed[1].includes('1005'), 'a fresh enqueue must succeed');
    assert.deepEqual(result.afterMalformed[2], [], 'history must remain readable');
    assert.equal(result.openFailure.error, 'VersionError', 'database open failure must settle the queue pop');
    console.log('Queue database smoke passed: abort, cleanup retry, concurrent initialization, cold start and open failure');
  } finally {
    await page.close();
  }
}
