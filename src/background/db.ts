import {
	api,
	logstr,
	EventKey,
	LegacyVerifiedUrl,
	MessageEvent,
	ErrorEvent,
	HistoryStateBlocked,
	HistoryStateGone,
	HistoryStateUnblocked,
} from '../constants';
import { commafy, QueueId } from '../utilities';
import { DefaultPacing } from '../models/pacing';

const expectedVerifiedUsersCount = 407520;
let legacyDb: IDBDatabase;
// used so we don't load the db twice
let legacyDbLoaded: boolean = false;

interface LegacyVerifiedUser {
	user_id: string;
	handle: string;
}

const legacyDbName = 'legacy-verified-users';
const legacyDbStore = 'verified_users';
const legacyDbVersion = 1;

// populates local storage with legacy verified users for the purpose of avoiding legacy verified
export async function PopulateVerifiedDb() {
	const opts = await api.storage.sync.get({ skipVerified: true });
	if (!opts.skipVerified) {
		console.log(logstr, 'skip verified false, not populating legacyDb', opts);
		return;
	}

	const DBOpenRequest = indexedDB.open(legacyDbName, legacyDbVersion);

	DBOpenRequest.onerror = DBOpenRequest.onblocked = () => {
		console.error(logstr, 'failed to open legacy verified user database:', DBOpenRequest);
	};

	DBOpenRequest.onupgradeneeded = e => {
		console.debug(logstr, 'legacy db onupgradeneeded:', e);
		legacyDb = DBOpenRequest.result;
		if (legacyDb.objectStoreNames.contains(legacyDbStore)) {
			return;
		}

		legacyDb.createObjectStore(legacyDbStore, { keyPath: 'user_id' });
		console.log(logstr, 'created legacy database.');
	};

	DBOpenRequest.onsuccess = async () => {
		console.debug(logstr, 'successfully connected to legacy db');
		legacyDb = DBOpenRequest.result;

		if (legacyDbLoaded) {
			// this function only runs if skipVerified is true. this is here so that if there
			// was a failure elsewhere that we're recovering from, we re-enable the option
			api.storage.sync.set({ skipVerified: true });
			return;
		}
		console.debug(logstr, 'checking verified user database.');

		try {
			await new Promise<void>((resolve, reject) => {
				const transaction = legacyDb.transaction([legacyDbStore], 'readwrite');
				const store = transaction.objectStore(legacyDbStore);
				const req = store.count();

				req.onerror = reject;
				req.onsuccess = () => {
					const count = req.result as number;
					if (count !== expectedVerifiedUsersCount) {
						reject(
							`legacy verified users database (${commafy(
								count,
							)}) did not contain the expected number of users (${commafy(
								expectedVerifiedUsersCount,
							)})`,
						);
					} else {
						console.log(logstr, 'loaded', count, 'legacy verified users');
						resolve();
					}
				};
			});
		} catch (_e) {
			// const e = _e as Error;
			await new Promise<void>((resolve, reject) => {
				const transaction = legacyDb.transaction([legacyDbStore], 'readwrite');
				const store = transaction.objectStore(legacyDbStore);
				const req = store.clear();

				req.onerror = reject;
				req.onsuccess = () => {
					console.debug(logstr, 'cleared existing legacyDb store.');
					resolve();
				};
			});

			(() => {
				const message =
					'downloading legacy verified users database, this may take a few minutes.';
				api.storage.local.set({
					[EventKey]: {
						type: MessageEvent,
						message,
					},
				});
				console.log(logstr, message);
			})();

			let count: number = 0;
			const body = await fetch(LegacyVerifiedUrl).then(r => r.text());

			let intact: boolean = false;
			const transaction = legacyDb.transaction([legacyDbStore], 'readwrite');
			const store = transaction.objectStore(legacyDbStore);

			for (const line of body.split('\n')) {
				if (line === 'Twitter ID, Screen name, Followers') {
					console.debug(logstr, 'response csv good!');
					intact = true;
					continue;
				} else if (!intact) {
					const message =
						'legacy verified users database was mangled or otherwise unable to be parsed';
					console.error(logstr, message);
					api.storage.local.set({
						[EventKey]: {
							type: ErrorEvent,
							message,
						},
					});
					throw new Error(message);
				}

				await new Promise<void>((resolve, reject) => {
					const [user_id, handle, _] = line.split(',');
					const item: LegacyVerifiedUser = { user_id, handle };
					const req = store.add(item);

					req.onerror = reject;
					req.onsuccess = () => {
						count++;
						if (count % 1000 === 0) {
							console.debug(logstr, 'stored 1,000 legacy verified users');
						}
						resolve();
					};
				});
			}

			transaction.commit();
			console.debug(
				logstr,
				'committed',
				count,
				'users to legacy verified legacyDb:',
				transaction,
			);

			const message = `loaded ${commafy(count)} legacy verified users!`;
			console.log(logstr, message);
			api.storage.local.set({
				[EventKey]: {
					type: MessageEvent,
					message,
				},
			});

			if (count !== expectedVerifiedUsersCount) {
				throw new Error(
					`legacy verified users database (${commafy(
						count,
					)}) did not contain the expected number of users (${commafy(
						expectedVerifiedUsersCount,
					)})`,
				);
			}
		}
		api.storage.sync.set({ skipVerified: true });
		legacyDbLoaded = true;
	};

	console.debug(logstr, 'opening legacy verified user database:', DBOpenRequest);
}

export function CheckDbIsUserLegacyVerified(user_id: string, handle: string): Promise<boolean> {
	// @ts-ignore  // typescript is wrong here, this cannot return idb due to final throws
	return new Promise<boolean>((resolve, reject) => {
		const transaction = legacyDb.transaction([legacyDbStore], 'readonly');
		transaction.onabort = transaction.onerror = reject;
		const store = transaction.objectStore(legacyDbStore);
		const req = store.get(user_id);

		req.onerror = reject;
		req.onsuccess = () => {
			const user = req.result as LegacyVerifiedUser;
			resolve(user_id === user?.user_id && handle === user?.handle);
		};
	}).catch(e => {
		// if the db has already been loaded, we can safely reconnect
		if (legacyDbLoaded) {
			return PopulateVerifiedDb().finally(() => {
				throw e; // re-throw error
			});
		}
		throw e; // re-throw error
	});
}

const dbName = 'blue-blocker-db';
export const historyDbStore = 'blocked_users';
export const queueDbStore = 'block_queue';
const dbVersion = 2;

interface QueueUser {
	queue: number;
	user_id: string | number;
	user: { name: string; screen_name: string };
	reason: number;
	external_reason?: string;
	deliveryToken?: string;
}

type LegacyQueueUser = Omit<BlockUser, 'user_id'> & {
	user_id: string | number;
	user: BlockUser['user'] & { legacy?: QueueUser['user'] };
};

let dbConnection: Promise<IDBDatabase> | undefined;

function OpenDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(dbName, dbVersion);
		let blocked = false;
		request.onerror = () => reject(request.error ?? new Error('Unable to open the database'));
		request.onblocked = () => {
			blocked = true;
			reject(new Error('Database upgrade is blocked by another connection'));
		};

		request.onupgradeneeded = () => {
			const database = request.result;
			if (!database.objectStoreNames.contains(historyDbStore)) {
				const store = database.createObjectStore(historyDbStore, { keyPath: 'user_id' });
				store.createIndex('user.name', 'user.name', { unique: false });
				store.createIndex('user.screen_name', 'user.screen_name', { unique: false });
				store.createIndex('time', 'time', { unique: false });
			}
			if (!database.objectStoreNames.contains(queueDbStore)) {
				const store = database.createObjectStore(queueDbStore, { keyPath: 'user_id' });
				store.createIndex('user_id', 'user_id', { unique: true });
				store.createIndex('queue', 'queue', { unique: false });
			}
		};

		request.onsuccess = () => {
			if (blocked) {
				request.result.close();
				return;
			}
			resolve(request.result);
		};
	});
}

function QueueRecord(blockUser: BlockUser, user = blockUser.user): QueueUser {
	const record: QueueUser = {
		user_id: blockUser.user_id,
		user: { name: user.name, screen_name: user.screen_name },
		reason: blockUser.reason,
		queue: QueueId(),
	};
	if (blockUser.external_reason) {
		record.external_reason = blockUser.external_reason;
	}
	return record;
}

async function MigrateLegacyQueue(database: IDBDatabase): Promise<void> {
	const initial = await api.storage.local.get({ BlockQueue: [] });
	if (!initial.BlockQueue?.length) {
		return;
	}

	// The worker and extension pages can open the database at the same time.
	await navigator.locks.request(dbName + ':legacy-queue', async () => {
		const { BlockQueue } = await api.storage.local.get({ BlockQueue: [] });
		if (!BlockQueue?.length) {
			return;
		}
		const records: QueueUser[] = [];
		const malformed: LegacyQueueUser[] = [];
		for (const item of BlockQueue as LegacyQueueUser[]) {
			const user = item?.user?.legacy ?? item?.user;
			const userId = typeof item?.user_id === 'number' && Number.isSafeInteger(item.user_id)
				? String(item.user_id)
				: item?.user_id;
			if (
				typeof userId !== 'string' ||
				!userId ||
				typeof user?.name !== 'string' ||
				typeof user?.screen_name !== 'string' ||
				typeof item.reason !== 'number'
			) {
				malformed.push(item);
				continue;
			}
			records.push(QueueRecord({ ...item, user_id: userId }, user));
		}
		if (!records.length) {
			return;
		}

		await new Promise<void>((resolve, reject) => {
			const transaction = database.transaction([queueDbStore], 'readwrite');
			transaction.oncomplete = () => resolve();
			transaction.onabort = () => reject(transaction.error ?? new DOMException('Legacy queue migration aborted', 'AbortError'));
			const store = transaction.objectStore(queueDbStore);

			try {
				for (const record of records) {
					const insert = () => {
						const request = store.add(record);
						request.onerror = event => {
							// A retry may find a record committed before the old queue was cleared.
							if (request.error?.name === 'ConstraintError') {
								event.preventDefault();
							}
						};
					};
					const numericId = Number(record.user_id);

					// Older builds could store the same account under a numeric key.
					if (Number.isSafeInteger(numericId) && String(numericId) === record.user_id) {
						const previous = store.getKey(numericId);
						previous.onsuccess = () => {
							if (previous.result === undefined) {
								insert();
							}
						};
					} else {
						insert();
					}
				}
			} catch (error) {
				transaction.abort();
				reject(error);
			}
		});

		await api.storage.local.set({ BlockQueue: malformed.length ? malformed : null });
	});
}

export function ConnectDb(): Promise<IDBDatabase> {
	if (!dbConnection) {
		const clearConnection = () => {
			if (dbConnection === connection) {
				dbConnection = undefined;
			}
		};

		const connection = OpenDb().then(async database => {
			database.onclose = clearConnection;
			database.onversionchange = () => {
				database.close();
				clearConnection();
			};
			try {
				await MigrateLegacyQueue(database);
				return database;
			} catch (error) {
				database.close();
				throw error;
			}
		}).catch(error => {
			clearConnection();
			throw error;
		});
		dbConnection = connection;
	}

	return dbConnection;
}

export async function AddUserToHistory(user: BlockedUser): Promise<void> {
	const db = await ConnectDb();
	// @ts-ignore  // typescript is wrong here, this cannot return idb due to final throw
	return new Promise<void>((resolve, reject) => {
		const transaction = db.transaction([historyDbStore], 'readwrite');
		transaction.onabort = transaction.onerror = reject;
		transaction.oncomplete = () => resolve();

		const store = transaction.objectStore(historyDbStore);
		store.add(user);

		transaction.commit();
	}).catch(e =>
		// attempt to reconnect to the db
		ConnectDb().finally(() => {
			throw e; // re-throw error to retry
		}),
	);
}

export async function RemoveUserFromHistory(user_id: string): Promise<void> {
	const db = await ConnectDb();
	// @ts-ignore  // typescript is wrong here, this cannot return idb due to final throw
	return new Promise<void>(async (resolve, reject) => {
		try {
			const transaction = db.transaction([historyDbStore], 'readwrite');
			transaction.onabort = transaction.onerror = reject;
			transaction.oncomplete = () => resolve();

			const store = transaction.objectStore(historyDbStore);
			const user = await new Promise<BlockedUser>((res, rej) => {
				const req = store.get(user_id);
				req.onerror = rej;
				req.onsuccess = () => {
					const user = req.result as BlockedUser;
					res(user);
				};
			}).catch(e => {
				throw e;
			});

			user.state = HistoryStateUnblocked;
			user.time = new Date();
			store.put(user);

			transaction.commit();
		} catch (e) {
			reject(e);
		}
	}).catch(e =>
		// attempt to reconnect to the db
		ConnectDb().finally(() => {
			throw e; // re-throw error to retry
		}),
	);
}

export async function AddUserToQueue(blockUser: BlockUser): Promise<void> {
	const db = await ConnectDb();
	const id = blockUser.user_id;
	if (typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id))) {
		throw new Error('Invalid queue account ID');
	}
	const user = QueueRecord({ ...blockUser, user_id: String(id) });

	// @ts-ignore  // typescript is wrong here, this cannot return idb due to final throw
	return new Promise<void>((resolve, reject) => {
		const transaction = db.transaction([queueDbStore], 'readwrite');
		transaction.onabort = transaction.onerror = reject;

		const store = transaction.objectStore(queueDbStore);
		const keys = queueKeys(String(user.user_id));
		if (keys.length === 2) {
			const prior = store.getKey(keys[1]);
			prior.onsuccess = () => {
				if (prior.result === undefined) store.add(user);
			};
		} else {
			store.add(user);
		}
		transaction.oncomplete = () => resolve();
	}).catch(e => {
		if (e?.target?.error?.name !== 'ConstraintError') {
			// attempt to reconnect to the db
			return ConnectDb().finally(() => {
				throw e; // re-throw error to retry
			});
		}
	});
}

const QueueControlKey = ['bb-plus', 'delivery'];
const ReadyQueueRange = IDBKeyRange.bound(Number.MIN_VALUE, Number.MAX_VALUE);
const ClaimLeaseMs = 30_000;
const DispatchLeaseMs = 60_000;
const DispatchWindowMs = 5_000;

interface QueueReservation {
	key: string | number;
	token: string;
	expiresAt: number;
}

interface QueueControl {
	user_id: string[];
	active?: QueueReservation;
	notBefore?: number;
}

function queueAccount(row: QueueUser): BlockUser {
	const { user, reason, external_reason } = row;
	return {
		user_id: String(row.user_id),
		user: { name: user.name, screen_name: user.screen_name },
		reason,
		...(external_reason ? { external_reason } : {}),
	};
}

function updateQueue<T>(
	update: (store: IDBObjectStore, control: QueueControl, done: (result: T) => void, tx: IDBTransaction) => void,
	includeHistory = false,
): Promise<T> {
	return ConnectDb().then(database => new Promise<T>((resolve, reject) => {
		const stores = includeHistory ? [queueDbStore, historyDbStore] : [queueDbStore];
		const tx = database.transaction(stores, 'readwrite', { durability: 'strict' });
		let result: T;
		tx.oncomplete = () => resolve(result);
		tx.onabort = () => reject(tx.error ?? new Error('Queue transaction aborted'));
		const store = tx.objectStore(queueDbStore);

		// A control record uses an array key and has no queue index key.
		const request = store.get(QueueControlKey);
		request.onsuccess = () => update(
			store,
			(request.result as QueueControl | undefined) ?? { user_id: QueueControlKey },
			value => { result = value; },
			tx,
		);
	}));
}

export function ClaimUserFromQueue(): Promise<QueueClaim> {
	return updateQueue((store, control, done) => {
		const now = Date.now();
		const active = control.active;
		if (active && active.expiresAt > now) {
			done({ status: 'waiting', retryAt: active.expiresAt });
			return;
		}
		if (active) {
			// A row marked for dispatch has a negative order key. Recovering
			// its lease never makes the row eligible for automatic delivery.
			delete control.active;
			store.put(control);
		}
		const notBefore = control.notBefore ?? 0;
		if (notBefore > now) {
			done({ status: 'waiting', retryAt: notBefore });
			return;
		}

		const request = store.index('queue').openCursor(ReadyQueueRange);
		request.onsuccess = () => {
			const cursor = request.result;
			if (!cursor) {
				done({ status: 'empty' });
				return;
			}
			const row = cursor.value as QueueUser;
			const reserve = () => {
				const token = crypto.randomUUID();
				control.active = { key: row.user_id, token, expiresAt: now + ClaimLeaseMs };
				store.put(control);
				done({ status: 'claimed', token, user: queueAccount(row) });
			};
			const otherKey = queueKeys(String(row.user_id)).find(key => key !== row.user_id);
			if (otherKey === undefined) {
				reserve();
				return;
			}
			const alternate = store.get(otherKey);
			alternate.onsuccess = () => {
				const duplicate = alternate.result as QueueUser | undefined;
				if (duplicate && duplicate.queue < 0) {
					// A historical duplicate must not bypass a held action.
					cursor.delete();
					cursor.continue();
					return;
				}
				if (duplicate) store.delete(otherKey);
				reserve();
			};
		};
	});
}

export function BeginQueuedAction(token: string): Promise<number | null> {
	return updateQueue((store, control, done) => {
		const now = Date.now();
		const active = control.active;
		if (!active || active.token !== token || active.expiresAt <= now || (control.notBefore ?? 0) > now) {
			done(null);
			return;
		}
		const request = store.get(active.key);
		request.onsuccess = () => {
			const row = request.result as QueueUser | undefined;
			if (!row) {
				delete control.active;
				store.put(control);
				done(null);
				return;
			}
			if (row.queue <= 0) {
				done(null);
				return;
			}

			// Commit the fact that this request may reach X before sending it.
			row.queue = -row.queue;
			row.deliveryToken = token;
			store.put(row);
			const sendBy = now + DispatchWindowMs;
			active.expiresAt = now + DispatchLeaseMs;
			control.notBefore = sendBy + DefaultPacing.perBlockMinMs;
			store.put(control);
			done(sendBy);
		};
	});
}

function recordQueuedOutcome(tx: IDBTransaction, store: IDBObjectStore, row: QueueUser, state: number) {
	tx.objectStore(historyDbStore).put({
		...queueAccount(row),
		state,
		time: new Date(),
	} satisfies BlockedUser);
	store.delete(row.user_id);
}

function releaseQueuedRow(store: IDBObjectStore, row: QueueUser) {
	row.queue = -row.queue;
	delete row.deliveryToken;
	store.put(row);
}

export function FinishQueuedAction(token: string, outcome: QueueOutcome, userId?: string): Promise<boolean> {
	if (outcome.kind === 'record' && outcome.state !== HistoryStateBlocked && outcome.state !== HistoryStateGone) {
		return Promise.resolve(false);
	}
	return updateQueue((store, control, done, tx) => {
		const active = control.active;
		const retryAt = outcome.kind === 'release' && Number.isFinite(outcome.retryAt) ? outcome.retryAt : undefined;
		if (!active || active.token !== token) {
			if ((outcome.kind !== 'record' && outcome.kind !== 'release') || typeof userId !== 'string') {
				done(false);
				return;
			}
			// Late confirmed outcomes can settle their own held row.
			// An explicit retry clears the old token.
			const lookup = (keys: Array<string | number>) => {
				const [key, ...remaining] = keys;
				const request = store.get(key);
				request.onsuccess = () => {
					const row = request.result as QueueUser | undefined;
					if (row && row.queue < 0 && row.deliveryToken === token) {
						if (outcome.kind === 'record') {
							recordQueuedOutcome(tx, store, row, outcome.state);
						} else {
							releaseQueuedRow(store, row);
							if (retryAt !== undefined) {
								control.notBefore = Math.max(control.notBefore ?? 0, retryAt);
								store.put(control);
							}
						}
						done(true);
					} else if (remaining.length) {
						lookup(remaining);
					} else {
						done(false);
					}
				};
			};
			lookup(queueKeys(userId));
			return;
		}
		const request = store.get(active.key);
		request.onsuccess = () => {
			const row = request.result as QueueUser | undefined;
			const sent = row && row.queue < 0;
			if (!row || (sent ? outcome.kind === 'discard' : outcome.kind === 'record' || outcome.kind === 'hold')) {
				done(false);
				return;
			}

			switch (outcome.kind) {
				case 'record':
					recordQueuedOutcome(tx, store, row, outcome.state);
					break;
				case 'discard':
					store.delete(active.key);
					break;
				case 'release':
					if (sent) releaseQueuedRow(store, row);
					if (retryAt !== undefined) {
						control.notBefore = Math.max(control.notBefore ?? 0, retryAt);
					}
					break;
				case 'hold':
					break;
				default:
					done(false);
					return;
			}

			delete control.active;
			store.put(control);
			done(true);
		};
	}, outcome.kind === 'record');
}

// Older versions wrote numeric account keys. Accept either representation.
function queueKeys(userId: string): Array<string | number> {
	const numeric = Number(userId);
	return Number.isFinite(numeric) && String(numeric) === userId ? [userId, numeric] : [userId];
}

export function RemoveUsersFromQueue(userIds: string[]): Promise<boolean> {
	if (userIds.length === 0) {
		return Promise.resolve(true);
	}

	return updateQueue((store, control, done) => {
		const active = control.active;
		const keys = userIds.flatMap(queueKeys);
		if (!active || active.expiresAt <= Date.now() || !keys.includes(active.key)) {
			for (const key of keys) store.delete(key);
			done(true);
			return;
		}

		const request = store.get(active.key);
		request.onsuccess = () => {
			const row = request.result as QueueUser | undefined;
			const sending = row !== undefined && row.queue < 0;
			for (const key of keys) {
				if (!sending || key !== active.key) store.delete(key);
			}
			done(!sending);
		};
	});
}

export function RetryHeldQueueUser(userId: string): Promise<boolean> {
	return updateQueue((store, control, done) => {
		const keys = queueKeys(userId);
		const active = control.active;
		if (active && keys.includes(active.key) && active.expiresAt > Date.now()) {
			done(false);
			return;
		}

		const restore = (key: string | number, remaining: Array<string | number>) => {
			const request = store.get(key);
			request.onsuccess = () => {
				const row = request.result as QueueUser | undefined;
				if (row && row.queue < 0) {
					releaseQueuedRow(store, row);
					if (active && key === active.key) {
						delete control.active;
						store.put(control);
					}
					done(true);
				} else if (remaining.length) {
					restore(remaining[0], remaining.slice(1));
				} else {
					done(false);
				}
			};
		};
		restore(keys[0], keys.slice(1));
	});
}

export function WholeHistory(): Promise<BlockedUser[]> {
	return ConnectDb().then(
		hdb =>
			new Promise<BlockedUser[]>((resolve, reject) => {
				const transaction = hdb.transaction([historyDbStore], 'readonly');
				transaction.onabort = transaction.onerror = reject;
				const req = transaction.objectStore(historyDbStore).getAll();
				req.onerror = reject;
				req.onsuccess = () => resolve(req.result as BlockedUser[]);
			}),
	);
}

export function WholeQueue(): Promise<QueuedAccount[]> {
	return ConnectDb()
		.then(qdb => {
			return new Promise<QueuedAccount[]>((resolve, reject) => {
				const transaction = qdb.transaction([queueDbStore], 'readonly');
				transaction.onabort = transaction.onerror = reject;
				const store = transaction.objectStore(queueDbStore);
				const control = store.get(QueueControlKey);
				const index = store.index('queue');
				const req = index.getAll(undefined, 10000);

				req.onerror = reject;
				req.onsuccess = () => {
					const active = (control.result as QueueControl | undefined)?.active;
					resolve((req.result as QueueUser[]).map(row => {
						const account: QueuedAccount = queueAccount(row);
						if (row.queue < 0) {
							account.delivery = active?.key === row.user_id && active.expiresAt > Date.now()
								? 'sending' : 'needs-review';
						}
						return account;
					}));
				};
			});
		})
		.catch(() => api.storage.local.get({ BlockQueue: [] }).then(items => items?.BlockQueue ?? []));
}

export function QueueLength(): Promise<number> {
	return ConnectDb()
		.then(qdb => {
			return new Promise<number>((resolve, reject) => {
				const transaction = qdb.transaction([queueDbStore], 'readonly');
				transaction.onabort = transaction.onerror = reject;
				const store = transaction.objectStore(queueDbStore);
				const req = store.index('queue').count();

				req.onerror = reject;
				req.onsuccess = () => {
					const users = req.result as number;
					resolve(users);
				};
			});
		})
		.catch(() =>
			api.storage.local.get({ BlockQueue: [] }).then(items => items?.BlockQueue?.length ?? 0),
		);
}
