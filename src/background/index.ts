import { accountState, accountKeys, authorized } from '../models/account';
import { isCurrentIntegrationConsent } from '../models/integration_consent';
import { hasStartupConsent, LocalResetPendingKey, StartupConsentDefaults, StartupConsentVersion } from '../models/startup_consent';
import {
	api,
	logstr,
	AddToHistoryAction,
	ErrorStatus,
	IsVerifiedAction,
	ReasonExternal,
	RemoveFromHistoryAction,
	SuccessStatus,
	DefaultOptions,
	AddToQueueAction,
	ClaimFromQueueAction,
	BeginQueueAction,
	FinishQueueAction,
	IntegrationStateSendAndReceive,
	IntegrationStateDisabled,
	IntegrationStateReceiveOnly,
	ConsentGranted,
	ConsentWithdrawn,
	ChangeSafelistAction,
	ImportQueueAction,
	MatchHistoryCountAction,
	ClearQueueAction,
	RemoveFromQueueAction,
	RetryHeldQueueAction,
	EnableUnsafePacingAction,
	DisableUnsafePacingAction,
	GetUnsafePacingStatusAction,
	TripUnsafePacingBreakerAction,
	HistoryStateBlocked,
	HistoryStateUnblocked,
} from '../constants';
import {
	isUnsafePacingAuthorized,
	normalizeUnsafePacing,
	UnsafePacingKey,
	UnsafePacingWarningVersion,
} from '../models/unsafe_pacing';
import { BlockCounter } from '../models/block_counter';
import { mergeIds, normalizeXUserId } from '../models/mxga';
import { validateQueueAccounts } from '../models/import_lists';
import { mergeManualSafelist, serializeListChanges } from '../models/safelist';
import type { SafelistChange } from '../models/safelist';
import { abbreviate, RefId } from '../utilities';
import {
	AddUserToHistory,
	AddUserToQueue,
	AddImportedUsersToQueue,
	CheckDbIsUserLegacyVerified,
	ClearLocalData,
	ClearQueue,
	ClaimUserFromQueue,
	DeactivateUnsafePacingForAccount,
	DisableUnsafePacing,
	EnableUnsafePacing,
	BeginQueuedAction,
	FinishQueuedAction,
	PopulateVerifiedDb,
	PruneHistory,
	ReadConfirmedQueueCount,
	ReadQueueControlMeta,
	retainCooldown,
	RetainUnpacedCooldownBeforeReset,
	RemoveUserFromHistory,
	RemoveUsersFromQueue,
	RetryHeldQueueUser,
	TripUnsafePacingBreaker,
	WholeHistory,
} from './db';

const action = api.action as typeof chrome.action | undefined;
if (!action) {
	// A missing toolbar API must not take the whole service worker down.
	console.error(logstr, 'toolbar action API is unavailable; badge and icon updates are disabled');
} else {
	action.setBadgeBackgroundColor({ color: '#666' });
	if (typeof (action as any).setBadgeTextColor === 'function') {
		// setBadgeTextColor requires chrome 110+
		(action as any).setBadgeTextColor({ color: '#fff' });
	}
}

// TODO: change to message listener ?
api.storage.local.onChanged.addListener(items => {
	if (items.hasOwnProperty('BlockCounter')) {
		action?.setBadgeText({
			text: items.BlockCounter.newValue ? abbreviate(items.BlockCounter.newValue) : '',
		});
	}
});

api.storage.sync.get(DefaultOptions).then(async items => {
	// set initial extension state
	action?.setIcon({
		path: items.suspendedBlockCollection
			? '/icon/icon-128-greyscale.png'
			: '/icon/icon-128.png',
	});
	if (items.skipVerified) {
		await PopulateVerifiedDb();
	}
}).catch(error => console.error(logstr, 'unable to initialize legacy verification', error));

// populate verified db
api.storage.sync.onChanged.addListener(items => {
	if (
		items.hasOwnProperty('skipVerified') &&
		items.skipVerified.oldValue === false &&
		items.skipVerified.newValue === true
	) {
		void PopulateVerifiedDb().catch(error =>
			console.error(logstr, 'unable to enable legacy verification', error),
		);
	}
});

const historyCleanupAlarm = 'history-cleanup';
function expireHistory() {
	void accountKeys().then(keys => Promise.all([PruneHistory(), ...keys.map(key => PruneHistory(Date.now(), key))])).catch(() => console.error(logstr, 'unable to remove expired History records'));
}

api.alarms?.onAlarm.addListener(alarm => {
	if (alarm.name === historyCleanupAlarm) expireHistory();
});
api.alarms?.get(historyCleanupAlarm).then(async alarm => {
	if (!alarm) await api.alarms?.create(historyCleanupAlarm, { periodInMinutes: 24 * 60 });
}).catch(() => console.error(logstr, 'unable to schedule History cleanup'));
expireHistory();
void api.storage.local.remove('headers').catch(() => console.error(logstr, 'unable to clear legacy request headers'));

// Firefox MV2 requires dynamic registration; Chromium uses the manifest.
// Both load the same content entry, whose interception is gated by consent.
// @ts-ignore CRXJS script entry
import content from '../content/index?script';

const consentPageUrl = api.runtime.getURL('src/pages/consent/index.html');
let registration: Promise<void> | undefined;
function registerContentScript(): Promise<void> {
	if (!api.contentScripts?.register) return Promise.resolve();
	registration ??= api.contentScripts.register({
		matches: ['*://*.twitter.com/*', '*://twitter.com/*', '*://*.x.com/*', '*://x.com/*'],
		js: [{ file: new URL(api.runtime.getURL(content)).pathname }],
		runAt: 'document_start',
	}).then(() => undefined, error => {
		registration = undefined;
		throw error;
	});
	return registration;
}

api.runtime.onStartup.addListener(() => {
	void registerContentScript().catch(() => console.error(logstr, 'content script registration failed'));
	expireHistory();
});

api.runtime.onInstalled.addListener(async ({ reason }) => {
	try {
		const consent = await api.storage.local.get(StartupConsentDefaults);
		if (reason === 'install' || !hasStartupConsent(consent)) {
			await api.storage.local.set({ ...StartupConsentDefaults, canLoad: false });
			await api.tabs.create({ url: consentPageUrl });
		}
		await registerContentScript();
	} catch {
		console.error(logstr, 'extension initialization failed');
	}
});

async function changeImportLists(change: SafelistChange | {
	kind: 'queue-import';
	users: unknown;
	fromMxga: boolean;
	limit?: unknown;
}, scope: string) {
	switch (change.kind) {
		case 'queue-import': {
			const users = validateQueueAccounts(change.users);
			const limit = typeof change.limit === 'number' && Number.isSafeInteger(change.limit) && change.limit >= 0
				? change.limit
				: undefined;
			const [{ unblocked, mute }, { mxgaWhitelist }] = await Promise.all([
				api.storage.sync.get({ unblocked: {}, mute: DefaultOptions.mute }),
				api.storage.local.get({ mxgaWhitelist: [] as string[] }),
			]);
			const safelisted = new Set([...Object.keys(unblocked), ...mxgaWhitelist]);
			const targetAction: HistoryAction = mute ? 'mute' : 'block';
			return AddImportedUsersToQueue(users, safelisted, change.fromMxga, scope, { limit, targetAction });
		}
		case 'manual-add': {
			if (!Array.isArray(change.entries) || !change.entries.every(entry =>
				Array.isArray(entry) && entry.length === 2 &&
				typeof entry[0] === 'string' && normalizeXUserId(entry[0]) !== null &&
				(entry[1] === null || typeof entry[1] === 'string'),
			)) throw new Error('Invalid manual safelist entries.');
			const { unblocked } = await api.storage.sync.get({ unblocked: {} });
			await api.storage.sync.set({ unblocked: mergeManualSafelist(unblocked, change.entries) });
			return null;
		}
		case 'manual-clear':
			await api.storage.sync.set({ unblocked: {} });
			return null;
		case 'mxga-add': {
			if (!Array.isArray(change.ids) || !change.ids.every(id =>
				typeof id === 'string' && normalizeXUserId(id) !== null,
			)) throw new Error('Invalid MXGA safelist IDs.');
			const { mxgaWhitelist } = await api.storage.local.get({ mxgaWhitelist: [] as string[] });
			const merged = mergeIds(mxgaWhitelist, change.ids);
			await api.storage.local.set({ mxgaWhitelist: merged });
			let queueUpdate: 'complete' | 'in-progress' | 'failed';
			try {
				queueUpdate = await RemoveUsersFromQueue(change.ids, scope) ? 'complete' : 'in-progress';
			} catch (error) {
				console.error(logstr, 'could not remove safelisted MXGA accounts from the queue', error);
				queueUpdate = 'failed';
			}
			return { total: merged.length, added: merged.length - new Set(mxgaWhitelist).size, queueUpdate };
		}
		case 'mxga-clear':
			await api.storage.local.set({ mxgaWhitelist: [] });
			return null;
		default:
			throw new Error('Invalid safelist change.');
	}
}

const popupPageUrl = api.runtime.getURL('src/popup/index.html');
const mxgaImportPage = api.runtime.getURL('src/pages/import/index.html');
const queueImportPage = api.runtime.getURL('src/pages/queue/index.html');
const historyPage = api.runtime.getURL('src/pages/history/index.html');
const writeLocalData = serializeListChanges((operation: () => Promise<void>) => operation());
const blockCounter = new BlockCounter(api.storage.local, async () => {
	const state = await accountState();
	return authorized(state.activeAccount, state) ? ReadConfirmedQueueCount(state.activeAccount.key) : 0;
}, writeLocalData);
blockCounter.refresh();

api.runtime.onMessage.addListener((m, s, r) => {
	let response: MessageResponse;
	const handle = async (message: RuntimeMessage, sender: typeof s) => {
		const refid = RefId();
		console.debug(logstr, refid, 'internal action received', message?.action);
		// messages are ALWAYS expected to be:
		// 	1. objects
		// 	2. contain a string value stored under message.action. should be one defined above
		// other message contents change based on the defined action
		try {
			const state = await accountState();
			const binding = message.binding ?? null;
			const completing = message.action === FinishQueueAction || message.action === RemoveFromHistoryAction;
			const shared = [
				ConsentGranted,
				ConsentWithdrawn,
				IsVerifiedAction,
				'approve-account',
				'pause-account',
				GetUnsafePacingStatusAction,
				EnableUnsafePacingAction,
				DisableUnsafePacingAction,
			].includes(message.action)
				|| (message.action === ChangeSafelistAction && message.data?.kind !== 'mxga-add');
			if (!shared && !authorized(binding, state, completing)) throw new Error('Account approval required');
			const scope = binding?.key ?? '';
			switch (message?.action) {
				case 'pause-account':
					if (sender.id !== api.runtime.id) throw new Error('Invalid sender');
					if (authorized(binding, state) && state.activeAccount) {
						await DeactivateUnsafePacingForAccount(state.activeAccount.key, state.activeAccount.session, 'manual');
						blockCounter.cancelRefresh();
						await api.storage.local.set({ activeAccount: null, BlockCounter: 0, BlockCounterApplied: 0 });
					}
					response = { status: SuccessStatus, result: null };
					break;
				case 'approve-account': {
					await requireStartupConsent();
					if (sender.id !== api.runtime.id || sender.url !== popupPageUrl) {
						throw new Error('Invalid approval sender');
					}
					const { actor, tab } = message.data;
					if (!isValidUserId(actor) || !Number.isInteger(tab) ||
						await api.tabs.sendMessage(tab, { action: 'bb-plus-actor' }, { frameId: 0 }) !== actor) {
						throw new Error('Refresh X to verify the account');
					}
					if (state.activeAccount?.key && state.activeAccount?.session) {
						await DeactivateUnsafePacingForAccount(
							state.activeAccount.key,
							state.activeAccount.session,
							'manual',
						);
					}
					const key = state.accountStores[actor] || crypto.randomUUID();
					const activeAccount = { actor, key, session: crypto.randomUUID() };
					const count = await ReadConfirmedQueueCount(key);
					await api.storage.local.set({
						accountStores: { ...state.accountStores, [actor]: key }, activeAccount,
						BlockCounter: count, BlockCounterApplied: count,
					});
					response = { status: SuccessStatus, result: true };
					break;
				}
				case GetUnsafePacingStatusAction: {
					const page = sender.url?.split(/[?#]/)[0];
					if (sender.id !== api.runtime.id || page !== popupPageUrl) {
						throw new Error('Invalid no-delay status sender.');
					}
					const local = await api.storage.local.get({
						...StartupConsentDefaults,
						[LocalResetPendingKey]: false,
						[UnsafePacingKey]: null,
					});
					const grant = normalizeUnsafePacing(local[UnsafePacingKey]);
					if (!authorized(state.activeAccount, state)) {
						response = {
							status: SuccessStatus,
							result: {
								hasAccount: false,
								authorized: false,
								grant,
								minAuthorizedRevision: 0,
								eligibleCount: 0,
							},
						};
						break;
					}
					const meta = await ReadQueueControlMeta(state.activeAccount.key);
					const isAuth = isUnsafePacingAuthorized(grant, {
						consentValid: hasStartupConsent(local),
						resetPending: local[LocalResetPendingKey] === true,
						activeSession: state.activeAccount.session,
						minAuthorizedRevision: meta.minAuthorizedRevision,
					});
					response = {
						status: SuccessStatus,
						result: {
							hasAccount: true,
							authorized: isAuth,
							grant,
							minAuthorizedRevision: meta.minAuthorizedRevision,
							eligibleCount: meta.eligibleCount,
						},
					};
					break;
				}
				case EnableUnsafePacingAction: {
					const page = sender.url?.split(/[?#]/)[0];
					if (sender.id !== api.runtime.id || page !== popupPageUrl) {
						throw new Error('Invalid no-delay enable sender.');
					}
					await requireStartupConsent();
					const local = await api.storage.local.get({
						[LocalResetPendingKey]: false,
						mxgaWhitelist: [] as string[],
					});
					if (local[LocalResetPendingKey]) {
						throw new Error('Local data reset is in progress.');
					}
					if (!authorized(state.activeAccount, state)) {
						throw new Error('Account approval required');
					}
					const { action: chosenAction, expectedRevision, acknowledgedVersion } = message.data ?? {};
					if (
						(chosenAction !== 'mute' && chosenAction !== 'block') ||
						typeof expectedRevision !== 'number' ||
						!Number.isSafeInteger(expectedRevision) ||
						expectedRevision < 0 ||
						acknowledgedVersion !== UnsafePacingWarningVersion
					) {
						throw new Error('Invalid no-delay acknowledgement payload.');
					}
					const { unblocked } = await api.storage.sync.get({ unblocked: {} });
					const safelisted = new Set([...Object.keys(unblocked), ...(local.mxgaWhitelist as string[])]);
					const enableResult = await EnableUnsafePacing(state.activeAccount.key, {
						action: chosenAction,
						expectedRevision,
						session: state.activeAccount.session,
						safelisted,
					});
					response = { status: SuccessStatus, result: enableResult };
					break;
				}
				case DisableUnsafePacingAction: {
					const page = sender.url?.split(/[?#]/)[0];
					if (sender.id !== api.runtime.id || page !== popupPageUrl) {
						throw new Error('Invalid no-delay disable sender.');
					}
					if (!authorized(state.activeAccount, state)) {
						throw new Error('Account approval required');
					}
					const disableResult = await DisableUnsafePacing(
						state.activeAccount.key,
						state.activeAccount.session,
						'manual',
					);
					response = { status: SuccessStatus, result: disableResult };
					break;
				}
				case TripUnsafePacingBreakerAction: {
					if (sender.id !== api.runtime.id) {
						throw new Error('Invalid no-delay breaker sender.');
					}
					const reason = message.data?.reason;
					const retryAt = typeof message.data?.retryAt === 'number' && Number.isFinite(message.data.retryAt)
						? message.data.retryAt
						: undefined;
					if (reason !== 'rate' && reason !== 'auth' && reason !== 'transport') {
						throw new Error('Invalid no-delay breaker reason.');
					}
					const breakerResult = await TripUnsafePacingBreaker(
						scope,
						binding?.session ?? state.activeAccount?.session ?? '',
						reason,
						retryAt,
					);
					if (reason === 'rate' && retryAt !== undefined) {
						await retainCooldown(retryAt, 'rate');
					}
					response = { status: SuccessStatus, result: breakerResult };
					break;
				}
				case ChangeSafelistAction:
					if (sender.id !== api.runtime.id) throw new Error('Invalid safelist sender.');
					if (!['manual-add', 'manual-clear', 'mxga-add', 'mxga-clear'].includes(message.data?.kind)) {
						throw new Error('Invalid safelist change.');
					}
					response = { status: SuccessStatus, result: await changeImportLists(message.data, scope) };
					break;

				case ImportQueueAction: {
					const page = sender.url?.split(/[?#]/)[0];
					if (sender.id !== api.runtime.id || (page !== mxgaImportPage && page !== queueImportPage)) {
						throw new Error('Invalid queue importer.');
					}
					response = {
						status: SuccessStatus,
						result: await changeImportLists({
							kind: 'queue-import',
							users: message.data.users,
							fromMxga: page === mxgaImportPage,
							limit: page === mxgaImportPage ? message.data.limit : undefined,
						}, scope),
					};
					break;
				}

				case IsVerifiedAction:
					const verifiedMessage = message.data as { user_id: string; handle: string };
					const isVerified = await CheckDbIsUserLegacyVerified(
						verifiedMessage.user_id,
						verifiedMessage.handle,
					);
					response = { status: SuccessStatus, result: isVerified } as SuccessResponse;
					break;

				case AddToHistoryAction:
					await requireStartupConsent();
					const historyMessage = message.data as BlockedUser;
					await AddUserToHistory(historyMessage, scope);
					response = { status: SuccessStatus, result: null } as SuccessResponse;
					break;

				case RemoveFromHistoryAction:
					// A successful undo can finish after the user withdraws consent.
					const { user_id, action } = message.data as { user_id: string; action?: HistoryAction };
					await RemoveUserFromHistory(user_id, action, scope);
					response = { status: SuccessStatus, result: null } as SuccessResponse;
					break;

				case AddToQueueAction:
					await requireStartupConsent();
					const addToQueueMessage = message.data as BlockUser;
					await AddUserToQueue(addToQueueMessage, scope);
					response = { status: SuccessStatus, result: null } as SuccessResponse;
					break;

				case ClaimFromQueueAction:
					await requireStartupConsent();
					response = { status: SuccessStatus, result: await ClaimUserFromQueue(scope) };
					break;

				case BeginQueueAction: {
					const consent = await api.storage.local.get(StartupConsentDefaults);
					const started = hasStartupConsent(consent) ? await BeginQueuedAction(message.data.token, message.data.action, scope) : null;
					response = { status: SuccessStatus, result: started };
					break;
				}

				case FinishQueueAction: {
					const { token, outcome, userId } = message.data as { token: string; outcome: QueueOutcome; userId?: string };
					const finished = await FinishQueuedAction(token, outcome, userId, scope);
					if (finished && outcome.kind === 'release' && outcome.retryAt) await retainCooldown(outcome.retryAt, 'rate');
					if (finished && outcome.kind === 'record' && outcome.state === HistoryStateBlocked) blockCounter.refresh();
					response = { status: SuccessStatus, result: finished };
					break;
				}

				case ClearQueueAction: {
					const page = sender.url?.split(/[?#]/)[0];
					if (sender.id !== api.runtime.id || page !== queueImportPage) {
						throw new Error('Invalid queue page sender.');
					}
					response = { status: SuccessStatus, result: await ClearQueue(scope) };
					break;
				}

				case RemoveFromQueueAction: {
					const page = sender.url?.split(/[?#]/)[0];
					if (sender.id !== api.runtime.id || page !== queueImportPage) {
						throw new Error('Invalid queue page sender.');
					}
					const userIds = message.data?.userIds;
					if (!Array.isArray(userIds) || !userIds.every((id: unknown) => typeof id === 'string' && id.length > 0)) {
						throw new Error('Invalid queue user IDs.');
					}
					response = { status: SuccessStatus, result: await RemoveUsersFromQueue(userIds, scope) };
					break;
				}

				case RetryHeldQueueAction: {
					const page = sender.url?.split(/[?#]/)[0];
					if (sender.id !== api.runtime.id || page !== queueImportPage) {
						throw new Error('Invalid queue page sender.');
					}
					const userId = message.data?.userId;
					if (typeof userId !== 'string' || !userId) {
						throw new Error('Invalid queue user ID.');
					}
					response = { status: SuccessStatus, result: await RetryHeldQueueUser(userId, scope) };
					break;
				}

				case MatchHistoryCountAction: {
					if (sender.id !== api.runtime.id || sender.url?.split(/[?#]/)[0] !== historyPage) {
						throw new Error('Invalid History sender.');
					}
					await requireStartupConsent();
					const [history, counter] = await Promise.all([WholeHistory(scope), api.storage.local.get({ BlockCounter: 0 })]);
					const handled = history.filter(row => row.state === HistoryStateBlocked || row.state === HistoryStateUnblocked).length;
					const current = handled === message.data?.history && counter.BlockCounter === message.data?.toolbar;
					if (current) await blockCounter.match(handled);
					response = { status: SuccessStatus, result: current };
					break;
				}

				case ConsentGranted:
				case ConsentWithdrawn:
					if (sender.id !== api.runtime.id || sender.url !== consentPageUrl) {
						throw new Error('startup consent must be changed from the disclosure page');
					}
					await updateStartupConsent(message.action === ConsentGranted);
					response = {status: SuccessStatus} as SuccessResponse;
					break;

				default:
					console.error(logstr, refid, 'unknown action received');
					response = { status: ErrorStatus, message: 'unknown action' } as ErrorResponse;
			}
		} catch (_e) {
			const e = _e as Error;
			console.error(
				logstr,
				refid,
				'unexpected error caught during',
				message?.action,
				'action',
				e,
			);
			response = {
				status: ErrorStatus,
				message: e.message ?? 'unknown error',
			} as ErrorResponse;
		}
		console.debug(logstr, refid, 'internal response status:', response.status);
	};
	// List lookups can wait for a download. Account writes and the reset share a lock.
	const pending = m?.action === IsVerifiedAction
		? handle(m, s)
		: writeLocalData(() => handle(m, s));
	void pending.finally(() => r(response));
	return true;
});

async function requireStartupConsent() {
	if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults))) {
		throw new Error('Startup disclosure acceptance is required');
	}
}

async function updateStartupConsent(granted: boolean): Promise<void> {
	if (granted) {
		const state = await api.storage.local.get({ [LocalResetPendingKey]: false });
		if (state[LocalResetPendingKey]) throw new Error('Finish clearing local data before accepting again');
		await registerContentScript();
		await api.storage.local.set({ startupConsentVersion: StartupConsentVersion });
		void PopulateVerifiedDb().catch(() => console.error(logstr, 'unable to enable legacy verification'));
	} else {
		await RetainUnpacedCooldownBeforeReset().catch(error =>
			console.error(logstr, 'could not retain unpaced turn-off cooldown before reset', error),
		);
		await api.storage.local.set({ ...StartupConsentDefaults, canLoad: false, [LocalResetPendingKey]: true });
		blockCounter.cancelRefresh();
		await ClearLocalData();
	}
}

function isValidUserId(value: unknown): value is string {
	return typeof value === 'string' && normalizeXUserId(value) !== null;
}

function isSafeText(value: unknown, maxLength: number): value is string {
	return typeof value === 'string' && value.length <= maxLength;
}

function parseExternalBlockUser(value: unknown): BlockUser {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('invalid external block request');
	}
	const data = value as Record<string, unknown>;
	const user = data.user;
	if (!user || typeof user !== 'object' || Array.isArray(user)) {
		throw new Error('invalid external user');
	}
	const profile = user as Record<string, unknown>;
	if (!isValidUserId(data.user_id) ||
		!isSafeText(profile.name, 200) ||
		!isSafeText(profile.screen_name, 50) ||
		!isSafeText(data.external_reason ?? '', 1000)) {
		throw new Error('invalid external block request');
	}
	return {
		user_id: data.user_id,
		user: { name: profile.name, screen_name: profile.screen_name },
		reason: ReasonExternal,
		external_reason: typeof data.external_reason === 'string' ? data.external_reason : undefined,
	};
}

////////////////////////////////////////////////// EXTERNAL MESSAGE HANDLING //////////////////////////////////////////////////

const [blockActionV1, blockAction, registerAction] = ['BLOCK', 'block_user', 'register'];

api.runtime.onMessageExternal.addListener((m, s, r) => {
	let response: MessageResponse;
	void writeLocalData(async () => {
		const message = m;
		const sender = s;
		const refid = RefId();
		console.debug(logstr, refid, 'external message received', sender.id);
		try {
	const storedIntegrationState = await api.storage.local.get({ integrations: {}, integrationConsent: null, ...StartupConsentDefaults });
		const integrations = storedIntegrationState.integrations as {
			[id: string]: Integration;
		};
		const senderId = sender.id ?? '';
	if (!senderId || !hasStartupConsent(storedIntegrationState) || !isCurrentIntegrationConsent(storedIntegrationState.integrationConsent)) {
			response = { status: ErrorStatus, message: 'integration consent required' } as ErrorResponse;
			return;
		}
		if (!Object.prototype.hasOwnProperty.call(integrations, senderId)) {
			if (message?.action === registerAction) {
				//External extension wants to register
				const reg_request = message as RegisterRequest;
				if (typeof reg_request.name !== 'string' || !reg_request.name.trim() || reg_request.name.length > 100) {
					response = { status: ErrorStatus, message: 'invalid integration name' } as ErrorResponse;
					return;
				}
				integrations[senderId] = {
					name: reg_request.name,
					state: IntegrationStateDisabled,
				};
				await api.storage.local.set({ integrations });
				response = {
					status: SuccessStatus,
					result: 'integration registered',
				} as SuccessResponse;
				console.debug(
					logstr,
					refid,
					'registered a disabled integration',
				);
				return;
			}
			response = { status: ErrorStatus, message: 'extension not allowed' } as ErrorResponse;
			return;
		}
		if (
			integrations[senderId]?.state !== IntegrationStateReceiveOnly &&
			integrations[senderId]?.state !== IntegrationStateSendAndReceive
		) {
			response = {
				status: ErrorStatus,
				message: 'extension disabled or not allowed to send messages',
			} as ErrorResponse;
			return;
		}

			switch (message?.action) {
				case blockActionV1:
					const blockV1Message = message as {
						user_id: string;
						name: string;
						screen_name: string;
						reason: string;
					};
					if (!isValidUserId(blockV1Message.user_id) || !isSafeText(blockV1Message.name, 200) || !isSafeText(blockV1Message.screen_name, 50) || !isSafeText(blockV1Message.reason, 1000)) {
						throw new Error('invalid external block request');
					}
					const userV1: BlockUser = {
						user_id: blockV1Message.user_id,
						user: {
							name: blockV1Message.name,
							screen_name: blockV1Message.screen_name,
						},
						reason: ReasonExternal,
						external_reason: blockV1Message.reason,
					};
					// External senders cannot attest which signed-in account initiated the request.
					await AddUserToQueue(userV1);
					response = {
						status: SuccessStatus,
						result: 'held for manual review (account unknown)',
					} as SuccessResponse;
					break;

				case blockAction:
					const blockMessage = parseExternalBlockUser(message?.data);
					// External senders cannot attest which signed-in account initiated the request.
					await AddUserToQueue(blockMessage);
					response = {
						status: SuccessStatus,
						result: 'held for manual review (account unknown)',
					} as SuccessResponse;
					break;

				default:
					console.error(logstr, refid, 'unknown external action received');
					response = { status: ErrorStatus, message: 'unknown action' } as ErrorResponse;
			}
		} catch (_e) {
			const e = _e as Error;
			console.error(
				logstr,
				refid,
				'unexpected error caught during',
				message?.action,
				'action',
				e,
			);
			response = {
				status: ErrorStatus,
				message: e.message ?? 'unknown error',
			} as ErrorResponse;
		}
		console.debug(logstr, refid, 'external response status:', response.status);
	}).finally(() => r(response));
	return true;
});
