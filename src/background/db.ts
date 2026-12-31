import { accountKeys } from '../models/account';
import type { QueueSnapshot, WaitReason } from '../models/queue_status';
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
import { BlockPacing, DefaultActionPacing, DefaultPacing, type PaceState } from '../models/pacing';
import { hasStartupConsent, StartupConsentDefaults } from '../models/startup_consent';
import { recentUnavailableIds } from '../models/mxga';
import type { QueueImportResult } from '../models/import_lists';

const expectedVerifiedUsersCount = 407520;
const legacyDbName = 'legacy-verified-users';
const legacyDbStore = 'verified_users';
const legacyDbVersion = 1;
const legacyCsvHeader = 'Twitter ID, Screen name, Followers';

interface LegacyVerifiedUser {
	user_id: string;
	handle: string;
}

let legacyDbReady: Promise<IDBDatabase> | undefined;
let legacyLoadGeneration = 0;

function OpenLegacyDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(legacyDbName, legacyDbVersion);
		let blocked = false;
		request.onerror = () => reject(request.error ?? new Error('Unable to open the legacy verified database'));
		request.onblocked = () => {
			blocked = true;
			reject(new Error('The legacy verified database upgrade is blocked'));
		};
		request.onupgradeneeded = () => {
			if (!request.result.objectStoreNames.contains(legacyDbStore)) {
				request.result.createObjectStore(legacyDbStore, { keyPath: 'user_id' });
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

function reportLegacyDbStatus(
	message: string,
	type = MessageEvent,
	messageKey?: string,
	messageParams?: Record<string, string | number>,
): void {
	const log = type === ErrorEvent ? console.error : console.log;
	log(logstr, message);
	const payload: Record<string, unknown> = { type, message };
	if (messageKey) payload.messageKey = messageKey;
	if (messageParams) payload.messageParams = messageParams;
	void api.storage.local.set({ [EventKey]: payload }).catch(error => {
		console.error(logstr, 'could not report the legacy verified database status', error);
	});
}

async function EnsureLegacySnapshot(database: IDBDatabase, generation: number): Promise<void> {
	const count = await new Promise<number>((resolve, reject) => {
		const request = database.transaction(legacyDbStore).objectStore(legacyDbStore).count();
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('Unable to count legacy verified users'));
	});
	if (count === expectedVerifiedUsersCount) {
		console.log(logstr, 'loaded', count, 'legacy verified users');
		return;
	}
	if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults)) || generation !== legacyLoadGeneration) {
		throw new Error('Startup disclosure acceptance is required');
	}

	reportLegacyDbStatus(
		'Downloading the legacy verified users database. This may take a few minutes.',
		MessageEvent,
		'toast.legacyDbDownloading',
	);
	const response = await fetch(LegacyVerifiedUrl, { credentials: 'omit', referrerPolicy: 'no-referrer' });
	if (!response.ok) {
		throw new Error(`Legacy verified user list returned HTTP ${response.status}`);
	}
	const [header, ...rows] = (await response.text()).split(/\r?\n/);
	if (header !== legacyCsvHeader || rows.length !== expectedVerifiedUsersCount) {
		throw new Error('The legacy verified user list did not match the pinned snapshot format and row count');
	}
	if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults)) || generation !== legacyLoadGeneration) {
		throw new Error('Legacy verification was reset');
	}

	await new Promise<void>((resolve, reject) => {
		const transaction = database.transaction(legacyDbStore, 'readwrite');
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error ?? new Error('Legacy verified import was interrupted'));
		const store = transaction.objectStore(legacyDbStore);
		store.clear();
		try {
			for (const row of rows) {
				const [user_id, handle] = row.split(',');
				if (!/^\d+$/.test(user_id) || !handle) {
					throw new Error('The legacy verified user list contains an invalid account row');
				}
				store.add({ user_id, handle } satisfies LegacyVerifiedUser);
			}
		} catch (error) {
			transaction.abort();
			reject(error);
		}
	});
	if (generation === legacyLoadGeneration) {
		reportLegacyDbStatus(
			`Loaded ${commafy(rows.length)} legacy verified users.`,
			MessageEvent,
			'toast.legacyDbLoaded',
			{ count: commafy(rows.length) },
		);
	}
}

function ConnectLegacyDb(): Promise<IDBDatabase> {
	if (!legacyDbReady) {
		const generation = legacyLoadGeneration;
		const clearConnection = () => {
			if (legacyDbReady === connection) {
				legacyDbReady = undefined;
			}
		};
		const connection = OpenLegacyDb().then(async database => {
			database.onclose = clearConnection;
			database.onversionchange = () => {
				database.close();
				clearConnection();
			};
			try {
				await EnsureLegacySnapshot(database, generation);
				return database;
			} catch (error) {
				database.close();
				throw error;
			}
		}).catch(error => {
			clearConnection();
			if (generation === legacyLoadGeneration) {
				reportLegacyDbStatus(
					'The legacy verified user list is unavailable. Legacy verification checks are paused.',
					ErrorEvent,
					'toast.legacyDbUnavailable',
				);
			}
			throw error;
		});
		legacyDbReady = connection;
	}
	return legacyDbReady;
}

export async function PopulateVerifiedDb(): Promise<void> {
	if ((await api.storage.sync.get({ skipVerified: true })).skipVerified &&
		hasStartupConsent(await api.storage.local.get(StartupConsentDefaults))) {
		await ConnectLegacyDb();
	}
}

export async function CheckDbIsUserLegacyVerified(user_id: string, handle: string): Promise<boolean> {
	if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults))) {
		throw new Error('Startup disclosure acceptance is required');
	}
	const database = await ConnectLegacyDb();
	return new Promise<boolean>((resolve, reject) => {
		const request = database.transaction(legacyDbStore).objectStore(legacyDbStore).get(user_id);
		request.onerror = () => reject(request.error ?? new Error('Legacy verification lookup failed'));
		request.onsuccess = () => {
			const user = request.result as LegacyVerifiedUser | undefined;
			resolve(user_id === user?.user_id && handle === user.handle);
		};
	});
}

const dbName = 'blue-blocker-db';
const legacyQueueLock = dbName + ':legacy-queue';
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
	discardOnRelease?: boolean;
}

type LegacyQueueUser = Omit<BlockUser, 'user_id'> & {
	user_id: string | number;
	user: BlockUser['user'] & { legacy?: QueueUser['user'] };
};

const connections = new Map<string, Promise<IDBDatabase>>();

function OpenDb(scope = ""): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(scope ? dbName + ":" + scope : dbName, dbVersion);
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

function QueueRecord(blockUser: BlockUser, order = QueueId()): QueueUser {
	const { user } = blockUser;
	const record: QueueUser = {
		user_id: blockUser.user_id,
		user: { name: user.name, screen_name: user.screen_name },
		reason: blockUser.reason,
		queue: order,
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
	await navigator.locks.request(legacyQueueLock, async () => {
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
			records.push(QueueRecord({ ...item, user_id: userId, user }));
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

export async function retainCooldown(deadline: number, reason: WaitReason | undefined) {
	if (!Number.isFinite(deadline) || deadline <= Date.now()) return;
	await updateQueue<void>('', (store, control, done) => {
		if (deadline > (control.notBefore ?? 0)) {
			store.put({ ...control, notBefore: deadline, waitReason: reason });
		}
		done();
	});
}

async function restoreCooldown(database: IDBDatabase) {
	const prior = await readQueueStatus();
	if (prior.deadline <= Date.now()) return;
	await new Promise<void>((resolve, reject) => {
		const tx = database.transaction(queueDbStore, 'readwrite');
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error);
		const store = tx.objectStore(queueDbStore);
		const read = store.get(QueueControlKey);
		read.onsuccess = () => {
			if (prior.deadline > (read.result?.notBefore ?? 0)) {
				store.put({ ...read.result, user_id: QueueControlKey, notBefore: prior.deadline, waitReason: prior.reason });
			}
		};
	});
}

export function ConnectDb(scope = ''): Promise<IDBDatabase> {
	const cached = connections.get(scope);
	if (!cached) {
		const clearConnection = () => {
			if (connections.get(scope) === connection) {
				connections.delete(scope);
			}
		};

		const connection = OpenDb(scope).then(async database => {
			database.onclose = clearConnection;
			database.onversionchange = () => {
				database.close();
				clearConnection();
			};
			try {
				if (!scope) await MigrateLegacyQueue(database);
				else await restoreCooldown(database);
				return database;
			} catch (error) {
				database.close();
				throw error;
			}
		}).catch(error => {
			clearConnection();
			throw error;
		});
		connections.set(scope, connection);
		return connection;
	}

	return cached;
}

export async function AddUserToHistory(user: BlockedUser, scope = ''): Promise<void> {
	const db = await ConnectDb(scope);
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
		ConnectDb(scope).finally(() => {
			throw e; // re-throw error to retry
		}),
	);
}

export function RemoveUserFromHistory(userId: string, action?: HistoryAction, scope = ''): Promise<void> {
	return changeHistory(scope, store => {
		const request = store.get(userId);
		request.onsuccess = () => {
			const user = request.result as BlockedUser | undefined;
			if (user?.state !== HistoryStateBlocked || (user.action && user.action !== action)) return;
			store.put({ ...user, state: HistoryStateUnblocked, time: new Date() });
		};
	});
}

export async function AddUserToQueue(blockUser: BlockUser, scope = ''): Promise<void> {
	const db = await ConnectDb(scope);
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
			return ConnectDb(scope).finally(() => {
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
	action?: HistoryAction;
	key: string | number;
	token: string;
	expiresAt: number;
}

interface QueueControl {
	user_id: string[];
	active?: QueueReservation;
	notBefore?: number;
	waitReason?: WaitReason;
	confirmedCount?: number;
	pace?: PaceState;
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
	scope: string,
	update: (store: IDBObjectStore, control: QueueControl, done: (result: T) => void, tx: IDBTransaction) => void,
	includeHistory = false,
): Promise<T> {
	return ConnectDb(scope).then(database => new Promise<T>((resolve, reject) => {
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

export function AddImportedUsersToQueue(
	users: BlockUser[],
	safelisted: ReadonlySet<string>,
	fromMxga: boolean,
	scope = '',
): Promise<QueueImportResult> {
	return updateQueue(scope, (queue, _control, done, tx) => {
		const result = { added: 0, safelisted: 0, unavailable: 0, duplicates: 0 };
		done(result);
		const enqueue = (unavailable: ReadonlySet<string>, tailOrder?: number) => {
			const seen = new Set<string>();
			const anchor = tailOrder ?? QueueId();
			// Keep consecutive accounts close together while giving each a distinct index key.
			const orderStep = Math.max(1 / (users.length + 1), Math.abs(anchor) * Number.EPSILON);
			let nextOrder = tailOrder === undefined ? anchor : anchor + orderStep;
			for (const user of users) {
				if (safelisted.has(user.user_id)) {
					result.safelisted++;
				} else if (unavailable.has(user.user_id)) {
					result.unavailable++;
				} else if (seen.has(user.user_id)) {
					result.duplicates++;
				} else {
					seen.add(user.user_id);
					const order = nextOrder;
					nextOrder += orderStep;
					const keys = queueKeys(user.user_id);
					let pending = keys.length;
					let exists = false;
					for (const key of keys) {
						const lookup = queue.getKey(key);
						lookup.onsuccess = () => {
							exists ||= lookup.result !== undefined;
							if (--pending !== 0) return;
							if (exists) {
								result.duplicates++;
							} else {
								queue.add(QueueRecord(user, order));
								result.added++;
							}
						};
					}
				}
			}
		};

		if (!fromMxga) {
			enqueue(new Set());
			return;
		}
		const history = tx.objectStore(historyDbStore).getAll();
		history.onsuccess = () => {
			const unavailable = recentUnavailableIds(history.result, HistoryStateGone);
			// Read the last pending key in the same transaction that adds the batch.
			const tail = queue.index('queue').openKeyCursor(ReadyQueueRange, 'prev');
			tail.onsuccess = () => enqueue(unavailable, tail.result?.key as number | undefined);
		};
	}, fromMxga);
}

export async function ClaimUserFromQueue(scope = ''): Promise<QueueClaim> {
	if (scope) await restoreCooldown(await ConnectDb(scope));
	return updateQueue(scope, (store, control, done) => {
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

export function BeginQueuedAction(token: string, action?: HistoryAction, scope = ''): Promise<number | null> {
	return updateQueue(scope, (store, control, done) => {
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
			if (action === 'mute' || action === 'block') active.action = action;
			control.waitReason = 'gap';
			control.notBefore = sendBy + DefaultPacing.perBlockMinMs;
			store.put(control);
			done(sendBy);
		};
	});
}

export function ReadConfirmedQueueCount(scope = ''): Promise<number> {
	return updateQueue(scope, (_store, control, done) => done(control.confirmedCount ?? 0));
}

function recordQueuedOutcome(
	tx: IDBTransaction, store: IDBObjectStore, control: QueueControl, row: QueueUser,
	{ state, action }: Extract<QueueOutcome, { kind: 'record' }>,
	preference: unknown,
) {
	tx.objectStore(historyDbStore).put({
		...queueAccount(row),
		state,
		...(state === HistoryStateBlocked && (action === 'mute' || action === 'block') ? { action } : {}),
		time: new Date(),
	} satisfies BlockedUser);
	store.delete(row.user_id);
	if (state === HistoryStateBlocked) {
		control.confirmedCount = (control.confirmedCount ?? 0) + 1;
		const { delay, state: pace, reason } = new BlockPacing().afterSuccess(control.pace, preference);
		control.pace = pace;
		const deadline = Date.now() + delay;
		if (deadline > (control.notBefore ?? 0)) {
			control.notBefore = deadline;
			control.waitReason = reason;
		}
	}
}

function releaseQueuedRow(store: IDBObjectStore, row: QueueUser) {
	row.queue = -row.queue;
	delete row.deliveryToken;
	delete row.discardOnRelease;
	store.put(row);
}

function releaseDispatchedRow(store: IDBObjectStore, row: QueueUser) {
	if (row.discardOnRelease) store.delete(row.user_id);
	else releaseQueuedRow(store, row);
}

export async function FinishQueuedAction(token: string, outcome: QueueOutcome, userId?: string, scope = ''): Promise<boolean> {
	if (outcome.kind === 'record' && outcome.state !== HistoryStateBlocked && outcome.state !== HistoryStateGone) {
		return false;
	}
	let preference: unknown = DefaultActionPacing;
	if (outcome.kind === 'record' && outcome.state === HistoryStateBlocked) {
		try {
			preference = (await api.storage.sync.get({ actionPacing: DefaultActionPacing })).actionPacing;
		} catch (error) {
			console.error(logstr, 'could not load action pacing, using randomized pacing', error);
		}
	}
	return updateQueue(scope, (store, control, done, tx) => {
		const active = control.active;
		const retryAt = (outcome.kind === 'release' || outcome.kind === 'hold') && Number.isFinite(outcome.retryAt)
			? outcome.retryAt : undefined;
		const applyRetry = () => {
			if (retryAt === undefined || retryAt <= (control.notBefore ?? 0)) return;
			control.notBefore = retryAt;
			control.waitReason = outcome.kind === 'release' ? 'rate' : 'interrupted';
		};
		if (!active || active.token !== token) {
			const lateHold = outcome.kind === 'hold' && retryAt !== undefined;
			if ((outcome.kind !== 'record' && outcome.kind !== 'release' && !lateHold) || typeof userId !== 'string') {
				done(false);
				return;
			}
			// A late result can affect the queue only while its held row still owns the token.
			const lookup = (keys: Array<string | number>) => {
				const [key, ...remaining] = keys;
				const request = store.get(key);
				request.onsuccess = () => {
					const row = request.result as QueueUser | undefined;
					if (row && row.queue < 0 && row.deliveryToken === token) {
						if (outcome.kind === 'record') {
							recordQueuedOutcome(tx, store, control, row, outcome, preference);
						} else if (outcome.kind === 'release') {
							releaseDispatchedRow(store, row);
						}
						applyRetry();
						if (outcome.kind === 'record' || retryAt !== undefined) store.put(control);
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
					recordQueuedOutcome(tx, store, control, row, outcome, preference);
					break;
				case 'discard':
					store.delete(active.key);
					break;
				case 'release':
					if (sent) releaseDispatchedRow(store, row);
					break;
				case 'hold':
					break;
				default:
					done(false);
					return;
			}

			applyRetry();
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

export function RemoveUsersFromQueue(userIds: string[], scope = ''): Promise<boolean> {
	if (userIds.length === 0) {
		return Promise.resolve(true);
	}

	return updateQueue(scope, (store, control, done) => {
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

export function ClearQueue(scope = ''): Promise<{ inProgress: boolean }> {
	return updateQueue(scope, (store, control, done) => {
		const clear = (sending?: QueueUser) => {
			store.clear();
			if (sending) {
				// Retain the correlation for History without allowing an automatic retry.
				sending.discardOnRelease = true;
				store.put(sending);
			} else {
				delete control.active;
			}
			store.put(control);
			done({ inProgress: sending !== undefined });
		};

		const active = control.active;
		if (!active || active.expiresAt <= Date.now()) {
			clear();
			return;
		}
		const request = store.get(active.key);
		request.onsuccess = () => {
			const row = request.result as QueueUser | undefined;
			clear(row && row.queue < 0 ? row : undefined);
		};
	});
}

export function RetryHeldQueueUser(userId: string, scope = ''): Promise<boolean> {
	return updateQueue(scope, (store, control, done) => {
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

const historyRetentionMs = 30 * 24 * 60 * 60 * 1000;

async function changeHistory(scope: string, update: (store: IDBObjectStore) => void): Promise<void> {
	const db = await ConnectDb(scope);
	return new Promise<void>((resolve, reject) => {
		const transaction = db.transaction(historyDbStore, 'readwrite');
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error ?? new Error('History update was interrupted'));
		update(transaction.objectStore(historyDbStore));
	});
}

async function clearLegacyHistoryEvent(): Promise<void> {
	const items = await api.storage.local.get({ [EventKey]: null });
	if (items[EventKey]?.type === 'UserBlockedEvent') await api.storage.local.remove(EventKey);
}

export async function ClearHistory(scope = ''): Promise<void> {
	await changeHistory(scope, store => { store.clear(); });
	await clearLegacyHistoryEvent();
}

export async function ClearLocalData(): Promise<void> {
	legacyLoadGeneration++;
	const previous = legacyDbReady;
	legacyDbReady = undefined;
	void previous?.then(database => database.close(), () => undefined);
	const legacyDatabase = await OpenLegacyDb();
	try {
		await new Promise<void>((resolve, reject) => {
			const transaction = legacyDatabase.transaction(legacyDbStore, 'readwrite');
			transaction.oncomplete = () => resolve();
			transaction.onabort = () => reject(transaction.error ?? new Error('Legacy list reset was interrupted'));
			transaction.objectStore(legacyDbStore).clear();
		});
	} finally {
		legacyDatabase.close();
	}

	for (const key of await accountKeys()) {
		// Preserve only anonymous pacing metadata across withdrawal, even if
		// clearing a later database fails and the user has to retry.
		const snapshot = await readQueueStatus(key);
		await retainCooldown(snapshot.deadline, snapshot.reason);
		const db = await ConnectDb(key);
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction([queueDbStore, historyDbStore], 'readwrite', { durability: 'strict' });
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error);
			tx.objectStore(queueDbStore).clear();
			tx.objectStore(historyDbStore).clear();
		});
		db.close();
		connections.delete(key);
		await new Promise<void>(resolve => {
			const deletion = indexedDB.deleteDatabase(dbName + ':' + key);
			deletion.onsuccess = deletion.onerror = deletion.onblocked = () => resolve();
		});
	}
	const database = await OpenDb();
	try {
		await navigator.locks.request(legacyQueueLock, async () => {
			await new Promise<void>((resolve, reject) => {
				const transaction = database.transaction([queueDbStore, historyDbStore], 'readwrite', { durability: 'strict' });
				transaction.oncomplete = () => resolve();
				transaction.onabort = () => reject(transaction.error ?? new Error('Local data reset was interrupted'));
				const queue = transaction.objectStore(queueDbStore);
				const control = queue.get(QueueControlKey);
				control.onsuccess = () => {
					queue.clear();
					const notBefore = (control.result as QueueControl | undefined)?.notBefore ?? 0;
					if (notBefore > Date.now()) queue.put({ user_id: QueueControlKey, notBefore, waitReason: control.result?.waitReason } satisfies QueueControl);
				};
				transaction.objectStore(historyDbStore).clear();
			});
			await api.storage.local.clear();
		});
	} finally {
		database.close();
	}
}

export async function PruneHistory(now = Date.now(), scope = ''): Promise<void> {
	const cutoff = now - historyRetentionMs;
	const cutoffDate = new Date(cutoff);
	await changeHistory(scope, store => {
		const index = store.index('time');
		// Shipped data can contain Dates, numbers, or ISO strings from message
		// serialization. IndexedDB sorts those types in separate groups.
		for (const range of [IDBKeyRange.upperBound(cutoffDate), IDBKeyRange.bound('', cutoffDate.toISOString())]) {
			const request = index.openCursor(range);
			request.onsuccess = () => {
				const row = request.result;
				if (!row) return;
				const time = typeof row.key === 'string' ? Date.parse(row.key) : Number(row.key);
				if (time <= cutoff) row.delete();
				row.continue();
			};
		}
	});
	await clearLegacyHistoryEvent();
}

export async function WholeHistory(scope = ''): Promise<BlockedUser[]> {
	await PruneHistory(Date.now(), scope);
	return ConnectDb(scope).then(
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

export function WholeQueue(scope = ''): Promise<QueuedAccount[]> {
	return ConnectDb(scope)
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
		.catch(error => {
			if (scope) throw error;
			return api.storage.local.get({ BlockQueue: [] }).then(items => items?.BlockQueue ?? []);
		});
}

export async function QueuedAccountIds(scope = ''): Promise<Set<string>> {
	const db = await ConnectDb(scope);
	return new Promise((resolve, reject) => {
		const transaction = db.transaction([queueDbStore], 'readonly');
		const keys = transaction.objectStore(queueDbStore).index('queue').getAllKeys();
		transaction.onabort = transaction.onerror = () => reject(transaction.error ?? keys.error);
		keys.onsuccess = () => resolve(new Set(keys.result.map(String)));
	});
}

// Read just the control row and index metadata in a single snapshot.
export async function readQueueStatus(scope = ''): Promise<QueueSnapshot> {
	const db = await ConnectDb(scope);
	return new Promise((resolve, reject) => {
		const tx = db.transaction(queueDbStore, 'readonly');
		tx.onabort = tx.onerror = () => reject(tx.error);
		const store = tx.objectStore(queueDbStore);
		const meta = store.get(QueueControlKey);
		const index = store.index('queue');
		const count = index.count();
		const pending = index.getKey(ReadyQueueRange);
		tx.oncomplete = () => {
			const control = meta.result as QueueControl | undefined;
			const active = control?.active;
			resolve({
				count: count.result,
				pending: pending.result !== undefined,
				active: active && active.expiresAt > Date.now() ? active.action ?? 'claim' : undefined,
				deadline: control?.notBefore ?? 0,
				reason: control?.waitReason,
			});
		};
	});
}

export function QueueLength(scope = ''): Promise<number> {
	return ConnectDb(scope)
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
		.catch(error => {
			if (scope) throw error;
			return api.storage.local.get({ BlockQueue: [] }).then(items => items?.BlockQueue?.length ?? 0);
		});
}
