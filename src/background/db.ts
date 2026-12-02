import {
	api,
	logstr,
	EventKey,
	LegacyVerifiedUrl,
	MessageEvent,
	ErrorEvent,
	HistoryStateBlocked,
	HistoryStateUnblocked,
} from '../constants';
import { commafy, QueueId } from '../utilities';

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
	user_id: string;
	user: { name: string; screen_name: string };
	reason: number;
	external_reason?: string;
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
	const user = QueueRecord(blockUser);

	// @ts-ignore  // typescript is wrong here, this cannot return idb due to final throw
	return new Promise<void>((resolve, reject) => {
		const transaction = db.transaction([queueDbStore], 'readwrite');
		transaction.onabort = transaction.onerror = reject;

		const store = transaction.objectStore(queueDbStore);
		store.add(user);
		transaction.oncomplete = () => resolve();
		transaction.commit();
	}).catch(e => {
		if (e?.target?.error?.name !== 'ConstraintError') {
			// attempt to reconnect to the db
			return ConnectDb().finally(() => {
				throw e; // re-throw error to retry
			});
		}
	});
}

export function RemoveUsersFromQueue(userIds: string[]): Promise<void> {
	if (userIds.length === 0) {
		return Promise.resolve();
	}

	return ConnectDb().then(
		qdb =>
			new Promise<void>((resolve, reject) => {
				const transaction = qdb.transaction([queueDbStore], 'readwrite');
				transaction.onabort = transaction.onerror = reject;
				transaction.oncomplete = () => resolve();

				const store = transaction.objectStore(queueDbStore);
				for (const userId of userIds) {
					store.delete(userId);
				}
				transaction.commit();
			}),
	);
}

export async function PopUserFromQueue(): Promise<BlockUser | null> {
	const database = await ConnectDb();
	const result = await new Promise<QueueUser | undefined>((resolve, reject) => {
		const transaction = database.transaction([queueDbStore], 'readwrite');
		let user: QueueUser | undefined;
		transaction.oncomplete = () => resolve(user);
		transaction.onabort = () => reject(transaction.error ?? new Error('Queue transaction aborted'));
		const store = transaction.objectStore(queueDbStore);
		const index = store.index('queue');
		const request = index.get(IDBKeyRange.bound(Number.MIN_VALUE, Number.MAX_VALUE));
		request.onsuccess = () => {
			user = request.result as QueueUser | undefined;
			if (user) {
				store.delete(user.user_id);
			}
		};
	});

	if (!result) {
		return null;
	}

	const user: BlockUser = {
		user_id: String(result.user_id),
		user: { name: result.user.name, screen_name: result.user.screen_name },
		reason: result.reason,
	};
	if (result.external_reason) {
		user.external_reason = result.external_reason;
	}
	return user;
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

export function WholeQueue(): Promise<BlockUser[]> {
	return ConnectDb()
		.then(qdb => {
			return new Promise<BlockUser[]>((resolve, reject) => {
				const transaction = qdb.transaction([queueDbStore], 'readonly');
				transaction.onabort = transaction.onerror = reject;
				const store = transaction.objectStore(queueDbStore);
				const index = store.index('queue');
				const req = index.getAll(
					IDBKeyRange.bound(Number.MIN_VALUE, Number.MAX_VALUE),
					10000,
				);

				req.onerror = reject;
				req.onsuccess = () => {
					const users = req.result as BlockUser[];
					resolve(users);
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
				const req = store.count();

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
