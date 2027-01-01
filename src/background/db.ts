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
import { hasStartupConsent, LocalResetPendingKey, StartupConsentDefaults } from '../models/startup_consent';
import {
	computeTurnOffCooldown,
	isUnsafePacingAuthorized,
	normalizeUnsafePacing,
	UnsafePacingKey,
	UnsafePacingThreshold,
	UnsafePacingWarningVersion,
	type UnsafeDisableReason,
	type UnsafePacingState,
} from '../models/unsafe_pacing';
import {
	alreadyHandledIds,
	detectHandleConflicts,
	normalizeHandle,
	normalizeXUserId,
	recentUnavailableIds,
	type MxgaHandleConflict,
} from '../models/mxga';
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
	unpacedDeferred?: boolean;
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
	unpaced?: boolean;
}

interface QueueControl {
	user_id: string[];
	active?: QueueReservation;
	notBefore?: number;
	waitReason?: WaitReason;
	confirmedCount?: number;
	pace?: PaceState;
	minAuthorizedRevision?: number;
	owedPause?: 'rest' | 'cap';
}

export interface QueueControlMeta {
	minAuthorizedRevision: number;
	owedPause?: 'rest' | 'cap';
	eligibleCount: number;
}

interface LocalUnpacedSnapshot {
	consentValid: boolean;
	resetPending: boolean;
	activeSession: string | null;
	grant: UnsafePacingState | null;
}

interface TurnOffInvalidation {
	revision: number;
	reason: UnsafeDisableReason;
	action: HistoryAction;
	session: string;
}

async function readLocalUnpacedSnapshot(scope: string): Promise<LocalUnpacedSnapshot> {
	try {
		const data = await api.storage.local.get({
			...StartupConsentDefaults,
			[LocalResetPendingKey]: false,
			activeAccount: null,
			[UnsafePacingKey]: null,
		});
		const consentValid = hasStartupConsent(data);
		const resetPending = data[LocalResetPendingKey] === true;
		const activeAccount = data.activeAccount as { key?: string; session?: string } | null;
		const scopeMatches = !scope || activeAccount?.key === scope;
		const activeSession = scopeMatches && typeof activeAccount?.session === 'string' && activeAccount.session
			? activeAccount.session
			: null;
		const grant = normalizeUnsafePacing(data[UnsafePacingKey]);
		return { consentValid, resetPending, activeSession, grant };
	} catch {
		return { consentValid: false, resetPending: true, activeSession: null, grant: null };
	}
}

function isUnpacedAuthorizedForControl(
	snapshot: LocalUnpacedSnapshot,
	control: QueueControl,
): snapshot is LocalUnpacedSnapshot & { grant: UnsafePacingState & { enabled: true }; activeSession: string } {
	return isUnsafePacingAuthorized(snapshot.grant, {
		consentValid: snapshot.consentValid,
		resetPending: snapshot.resetPending,
		activeSession: snapshot.activeSession,
		minAuthorizedRevision: control.minAuthorizedRevision ?? 0,
	});
}

function applyTurnOffInTx(
	store: IDBObjectStore,
	control: QueueControl,
	reason: UnsafeDisableReason,
	now: number,
	snapshot: LocalUnpacedSnapshot,
	scheduleCooldown: boolean,
): TurnOffInvalidation {
	const nextRev = Math.max((control.minAuthorizedRevision ?? 0) + 1, (snapshot.grant?.revision ?? 0) + 1);
	control.minAuthorizedRevision = nextRev;
	if (scheduleCooldown) {
		const { delayMs, reason: waitReason } = computeTurnOffCooldown(control.owedPause);
		delete control.owedPause;
		const cooldownAt = now + delayMs;
		if (cooldownAt > (control.notBefore ?? 0)) {
			control.notBefore = cooldownAt;
			control.waitReason = waitReason;
		}
	}
	store.put(control);
	return {
		revision: nextRev,
		reason,
		action: snapshot.grant?.action ?? 'mute',
		session: snapshot.grant?.session ?? snapshot.activeSession ?? '',
	};
}

async function mirrorDisableUnsafePacing(invalidation: TurnOffInvalidation | undefined): Promise<void> {
	if (!invalidation || !invalidation.session) return;
	try {
		const current = normalizeUnsafePacing(
			(await api.storage.local.get({ [UnsafePacingKey]: null }))[UnsafePacingKey],
		);
		if (current && current.revision > invalidation.revision && current.session === invalidation.session) {
			return;
		}
		const disabled: UnsafePacingState = {
			enabled: false,
			action: current?.action ?? invalidation.action,
			acknowledgedVersion: current?.acknowledgedVersion ?? UnsafePacingWarningVersion,
			session: invalidation.session,
			revision: invalidation.revision,
			lastAutoDisabledReason: invalidation.reason,
		};
		await api.storage.local.set({ [UnsafePacingKey]: disabled });
	} catch (error) {
		console.error(logstr, 'could not mirror disabled no-delay state to local storage', error);
	}
}

function countEligibleRows(rawRows: unknown[]): number {
	return rawRows
		.filter(isQueueRow)
		.filter(row => row.queue > 0 && !row.discardOnRelease && !row.unpacedDeferred).length;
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

export interface QueuePurgeOptions {
	safelisted: ReadonlySet<string>;
	targetAction: HistoryAction;
	now?: number;
}

export interface QueuePurgeResult {
	purged: number;
	duplicates: number;
	safelisted: number;
	unavailable: number;
	alreadyHandled: number;
	heldConflicts: number;
	conflictingHandles: MxgaHandleConflict[];
	eligibleRemaining: number;
}

export interface QueueImportOptions {
	limit?: number;
	targetAction?: HistoryAction;
	now?: number;
}

function isQueueRow(value: unknown): value is QueueUser {
	return typeof value === 'object' && value !== null && !Array.isArray((value as QueueUser).user_id);
}

function canonicalQueueId(row: QueueUser): string {
	return normalizeXUserId(row.user_id) ?? String(row.user_id);
}

function purgeQueueInTx(
	store: IDBObjectStore,
	control: QueueControl,
	rawRows: unknown[],
	historyRows: BlockedUser[],
	options: QueuePurgeOptions,
): {
	result: QueuePurgeResult;
	surviving: QueueUser[];
	allPresentIds: Set<string>;
	unavailable: Set<string>;
	alreadyHandled: Set<string>;
} {
	const now = options.now ?? Date.now();
	const unavailable = recentUnavailableIds(historyRows, HistoryStateGone, now);
	const alreadyHandled = alreadyHandledIds(
		historyRows,
		options.targetAction,
		HistoryStateBlocked,
		HistoryStateUnblocked,
	);
	const activeKey = control.active && control.active.expiresAt > now ? control.active.key : undefined;
	const rows = rawRows.filter(isQueueRow);
	const allPresentIds = new Set<string>();
	const groups = new Map<string, QueueUser[]>();
	for (const row of rows) {
		const id = canonicalQueueId(row);
		let list = groups.get(id);
		if (!list) {
			list = [];
			groups.set(id, list);
		}
		list.push(row);
	}

	const isTokenOwned = (row: QueueUser) =>
		row.user_id === activeKey || row.deliveryToken !== undefined;
	const markOrDelete = (row: QueueUser): boolean => {
		if (isTokenOwned(row)) {
			allPresentIds.add(canonicalQueueId(row));
			if (row.discardOnRelease) return false;
			row.discardOnRelease = true;
			store.put(row);
			return true;
		}
		store.delete(row.user_id);
		return true;
	};

	let purged = 0;
	let duplicates = 0;
	let safelistedCount = 0;
	let unavailableCount = 0;
	let alreadyHandledCount = 0;
	let heldConflicts = 0;

	const deduped: QueueUser[] = [];
	for (const group of groups.values()) {
		if (group.length > 1) {
			group.sort((a, b) => {
				const activeDiff = Number(b.user_id === activeKey) - Number(a.user_id === activeKey);
				if (activeDiff !== 0) return activeDiff;
				const heldDiff = Number(b.queue < 0) - Number(a.queue < 0);
				if (heldDiff !== 0) return heldDiff;
				const tokenDiff = Number(b.deliveryToken !== undefined) - Number(a.deliveryToken !== undefined);
				if (tokenDiff !== 0) return tokenDiff;
				if (a.queue !== b.queue) return a.queue - b.queue;
				return Number(typeof b.user_id === 'string') - Number(typeof a.user_id === 'string');
			});
			for (const loser of group.slice(1)) {
				if (markOrDelete(loser)) {
					duplicates++;
					purged++;
				}
			}
		}
		deduped.push(group[0]);
	}

	const surviving: QueueUser[] = [];
	for (const row of deduped) {
		const id = canonicalQueueId(row);
		if (row.discardOnRelease) {
			allPresentIds.add(id);
			continue;
		}
		if (options.safelisted.has(id)) {
			if (markOrDelete(row)) {
				safelistedCount++;
				purged++;
			}
		} else if (unavailable.has(id)) {
			if (markOrDelete(row)) {
				unavailableCount++;
				purged++;
			}
		} else if (alreadyHandled.has(id)) {
			if (markOrDelete(row)) {
				alreadyHandledCount++;
				purged++;
			}
		} else {
			surviving.push(row);
			allPresentIds.add(id);
		}
	}

	const { conflictingHandles, conflicts } = detectHandleConflicts(
		surviving.map(row => ({ userId: canonicalQueueId(row), handle: row.user?.screen_name ?? '' })),
	);
	let controlChanged = false;
	for (const row of surviving) {
		const handle = normalizeHandle(row.user?.screen_name);
		if (handle && conflictingHandles.has(handle) && row.queue > 0) {
			row.queue = -row.queue;
			store.put(row);
			if (control.active && control.active.key === row.user_id) {
				delete control.active;
				controlChanged = true;
			}
			heldConflicts++;
		}
	}
	if (controlChanged) {
		store.put(control);
	}

	const eligibleRemaining = surviving.filter(
		row => row.queue > 0 && !row.discardOnRelease && !row.unpacedDeferred,
	).length;

	return {
		result: {
			purged,
			duplicates,
			safelisted: safelistedCount,
			unavailable: unavailableCount,
			alreadyHandled: alreadyHandledCount,
			heldConflicts,
			conflictingHandles: conflicts,
			eligibleRemaining,
		},
		surviving,
		allPresentIds,
		unavailable,
		alreadyHandled,
	};
}

export async function PurgeAccountQueue(scope: string, options: QueuePurgeOptions): Promise<QueuePurgeResult> {
	const snapshot = await readLocalUnpacedSnapshot(scope);
	let invalidation: TurnOffInvalidation | undefined;
	const result = await updateQueue<QueuePurgeResult>(scope, (store, control, done, tx) => {
		const queueReq = store.getAll();
		const historyReq = tx.objectStore(historyDbStore).getAll();
		let queueRows: unknown[] | undefined;
		let historyRows: BlockedUser[] | undefined;
		const finish = () => {
			if (queueRows === undefined || historyRows === undefined) return;
			const { result: purgeResult } = purgeQueueInTx(store, control, queueRows, historyRows, options);
			if (
				purgeResult.eligibleRemaining < UnsafePacingThreshold &&
				isUnpacedAuthorizedForControl(snapshot, control)
			) {
				invalidation = applyTurnOffInTx(
					store,
					control,
					'threshold',
					options.now ?? Date.now(),
					snapshot,
					true,
				);
			}
			done(purgeResult);
		};
		queueReq.onsuccess = () => { queueRows = queueReq.result; finish(); };
		historyReq.onsuccess = () => { historyRows = historyReq.result as BlockedUser[]; finish(); };
	}, true);
	await mirrorDisableUnsafePacing(invalidation);
	return result;
}

export interface EnableUnsafePacingResult {
	ok: boolean;
	reason?: 'stale' | 'below-threshold' | 'storage-error';
	revision: number;
	purgeSummary?: QueuePurgeResult;
	grant?: UnsafePacingState;
}

export async function EnableUnsafePacing(
	scope: string,
	options: {
		action: HistoryAction;
		expectedRevision: number;
		session: string;
		safelisted: ReadonlySet<string>;
		now?: number;
	},
): Promise<EnableUnsafePacingResult> {
	const now = options.now ?? Date.now();
	const txResult = await updateQueue<{
		ok: boolean;
		reason?: 'stale' | 'below-threshold';
		revision: number;
		purgeSummary?: QueuePurgeResult;
	}>(scope, (store, control, done, tx) => {
		const currentRev = control.minAuthorizedRevision ?? 0;
		if (options.expectedRevision !== currentRev) {
			done({ ok: false, reason: 'stale', revision: currentRev });
			return;
		}
		const queueReq = store.getAll();
		const historyReq = tx.objectStore(historyDbStore).getAll();
		let queueRows: unknown[] | undefined;
		let historyRows: BlockedUser[] | undefined;
		const finish = () => {
			if (queueRows === undefined || historyRows === undefined) return;
			const { result: purgeSummary } = purgeQueueInTx(store, control, queueRows, historyRows, {
				safelisted: options.safelisted,
				targetAction: options.action,
				now,
			});
			if (purgeSummary.eligibleRemaining <= UnsafePacingThreshold) {
				done({ ok: false, reason: 'below-threshold', revision: currentRev, purgeSummary });
				return;
			}
			const newRev = currentRev + 1;
			control.minAuthorizedRevision = newRev;
			// Preserve any active control.notBefore wait timer unchanged (L14).
			store.put(control);
			done({ ok: true, revision: newRev, purgeSummary });
		};
		queueReq.onsuccess = () => { queueRows = queueReq.result; finish(); };
		historyReq.onsuccess = () => { historyRows = historyReq.result as BlockedUser[]; finish(); };
	}, true);

	if (!txResult.ok) {
		return txResult;
	}

	const grant: UnsafePacingState = {
		enabled: true,
		action: options.action,
		acknowledgedVersion: UnsafePacingWarningVersion,
		session: options.session,
		revision: txResult.revision,
	};
	try {
		await api.storage.local.set({ [UnsafePacingKey]: grant });
		return { ok: true, revision: txResult.revision, purgeSummary: txResult.purgeSummary, grant };
	} catch (error) {
		console.error(logstr, 'could not persist no-delay grant; advancing revision fence', error);
		const fencedRev = await updateQueue<number>(scope, (store, control, done) => {
			const next = Math.max((control.minAuthorizedRevision ?? 0) + 1, txResult.revision + 1);
			control.minAuthorizedRevision = next;
			store.put(control);
			done(next);
		});
		return {
			ok: false,
			reason: 'storage-error',
			revision: fencedRev,
			purgeSummary: txResult.purgeSummary,
		};
	}
}

export async function DisableUnsafePacing(
	scope: string,
	session: string,
	reason: UnsafeDisableReason = 'manual',
	now = Date.now(),
): Promise<{ ok: boolean; revision: number }> {
	const snapshot = await readLocalUnpacedSnapshot(scope);
	const effectiveSnapshot: LocalUnpacedSnapshot = {
		...snapshot,
		activeSession: session || snapshot.activeSession,
	};
	const invalidation = await updateQueue<TurnOffInvalidation>(scope, (store, control, done) => {
		const active = isUnpacedAuthorizedForControl(effectiveSnapshot, control);
		const scheduleCooldown = active || control.owedPause !== undefined;
		done(applyTurnOffInTx(store, control, reason, now, effectiveSnapshot, scheduleCooldown));
	});
	const disabled: UnsafePacingState = {
		enabled: false,
		action: effectiveSnapshot.grant?.action ?? 'mute',
		acknowledgedVersion: effectiveSnapshot.grant?.acknowledgedVersion ?? UnsafePacingWarningVersion,
		session: session || invalidation.session || 'revoked',
		revision: invalidation.revision,
		lastAutoDisabledReason: reason,
	};
	await api.storage.local.set({ [UnsafePacingKey]: disabled });
	return { ok: true, revision: invalidation.revision };
}

export async function TripUnsafePacingBreaker(
	scope: string,
	session: string,
	reason: 'rate' | 'auth' | 'transport',
	retryAt?: number,
	now = Date.now(),
): Promise<{ revision: number }> {
	const snapshot = await readLocalUnpacedSnapshot(scope);
	const effectiveSnapshot: LocalUnpacedSnapshot = {
		...snapshot,
		activeSession: session || snapshot.activeSession,
	};
	const invalidation = await updateQueue<TurnOffInvalidation>(scope, (store, control, done) => {
		const active = isUnpacedAuthorizedForControl(effectiveSnapshot, control);
		const scheduleCooldown = active || control.owedPause !== undefined;
		const inv = applyTurnOffInTx(store, control, reason, now, effectiveSnapshot, scheduleCooldown);
		if (retryAt !== undefined && Number.isFinite(retryAt) && retryAt > (control.notBefore ?? 0)) {
			control.notBefore = retryAt;
			control.waitReason = reason === 'rate' ? 'rate' : 'interrupted';
			store.put(control);
		}
		done(inv);
	});
	await mirrorDisableUnsafePacing(invalidation);
	return { revision: invalidation.revision };
}

export async function DeactivateUnsafePacingForAccount(
	scope: string,
	session: string,
	reason: UnsafeDisableReason = 'manual',
	now = Date.now(),
): Promise<void> {
	if (!scope) return;
	const snapshot = await readLocalUnpacedSnapshot(scope);
	const effectiveSnapshot: LocalUnpacedSnapshot = {
		...snapshot,
		activeSession: session || snapshot.activeSession,
	};
	let invalidation: TurnOffInvalidation | undefined;
	await updateQueue<void>(scope, (store, control, done) => {
		const active = isUnpacedAuthorizedForControl(effectiveSnapshot, control);
		if (active || control.owedPause !== undefined) {
			invalidation = applyTurnOffInTx(store, control, reason, now, effectiveSnapshot, true);
		}
		done();
	});
	await mirrorDisableUnsafePacing(invalidation);
}

export async function RetainUnpacedCooldownBeforeReset(now = Date.now()): Promise<void> {
	const data = await api.storage.local.get({
		...StartupConsentDefaults,
		[LocalResetPendingKey]: false,
		activeAccount: null,
		[UnsafePacingKey]: null,
	});
	const activeAccount = data.activeAccount as { key?: string; session?: string } | null;
	const grant = normalizeUnsafePacing(data[UnsafePacingKey]);
	const keys = new Set(await accountKeys());
	if (typeof activeAccount?.key === 'string' && activeAccount.key) {
		keys.add(activeAccount.key);
	}
	for (const key of keys) {
		const meta = await ReadQueueControlMeta(key).catch(() => null);
		if (!meta) continue;
		const activeForKey =
			activeAccount?.key === key &&
			typeof activeAccount.session === 'string' &&
			isUnsafePacingAuthorized(grant, {
				consentValid: true,
				resetPending: false,
				activeSession: activeAccount.session,
				minAuthorizedRevision: meta.minAuthorizedRevision,
			});
		if (activeForKey || meta.owedPause !== undefined) {
			const { delayMs, reason } = computeTurnOffCooldown(meta.owedPause);
			await retainCooldown(now + delayMs, reason);
		}
	}
}

export async function AddImportedUsersToQueue(
	users: BlockUser[],
	safelisted: ReadonlySet<string>,
	fromMxga: boolean,
	scope = '',
	options: QueueImportOptions = {},
): Promise<QueueImportResult> {
	const snapshot = fromMxga ? await readLocalUnpacedSnapshot(scope) : null;
	let invalidation: TurnOffInvalidation | undefined;
	const importResult = await updateQueue<QueueImportResult>(scope, (queue, control, done, tx) => {
		const result: QueueImportResult = {
			added: 0,
			safelisted: 0,
			unavailable: 0,
			duplicates: 0,
			queued: 0,
			alreadyHandled: 0,
			conflictingHandles: 0,
			conflicts: [],
		};
		done(result);

		const enqueue = (rawQueueRows: unknown[], historyRows: BlockedUser[]) => {
			const now = options.now ?? Date.now();
			const targetAction: HistoryAction = options.targetAction ?? 'mute';
			const limit = options.limit === undefined ? undefined : Math.max(0, options.limit);
			let surviving: QueueUser[];
			let allPresentIds: Set<string>;
			let unavailable: Set<string>;
			let alreadyHandled: Set<string>;
			let eligibleCount = 0;

			if (fromMxga) {
				const purged = purgeQueueInTx(queue, control, rawQueueRows, historyRows, {
					safelisted,
					targetAction,
					now,
				});
				surviving = purged.surviving;
				allPresentIds = purged.allPresentIds;
				unavailable = purged.unavailable;
				alreadyHandled = purged.alreadyHandled;
				eligibleCount = purged.result.eligibleRemaining;
			} else {
				const rows = rawQueueRows.filter(isQueueRow);
				allPresentIds = new Set(rows.map(canonicalQueueId));
				surviving = rows.filter(row => !row.discardOnRelease);
				unavailable = new Set();
				alreadyHandled = new Set();
			}

			const queuedHandles = new Map<string, Set<string>>();
			let tailOrder: number | undefined;
			for (const row of surviving) {
				const handle = normalizeHandle(row.user?.screen_name);
				if (handle) {
					let ids = queuedHandles.get(handle);
					if (!ids) {
						ids = new Set<string>();
						queuedHandles.set(handle, ids);
					}
					ids.add(canonicalQueueId(row));
				}
				if (row.queue > 0 && (tailOrder === undefined || row.queue > tailOrder)) {
					tailOrder = row.queue;
				}
			}

			const { conflictingHandles, conflicts } = detectHandleConflicts(
				users.map(user => ({ userId: user.user_id, handle: user.user.screen_name })),
				queuedHandles,
				true,
			);
			result.conflicts = conflicts;

			const seen = new Set<string>();
			const anchor = fromMxga ? (tailOrder ?? QueueId()) : QueueId();
			// Keep consecutive accounts close together while giving each a distinct index key.
			const orderStep = Math.max(1 / (users.length + 1), Math.abs(anchor) * Number.EPSILON);
			let nextOrder = fromMxga && tailOrder !== undefined ? anchor + orderStep : anchor;
			for (const user of users) {
				const id = user.user_id;
				if (seen.has(id)) {
					result.duplicates++;
					continue;
				}
				seen.add(id);
				if (safelisted.has(id)) {
					result.safelisted++;
				} else if (unavailable.has(id)) {
					result.unavailable++;
				} else if (alreadyHandled.has(id)) {
					result.alreadyHandled++;
				} else if (allPresentIds.has(id)) {
					result.queued++;
				} else if (conflictingHandles.has(normalizeHandle(user.user.screen_name))) {
					result.conflictingHandles++;
				} else if (limit === undefined || result.added < limit) {
					const order = nextOrder;
					nextOrder += orderStep;
					queue.add(QueueRecord(user, order));
					allPresentIds.add(id);
					result.added++;
					eligibleCount++;
				}
			}

			if (
				fromMxga &&
				snapshot &&
				eligibleCount < UnsafePacingThreshold &&
				isUnpacedAuthorizedForControl(snapshot, control)
			) {
				invalidation = applyTurnOffInTx(queue, control, 'threshold', now, snapshot, true);
			}
		};

		const queueReq = queue.getAll();
		if (!fromMxga) {
			queueReq.onsuccess = () => enqueue(queueReq.result, []);
			return;
		}
		const historyReq = tx.objectStore(historyDbStore).getAll();
		let queueRows: unknown[] | undefined;
		let historyRows: BlockedUser[] | undefined;
		const ready = () => {
			if (queueRows === undefined || historyRows === undefined) return;
			enqueue(queueRows, historyRows);
		};
		queueReq.onsuccess = () => { queueRows = queueReq.result; ready(); };
		historyReq.onsuccess = () => { historyRows = historyReq.result as BlockedUser[]; ready(); };
	}, fromMxga);
	await mirrorDisableUnsafePacing(invalidation);
	return importResult;
}

export async function ClaimUserFromQueue(scope = ''): Promise<QueueClaim> {
	if (scope) await restoreCooldown(await ConnectDb(scope));
	const snapshot = await readLocalUnpacedSnapshot(scope);
	let invalidation: TurnOffInvalidation | undefined;
	const result = await updateQueue<QueueClaim>(scope, (store, control, done) => {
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

		const claimNext = (unpaced: boolean, effectiveAction?: HistoryAction) => {
			const request = store.index('queue').openCursor(ReadyQueueRange);
			request.onsuccess = () => {
				const cursor = request.result;
				if (!cursor) {
					done({ status: 'empty' });
					return;
				}
				const row = cursor.value as QueueUser;
				if (row.discardOnRelease) {
					cursor.delete();
					cursor.continue();
					return;
				}
				if (unpaced && row.unpacedDeferred) {
					cursor.continue();
					return;
				}
				const reserve = () => {
					const token = crypto.randomUUID();
					control.active = {
						key: row.user_id,
						token,
						expiresAt: now + ClaimLeaseMs,
						...(unpaced && effectiveAction ? { unpaced: true, action: effectiveAction } : {}),
					};
					store.put(control);
					done({
						status: 'claimed',
						token,
						user: queueAccount(row),
						...(unpaced && effectiveAction ? { effectiveAction, unpaced: true } : {}),
					});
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
		};

		if (!isUnpacedAuthorizedForControl(snapshot, control)) {
			claimNext(false);
			return;
		}

		const allReq = store.getAll();
		allReq.onsuccess = () => {
			const eligibleCount = countEligibleRows(allReq.result);
			if (eligibleCount < UnsafePacingThreshold) {
				invalidation = applyTurnOffInTx(store, control, 'threshold', now, snapshot, true);
				done({ status: 'waiting', retryAt: control.notBefore ?? now });
				return;
			}
			claimNext(true, snapshot.grant.action);
		};
	});
	await mirrorDisableUnsafePacing(invalidation);
	return result;
}

export async function BeginQueuedAction(token: string, action?: HistoryAction, scope = ''): Promise<number | null> {
	const snapshot = await readLocalUnpacedSnapshot(scope);
	let invalidation: TurnOffInvalidation | undefined;
	const result = await updateQueue<number | null>(scope, (store, control, done) => {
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
			if (row.discardOnRelease) {
				store.delete(row.user_id);
				delete control.active;
				store.put(control);
				done(null);
				return;
			}
			if (row.queue <= 0) {
				done(null);
				return;
			}

			const commitSend = (unpaced: boolean, effectiveAction?: HistoryAction) => {
				// Commit the fact that this request may reach X before sending it.
				row.queue = -row.queue;
				row.deliveryToken = token;
				store.put(row);
				const sendBy = now + DispatchWindowMs;
				active.expiresAt = now + DispatchLeaseMs;
				active.unpaced = unpaced;
				const chosen = unpaced ? effectiveAction : action;
				if (chosen === 'mute' || chosen === 'block') active.action = chosen;
				// B1: in unpaced mode with eligibleCount >= 100, skip writing the 50s perBlockMinMs floor
				// while preserving any pre-existing control.notBefore unchanged.
				if (!unpaced) {
					control.waitReason = 'gap';
					control.notBefore = sendBy + DefaultPacing.perBlockMinMs;
				}
				store.put(control);
				done(sendBy);
			};

			if (!isUnpacedAuthorizedForControl(snapshot, control)) {
				commitSend(false);
				return;
			}

			const allReq = store.getAll();
			allReq.onsuccess = () => {
				const eligibleCount = countEligibleRows(allReq.result);
				if (eligibleCount < UnsafePacingThreshold || row.unpacedDeferred) {
					invalidation = applyTurnOffInTx(store, control, 'threshold', now, snapshot, true);
					delete control.active;
					store.put(control);
					done(null);
					return;
				}
				commitSend(true, snapshot.grant.action);
			};
		};
	});
	await mirrorDisableUnsafePacing(invalidation);
	return result;
}

export function ReadConfirmedQueueCount(scope = ''): Promise<number> {
	return updateQueue(scope, (_store, control, done) => done(control.confirmedCount ?? 0));
}

function recordQueuedOutcome(
	tx: IDBTransaction, store: IDBObjectStore, control: QueueControl, row: QueueUser,
	{ state, action }: Extract<QueueOutcome, { kind: 'record' }>,
	preference: unknown,
	unpaced = false,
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
		if (unpaced) {
			// B1/B2/N3: skip ordinaryGap extension in unpaced mode, while latching cap/rest debt
			// onto top-level QueueControl.owedPause (cap dominates rest).
			if (reason === 'cap') {
				control.owedPause = 'cap';
			} else if (reason === 'rest' && control.owedPause !== 'cap') {
				control.owedPause = 'rest';
			}
			return;
		}
		let effectiveDelay = delay;
		let effectiveReason: WaitReason = reason;
		if (control.owedPause !== undefined) {
			const owed = computeTurnOffCooldown(control.owedPause);
			delete control.owedPause;
			if (owed.delayMs > effectiveDelay) {
				effectiveDelay = owed.delayMs;
				effectiveReason = owed.reason;
			}
		}
		const deadline = Date.now() + effectiveDelay;
		if (deadline > (control.notBefore ?? 0)) {
			control.notBefore = deadline;
			control.waitReason = effectiveReason;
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

function deferRowToTailInTx(store: IDBObjectStore, row: QueueUser, onDone: () => void) {
	if (row.discardOnRelease) {
		store.delete(row.user_id);
		onDone();
		return;
	}
	const tail = store.index('queue').openKeyCursor(ReadyQueueRange, 'prev');
	tail.onsuccess = () => {
		const tailKey = tail.result?.key as number | undefined;
		const anchor = tailKey ?? QueueId();
		const step = Math.max(1, Math.abs(anchor) * Number.EPSILON * 16);
		row.queue = tailKey === undefined ? Math.abs(anchor) : tailKey + step;
		row.unpacedDeferred = true;
		delete row.deliveryToken;
		delete row.discardOnRelease;
		store.put(row);
		onDone();
	};
}

export function ReadQueueControlMeta(scope = ''): Promise<QueueControlMeta> {
	return updateQueue(scope, (store, control, done) => {
		const req = store.getAll();
		req.onsuccess = () => {
			const eligibleCount = (req.result as unknown[])
				.filter(isQueueRow)
				.filter(row => row.queue > 0 && !row.discardOnRelease && !row.unpacedDeferred).length;
			done({
				minAuthorizedRevision: control.minAuthorizedRevision ?? 0,
				owedPause: control.owedPause,
				eligibleCount,
			});
		};
	});
}

export async function FinishQueuedAction(token: string, outcome: QueueOutcome, userId?: string, scope = ''): Promise<boolean> {
	if (outcome.kind === 'record' && outcome.state !== HistoryStateBlocked && outcome.state !== HistoryStateGone) {
		return false;
	}
	const [preference, snapshot] = await Promise.all([
		outcome.kind === 'record' && outcome.state === HistoryStateBlocked
			? api.storage.sync.get({ actionPacing: DefaultActionPacing })
				.then(items => items.actionPacing)
				.catch(error => {
					console.error(logstr, 'could not load action pacing, using randomized pacing', error);
					return DefaultActionPacing;
				})
			: Promise.resolve(DefaultActionPacing),
		readLocalUnpacedSnapshot(scope),
	]);
	let invalidation: TurnOffInvalidation | undefined;
	const breaker = outcome.kind === 'release' || outcome.kind === 'hold' ? outcome.breaker : undefined;
	const result = await updateQueue<boolean>(scope, (store, control, done, tx) => {
		const now = Date.now();
		const active = control.active;
		const unpacedAuthorized = isUnpacedAuthorizedForControl(snapshot, control);
		const retryAt = (outcome.kind === 'release' || outcome.kind === 'hold') && Number.isFinite(outcome.retryAt)
			? outcome.retryAt : undefined;
		const applyRetry = () => {
			if (retryAt === undefined || retryAt <= (control.notBefore ?? 0)) return;
			control.notBefore = retryAt;
			control.waitReason = outcome.kind === 'release' ? 'rate' : 'interrupted';
		};
		const applyBreakerIfNeeded = (wasUnpaced: boolean) => {
			if (!breaker) return;
			const shouldCooldown = unpacedAuthorized || wasUnpaced || control.owedPause !== undefined;
			invalidation = applyTurnOffInTx(store, control, breaker, now, snapshot, shouldCooldown);
		};
		const checkThresholdAndFinish = (wasUnpaced: boolean, saveControl: boolean, clearActive: boolean, returnValue: boolean) => {
			if (breaker) {
				applyBreakerIfNeeded(wasUnpaced);
				applyRetry();
				if (clearActive) delete control.active;
				store.put(control);
				done(returnValue);
				return;
			}
			applyRetry();
			if (clearActive) delete control.active;
			if (!unpacedAuthorized) {
				if (saveControl || clearActive || retryAt !== undefined) store.put(control);
				done(returnValue);
				return;
			}
			const allReq = store.getAll();
			allReq.onsuccess = () => {
				if (countEligibleRows(allReq.result) < UnsafePacingThreshold) {
					invalidation = applyTurnOffInTx(store, control, 'threshold', now, snapshot, true);
					applyRetry();
				}
				store.put(control);
				done(returnValue);
			};
		};

		if (!active || active.token !== token) {
			const lateHold = outcome.kind === 'hold' && (retryAt !== undefined || breaker !== undefined);
			if ((outcome.kind !== 'record' && outcome.kind !== 'release' && outcome.kind !== 'defer' && !lateHold) || typeof userId !== 'string') {
				if (breaker && unpacedAuthorized) {
					applyBreakerIfNeeded(true);
					applyRetry();
					store.put(control);
				}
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
						const finishLate = () => checkThresholdAndFinish(
							unpacedAuthorized,
							outcome.kind === 'record' || retryAt !== undefined,
							false,
							true,
						);
						if (outcome.kind === 'record') {
							recordQueuedOutcome(tx, store, control, row, outcome, preference, unpacedAuthorized);
							finishLate();
						} else if (outcome.kind === 'release') {
							releaseDispatchedRow(store, row);
							finishLate();
						} else if (outcome.kind === 'defer') {
							deferRowToTailInTx(store, row, finishLate);
						} else {
							finishLate();
						}
					} else if (remaining.length) {
						lookup(remaining);
					} else {
						// L22: breaker persists independently of whether the row still exists.
						if (breaker && (unpacedAuthorized || control.owedPause !== undefined)) {
							applyBreakerIfNeeded(unpacedAuthorized);
							applyRetry();
							store.put(control);
						}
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
			const wasUnpaced = active.unpaced === true || unpacedAuthorized;
			if (!row || (sent ? outcome.kind === 'discard' : outcome.kind === 'record' || outcome.kind === 'hold' || outcome.kind === 'defer')) {
				if (breaker) {
					applyBreakerIfNeeded(wasUnpaced);
					applyRetry();
					if (!row) delete control.active;
					store.put(control);
				}
				done(false);
				return;
			}

			const completeActive = () => checkThresholdAndFinish(wasUnpaced, true, true, true);

			switch (outcome.kind) {
				case 'record':
					recordQueuedOutcome(tx, store, control, row, outcome, preference, wasUnpaced && unpacedAuthorized);
					completeActive();
					break;
				case 'discard':
					store.delete(active.key);
					completeActive();
					break;
				case 'release':
					if (sent) releaseDispatchedRow(store, row);
					completeActive();
					break;
				case 'hold':
					completeActive();
					break;
				case 'defer':
					deferRowToTailInTx(store, row, completeActive);
					break;
				default:
					done(false);
					return;
			}
		};
	}, outcome.kind === 'record');
	await mirrorDisableUnsafePacing(invalidation);
	return result;
}

// Older versions wrote numeric account keys. Accept either representation.
function queueKeys(userId: string): Array<string | number> {
	const numeric = Number(userId);
	return Number.isFinite(numeric) && String(numeric) === userId ? [userId, numeric] : [userId];
}

export async function RemoveUsersFromQueue(userIds: string[], scope = ''): Promise<boolean> {
	if (userIds.length === 0) {
		return true;
	}

	const snapshot = await readLocalUnpacedSnapshot(scope);
	let invalidation: TurnOffInvalidation | undefined;
	const result = await updateQueue<boolean>(scope, (store, control, done) => {
		const now = Date.now();
		const active = control.active;
		const keys = userIds.flatMap(queueKeys);
		const finalize = (removedAll: boolean) => {
			if (!isUnpacedAuthorizedForControl(snapshot, control)) {
				done(removedAll);
				return;
			}
			const allReq = store.getAll();
			allReq.onsuccess = () => {
				if (countEligibleRows(allReq.result) < UnsafePacingThreshold) {
					invalidation = applyTurnOffInTx(store, control, 'threshold', now, snapshot, true);
				}
				done(removedAll);
			};
		};
		if (!active || active.expiresAt <= now || !keys.includes(active.key)) {
			for (const key of keys) store.delete(key);
			finalize(true);
			return;
		}

		const request = store.get(active.key);
		request.onsuccess = () => {
			const row = request.result as QueueUser | undefined;
			const sending = row !== undefined && row.queue < 0;
			for (const key of keys) {
				if (!sending || key !== active.key) store.delete(key);
			}
			finalize(!sending);
		};
	});
	await mirrorDisableUnsafePacing(invalidation);
	return result;
}

export async function ClearQueue(scope = ''): Promise<{ inProgress: boolean }> {
	const snapshot = await readLocalUnpacedSnapshot(scope);
	let invalidation: TurnOffInvalidation | undefined;
	const result = await updateQueue<{ inProgress: boolean }>(scope, (store, control, done) => {
		const now = Date.now();
		const clear = (sending?: QueueUser) => {
			store.clear();
			if (sending) {
				// Retain the correlation for History without allowing an automatic retry.
				sending.discardOnRelease = true;
				store.put(sending);
			} else {
				delete control.active;
			}
			if (isUnpacedAuthorizedForControl(snapshot, control)) {
				invalidation = applyTurnOffInTx(store, control, 'threshold', now, snapshot, true);
			} else {
				store.put(control);
			}
			done({ inProgress: sending !== undefined });
		};

		const active = control.active;
		if (!active || active.expiresAt <= now) {
			clear();
			return;
		}
		const request = store.get(active.key);
		request.onsuccess = () => {
			const row = request.result as QueueUser | undefined;
			clear(row && row.queue < 0 ? row : undefined);
		};
	});
	await mirrorDisableUnsafePacing(invalidation);
	return result;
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
					if (row.discardOnRelease) {
						store.delete(row.user_id);
						if (active && key === active.key) {
							delete control.active;
							store.put(control);
						}
						done(false);
						return;
					}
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

export async function QueuedAccountIndex(
	scope = '',
): Promise<{ ids: Set<string>; handles: Map<string, Set<string>> }> {
	const db = await ConnectDb(scope);
	return new Promise((resolve, reject) => {
		const transaction = db.transaction([queueDbStore], 'readonly');
		const request = transaction.objectStore(queueDbStore).getAll();
		transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error);
		request.onsuccess = () => {
			const ids = new Set<string>();
			const handles = new Map<string, Set<string>>();
			for (const raw of request.result as unknown[]) {
				if (!isQueueRow(raw)) continue;
				const id = canonicalQueueId(raw);
				ids.add(id);
				if (raw.discardOnRelease) continue;
				const handle = normalizeHandle(raw.user?.screen_name);
				if (!handle) continue;
				let set = handles.get(handle);
				if (!set) {
					set = new Set<string>();
					handles.set(handle, set);
				}
				set.add(id);
			}
			resolve({ ids, handles });
		};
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
