import { actorCookie, authorized, documentBinding, pin, accountState } from './models/account';
import { DefaultPacing } from './models/pacing';
import { parseServerResetDeadline } from './models/unsafe_pacing';
import { QueueConsumer } from './models/queue_consumer';
import { hasStartupConsent, StartupConsentDefaults, StartupConsentVersion } from './models/startup_consent';
import {
	api,
	DefaultOptions,
	logstr,
	ReasonBlueVerified,
	ReasonBusinessVerified,
	ReasonMap,
	ErrorEvent,
	EventKey,
	MessageEvent,
	ReasonPromoted,
	HistoryStateBlocked,
	HistoryStateGone,
	QueueReadyEvent,
	SuccessStatus,
	ReasonExternal,
	IntegrationStateDisabled,
	IntegrationStateReceiveOnly,
	IntegrationStateSendOnly,
	IntegrationStateSendAndReceive,
	ReasonDisallowedWordsOrEmojis,
	ReasonUsingBlueFeatures,
	ReasonUsingGrok,
	ReasonGovernmentVerified,
	SoupcanExtensionId,
} from './constants';

import {
	commafy,
	FormatLegacyName,
	IsUserLegacyVerified,
	MakeToast,
	RemoveUserBlockHistory,
	QueueClaimNext,
	QueueBegin,
	QueueFinish,
	QueuePush,
	tripUnsafePacingBreaker,
	RefId,
	getUserName,
	getScreenName,
	FormatBlueBlockerUser,
	isFollowing,
	isFollowedBy,
	isBlocking,
	isMuting,
	isBlueVerified,
	getVerifiedType,
	getAffiliateLabelType,
	exceedsFollowerThreshold,
	isBlockableVerifiedType,
	updateSafelist,
} from './utilities';

import { integrationAccount, isCurrentIntegrationConsent } from './models/integration_consent';
import { buildTemplateParts, en, resolveActiveLocale, t } from './i18n/index';
import type { MessageKey } from './i18n/index';

// TODO: tbh this file shouldn't even exist anymore and should be
// split between content/startup.ts and utilities.ts

// Define constants that shouldn't be exported to the rest of the addon
const blockCache: Set<string> = new Set();
let queueChangedDuringClaim = false;
let localDataGeneration = 0;
export const UnblockCache: Set<string> = new Set();

// MXGA whitelist imported by the user, kept in local storage because the sync
// quota cannot hold thousands of entries. Cached as a Set for lookup; the
// listener invalidates it after an import.
let mxgaWhitelistCache: Promise<Set<string>> | null = null;

function loadMxgaWhitelist(): Promise<Set<string>> {
	if (!mxgaWhitelistCache) {
		mxgaWhitelistCache = api.storage.local
			.get({ mxgaWhitelist: [] })
			.then(items => new Set<string>((items.mxgaWhitelist as string[]) ?? []))
			.catch(error => {
				// A failed read must not stop blocking or produce an unhandled
				// rejection; treat it as an empty safelist and retry next change.
				console.error(logstr, 'could not read the imported MXGA safelist', error);
				mxgaWhitelistCache = null;
				return new Set<string>();
			});
	}
	return mxgaWhitelistCache;
}

async function isMxgaWhitelisted(userId: string): Promise<boolean> {
	return (await loadMxgaWhitelist()).has(userId);
}

api.storage.local.onChanged.addListener(items => {
	if (items.hasOwnProperty('mxgaWhitelist')) {
		mxgaWhitelistCache = null;
	}
});

const CsrfTokenRegex = /(?:^|;\s*)ct0=(\w+)(?:;|$)/;
let actionSession: { epoch: symbol; headers: Record<string, string> } | undefined;

export function clearActionHeaders() {
	if (!actionSession) return;
	actionSession = undefined;
	consumer.stop();
}

export function checkActor() {
	const actor = actorCookie(document.cookie);
	const binding = documentBinding();
	if (binding && actor !== binding.actor) {
		clearActionHeaders();
		void api.runtime.sendMessage({ action: 'pause-account', binding }).catch(() => {});
	}
	return actor;
}

export function hasCurrentSession(): boolean {
	return Boolean(getActionHeaders(false));
}

function getActionHeaders(invalidate = true): Record<string, string> | undefined {
	if (!actionSession || checkActor() !== documentBinding()?.actor) return;
	const cookieToken = CsrfTokenRegex.exec(document.cookie)?.[1];
	if (cookieToken !== actionSession.headers['x-csrf-token']) {
		if (invalidate) clearActionHeaders();
		return;
	}
	return actionSession.headers;
}

// Keep one complete set from this tab, so a partial result cannot combine
// credentials from different sessions. The browser supplies the cookies.
export async function SetHeaders(headers: { [k: string]: string }) {
	const generation = localDataGeneration;
	const items = await accountState();
	if (!hasStartupConsent(items) || generation !== localDataGeneration) return;
	const actor = checkActor();
	if (!authorized(items.activeAccount, items)) return;
	if (items.activeAccount.actor !== actor) {
		await api.runtime.sendMessage({ action: 'pause-account', binding: items.activeAccount });
		return;
	}
	if (!pin(items.activeAccount)) return;
	const allowed = ['authorization', 'x-csrf-token', 'x-twitter-active-user', 'x-twitter-auth-type'];
	const filtered: Record<string, string> = {};
	for (const [header, value] of Object.entries(headers ?? {})) {
		const normalized = header.toLowerCase();
		if (allowed.includes(normalized) && typeof value === 'string' && value.length <= 8192) {
			filtered[normalized] = value;
		}
	}
	const cookieToken = CsrfTokenRegex.exec(document.cookie)?.[1];
	const observedToken = filtered['x-csrf-token'];
	if (!filtered.authorization || !observedToken || observedToken !== cookieToken) return;
	const previous = getActionHeaders();
	const epoch = previous && previous['x-csrf-token'] === observedToken && previous.authorization === filtered.authorization
		? actionSession!.epoch : Symbol();
	actionSession = { epoch, headers: filtered };
	if (!previous) wakeQueueConsumer();
	return true;
}

// Passing the method itself loses its `this` binding; every call then throws
// and the caches are never cleared.
setInterval(() => blockCache.clear(), 10 * 60e3); // clear the cache every 10 minutes
// this is just here so we don't double add users unnecessarily (and also overwrite name)
setInterval(() => UnblockCache.clear(), 10 * 60e3);

const twitterWindowRegex = /^https?:\/\/(?:\w+\.)?(?:twitter|x)\.com(?=$|\/)/;

function sameSession(epoch: symbol) {
	return Boolean(getActionHeaders()) && actionSession?.epoch === epoch;
}

async function unblockUser(
	epoch: symbol,
	user: { name: string; screen_name: string },
	user_id: string,
	mute: boolean,
	attempt: number = 1,
) {
	if (!authorized(documentBinding(), await accountState())) return;
	if (!sameSession(epoch)) return;
	const action = mute ? 'mute' : 'block';
	UnblockCache.add(user_id);
	void updateSafelist({ kind: 'manual-add', entries: [[String(user_id), user.screen_name]] })
		.catch(async () => {
			UnblockCache.delete(user_id);
			const config = await api.storage.sync.get(DefaultOptions) as Config;
			MakeToast(t(resolveActiveLocale(config.language), 'toast.safelistSaveFailed'), config, { warn: true });
		}).catch(error => console.error(logstr, 'could not show the safelist error', error));

	const match = window.location.href.match(twitterWindowRegex);

	if (!match) {
		throw new Error('unexpected or incorrectly formatted url');
	}

	const root: string = match[0];
	let url: string = '';

	if (root.includes('tweetdeck')) {
		url = 'https://api.x.com/1.1/';
	} else {
		url = `${root}/i/api/1.1/`;
	}

	api.storage.sync.get(DefaultOptions).then(_config => {
		const config = _config as Config;
		if (mute) {
			url += 'mutes/users/destroy.json';
		} else {
			url += 'blocks/destroy.json';
		}

		api.storage.local
			.get({ ...StartupConsentDefaults, activeAccount: null })
			.then(items => {
				if (!hasStartupConsent(items) || items.activeAccount?.session !== documentBinding()?.session) return;
				const reqHeaders = getActionHeaders();
				if (!reqHeaders || !sameSession(epoch)) {
					MakeToast(t(resolveActiveLocale(config.language), 'toast.reloadSession'), config, { warn: true });
					return;
				}
				const body = `user_id=${user_id}`;
				const headers: { [k: string]: string } = {
					...reqHeaders,
					'content-type': 'application/x-www-form-urlencoded',
				};

				const options: {
					body: string;
					headers: { [k: string]: string };
					method: string;
					credentials: RequestCredentials;
				} = {
					body,
					headers,
					method: 'POST',
					credentials: 'include',
				};
				fetch(url, options)
					.then(async response => {
						const locale = resolveActiveLocale(config.language);
						if (!sameSession(epoch) && !response.ok) return;
						if (response.status === 401 || response.status === 403) {
							clearActionHeaders();
							void tripUnsafePacingBreaker('auth');
							// user has been logged out, we need to stop queue and re-add
							MakeToast(
								t(locale, mute ? 'toast.undoLoggedOutMute' : 'toast.undoLoggedOutBlock', {
									screenName: user.screen_name,
								}),
								config,
							);
							console.log(
								logstr,
								`user is logged out, failed to un${
									mute ? 'mute' : 'block'
								} user.`,
							);
						} else if (response.status === 429) {
							const retryAt = Math.max(
								consumer.cooldownUntil(),
								parseServerResetDeadline(response.headers) ?? 0,
							);
							void tripUnsafePacingBreaker('rate', retryAt);
							consumer.deferUntil(retryAt);
							MakeToast(
								t(locale, mute ? 'toast.undoHttpErrorMute' : 'toast.undoHttpErrorBlock', {
									screenName: user.screen_name,
								}),
								config,
							);
							console.warn(
								logstr,
								`rate limited while attempting to un${mute ? 'mute' : 'block'} ${FormatLegacyName(user)}`,
							);
						} else if (response.status === 404) {
							MakeToast(
								t(locale, mute ? 'toast.undoGoneMute' : 'toast.undoGoneBlock', {
									screenName: user.screen_name,
								}),
								config,
							);
							console.log(
								logstr,
								`failed to un${mute ? 'mute' : 'block'} ${FormatLegacyName(
									user,
								)}, X returned HTTP 404`,
							);
						} else if (response.status >= 300) {
							MakeToast(
								t(locale, mute ? 'toast.undoHttpErrorMute' : 'toast.undoHttpErrorBlock', {
									screenName: user.screen_name,
								}),
								config,
							);
							console.error(
								logstr,
								`failed to un${mute ? 'mute' : 'block'} ${FormatLegacyName(
									user,
								)}:`,
								user,
								response,
							);
						} else {
							const result: unknown = await response.json().catch(() => null);
							if (confirmedActionAccount(result) !== user_id) {
								if (!sameSession(epoch)) return;
								MakeToast(t(locale, 'toast.undoNotConfirmed'), config, { warn: true });
								return;
							}
							RemoveUserBlockHistory(user_id, action).catch(e => console.error(logstr, e));
							if (!sameSession(epoch)) return;
							console.log(
								logstr,
								`un${mute ? 'mut' : 'block'}ed ${FormatLegacyName(user)}`,
							);
							MakeToast(
								t(locale, mute ? 'toast.undoSuccessMute' : 'toast.undoSuccessBlock', {
									screenName: user.screen_name,
								}),
								config,
							);
						}
					}, error => {
						if (!sameSession(epoch)) return;
						if (attempt < 3) {
							unblockUser(epoch, user, user_id, mute, attempt + 1).catch(() => console.error(logstr, 'unblock retry failed'));
						} else {
							console.error(
								logstr,
								`failed to un${mute ? 'mute' : 'block'} ${FormatLegacyName(
									user,
								)}:`,
								user,
								error,
							);
						}
					}).catch(error => console.error(logstr, 'could not handle the Undo response', error));
			});
	});
}

function showCompletedAction(
	epoch: symbol,
	{ user, user_id }: BlockUser,
	config: Config,
	effectiveAction: HistoryAction,
) {
	const locale = resolveActiveLocale(config.language);
	const isMute = effectiveAction === 'mute';
	const name = user.name.length > 25 ? user.name.substring(0, 23).trim() + '...' : user.name;
	const undo = document.createElement('button');
	undo.textContent = t(locale, 'toast.undo');
	undo.onclick = () => {
		unblockUser(epoch, user, user_id, isMute).catch(() => console.error(logstr, 'unblock failed'));
		undo.remove();
	};
	const account = document.createElement('a');
	account.href = '/' + encodeURIComponent(user.screen_name);
	account.textContent = '@' + user.screen_name;
	const span = document.createElement('span');
	span.append(
		...buildTemplateParts(
			t(locale, isMute ? 'toast.mutedUser' : 'toast.blockedUser'),
			{ name },
			{ account },
		),
	);
	MakeToast('', config, { elements: [span, undo] });
}

const UserLogoutEvent = 'UserLogoutEvent';
api.storage.local.onChanged.addListener(items => {
	if (items.activeAccount && items.activeAccount.newValue?.session !== documentBinding()?.session) {
		clearActionHeaders();
		blockCache.clear();
		UnblockCache.clear();
	}
	// we're using local storage as a really dirty event driver
	// TODO: replace this with chrome.tabs.sendmessage at some point. (requires adding tabs permission)

	// Consent granted while this page is open: start work that was queued
	// before it, which the guarded wake above left alone. Only an X page can
	// dispatch, so extension pages must not start a consumer that would claim a
	// row and then release it as an "unexpected url".
	if (items.startupConsentVersion && twitterWindowRegex.test(window.location.href)) {
		if (items.startupConsentVersion.newValue === StartupConsentVersion) wakeQueueConsumer();
		else {
			localDataGeneration++;
			clearActionHeaders();
			blockCache.clear();
			UnblockCache.clear();
		}
	}

	if (!items.hasOwnProperty(EventKey)) {
		return;
	}
	const e = items[EventKey].newValue;
	if (!e) return;
	if (e.type === QueueReadyEvent) {
		wakeQueueConsumer();
		return;
	}
	console.debug(logstr, 'received multi-tab event:', e);

	api.storage.sync.get(DefaultOptions).then(options => {
		const config = options as Config;
		const locale = resolveActiveLocale(config.language);
		switch (e.type) {
			case MessageEvent:
				if (config.showBlockPopups) {
					const localizedMessage =
						typeof e.messageKey === 'string' && e.messageKey in en
							? t(locale, e.messageKey as MessageKey, e.messageParams)
							: e.message;
					MakeToast(localizedMessage, config, e.options);
				}
				break;

			case UserLogoutEvent:
				clearActionHeaders();
				if (config.showBlockPopups) {
					MakeToast(
						t(locale, config.mute ? 'toast.loggedOutMutingPaused' : 'toast.loggedOutBlockingPaused'),
						config,
						{
							warn: true,
						},
					);
				}
				break;

			case ErrorEvent:
				// skip checking options, since errors should always be shown
				if (e.message) {
					console.error(logstr, e.message, e);
				}
				if (typeof e.messageKey === 'string' && e.messageKey in en) {
					MakeToast(t(locale, e.messageKey as MessageKey, e.messageParams), config, { error: true });
					break;
				}
				const p = document.createElement('p');
				const github = document.createElement('a');
				github.href = 'https://github.com/nuochan/BB-Plus/issues';
				github.textContent = 'GitHub';
				p.append(
					...buildTemplateParts(
						t(locale, 'toast.errorReport'),
						{},
						{ github },
					),
				);
				MakeToast('', config, { error: true, elements: [p] });
				break;

			default:
				console.error(logstr, 'unknown multitab event occurred:', e);
		}
	});
});

// Only an accepted X tab with current request headers can acquire the queue
// consumer lease. A tab without a usable session must leave other tabs free.
function wakeQueueConsumer() {
	queueChangedDuringClaim = true;
	void api.storage.local
		.get(StartupConsentDefaults)
		.then(items => {
			if (!hasStartupConsent(items) || !twitterWindowRegex.test(window.location.href) || !getActionHeaders()) {
				return;
			}
			consumer.start();
		})
		.catch(error =>
			console.error(logstr, 'could not check consent before waking the queue consumer', error),
		);
}

function queueBlockUser(
	user: BlueBlockerUser,
	user_id: string,
	reason: number,
	external_reason: string | null = null,
) {
	if (blockCache.has(user_id)) {
		return;
	}
	blockCache.add(user_id);

	const blockUser: BlockUser = {
		user_id,
		reason,
		user: {
			name: getUserName(user),
			screen_name: getScreenName(user),
		},
	};

	if (external_reason) {
		blockUser.external_reason = external_reason;
	}

	QueuePush(blockUser)
		.then(wakeQueueConsumer)
		.then(() => api.storage.sync.get(DefaultOptions))
		.then(config => config as Config)
		.then(config =>
			console.log(
				logstr,
				`queued ${FormatBlueBlockerUser(user)} for a ${
					config.mute ? 'mute' : 'block'
				} due to ${ReasonMap[reason]}.`,
			),
		)
		.catch(e => {
			// Never let a failed enqueue surface as an unhandled rejection.
			blockCache.delete(user_id);
			console.error(logstr, `failed to queue ${FormatBlueBlockerUser(user)}`, e);
		});
}

async function checkBlockQueue(): Promise<boolean> {
	const generation = localDataGeneration;
	if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults))) {
		throw new Error('startup consent required');
	}
	if (!getActionHeaders()) return false;

	const epoch = actionSession!.epoch;
	let claim: QueueClaim;
	queueChangedDuringClaim = false;
	try {
		claim = await QueueClaimNext();
	} catch (error) {
		console.error(logstr, 'could not claim a queued action. The consumer will retry.', error);
		return false;
	}
	if (generation !== localDataGeneration) return false;
	if (claim.status === 'empty') {
		// The queue may have changed after the worker observed it was empty.
		if (!queueChangedDuringClaim) consumer.stop();
		return false;
	}
	if (claim.status === 'waiting') {
		consumer.deferUntil(claim.retryAt);
		return false;
	}

	try {
		return await blockUser(epoch, claim.user, claim.token, claim.unpaced === true, claim.effectiveAction);
	} catch (error) {
		console.error(logstr, 'unexpected error while processing the queue', error);
		if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults)) || generation !== localDataGeneration) return false;
		await api.storage.local.set({
			[EventKey]: {
				type: ErrorEvent,
				message: 'could not process the queued action. Review the Queue page before retrying.',
			},
		}).catch(e => console.error(logstr, 'could not report the queue error', e));
		consumer.stop();
		return false;
	}
}

const consumer = new QueueConsumer(api.storage.local, checkBlockQueue);
wakeQueueConsumer();

const RequestTimeoutMs = 30_000;

function confirmedActionAccount(result: unknown): unknown {
	if (!result || typeof result !== 'object' || Array.isArray(result) || 'error' in result || 'errors' in result) {
		return undefined;
	}
	const { id_str, rest_id, id } = result as Record<string, unknown>;
	return id_str ?? rest_id ?? (typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id);
}

async function blockUser(
	epoch: symbol,
	user: BlockUser,
	token: string,
	unpaced = false,
	claimedAction?: HistoryAction,
): Promise<boolean> {
	const generation = localDataGeneration;
	const match = window.location.href.match(twitterWindowRegex);
	if (!match) {
		await QueueFinish(token, { kind: 'release' });
		throw new Error('unexpected or incorrectly formatted url');
	}

	const [settings, local] = await Promise.all([
		api.storage.sync.get(DefaultOptions),
		api.storage.local.get({ ...StartupConsentDefaults, mxgaWhitelist: [] }),
	]);
	if (generation !== localDataGeneration) return false;
	const config = settings as Config;
	if (!hasStartupConsent(local)) {
		await QueueFinish(token, { kind: 'release' });
		consumer.stop();
		return false;
	}

	if (Object.prototype.hasOwnProperty.call(config.unblocked, user.user_id) ||
		local.mxgaWhitelist.includes(user.user_id)) {
		await QueueFinish(token, { kind: 'discard' });
		return false;
	}

	const root = match[0];
	const base = root.includes('tweetdeck') ? 'https://api.twitter.com/1.1/' : `${root}/i/api/1.1/`;
	const effectiveAction: HistoryAction = unpaced && claimedAction ? claimedAction : (config.mute ? 'mute' : 'block');
	const url = base + (effectiveAction === 'mute' ? 'mutes/users/create.json' : 'blocks/create.json');
	const verb = effectiveAction;
	if (!sameSession(epoch)) {
		await QueueFinish(token, { kind: 'release' }, user.user_id);
		return false;
	}

	const sendBy = await QueueBegin(token, effectiveAction);
	const allowed = await accountState().then(state => authorized(documentBinding(), state), () => false);
	const sessionHeaders = getActionHeaders();
	if (generation !== localDataGeneration) return false;
	if (!allowed || !sessionHeaders || !sameSession(epoch) || sendBy === null || Date.now() >= sendBy) {
		await QueueFinish(token, { kind: 'release' }, user.user_id);
		return false;
	}

	const finish = async (outcome: QueueOutcome) => {
		if (!await QueueFinish(token, outcome, user.user_id)) {
			throw new Error('the queued action reservation has expired');
		}
	};
	const abort = new AbortController();
	const timeout = setTimeout(() => abort.abort(), RequestTimeoutMs);
	let response: Response;
	let body = '';
	try {
		response = await fetch(url, {
			body: new URLSearchParams({ user_id: user.user_id }),
			headers: { ...sessionHeaders, 'content-type': 'application/x-www-form-urlencoded' },
			method: 'POST',
			credentials: 'include',
			redirect: 'error',
			signal: abort.signal,
		});
		if (response.ok) body = await response.text();
	} catch {
		if (generation !== localDataGeneration) return false;
		const retryAt = Date.now() + DefaultPacing.perBlockMaxMs;
		await finish({ kind: 'hold', retryAt, ...(unpaced ? { breaker: 'transport' } : {}) });
		if (generation !== localDataGeneration) return false;
		consumer.deferUntil(retryAt);
		console.warn(logstr, 'The queued request was interrupted. Review the held account in Block Queue.');
		return false;
	} finally {
		clearTimeout(timeout);
	}
	if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults)) || generation !== localDataGeneration) return false;

	if (response.status === 403 || response.status === 401) {
		if (!sameSession(epoch)) {
			await finish({ kind: 'release' });
			return false;
		}
		clearActionHeaders();
		await api.storage.local.set({ [EventKey]: { type: UserLogoutEvent } });
		await finish({ kind: 'release', ...(unpaced ? { breaker: 'auth' } : {}) });
		consumer.stop();
		console.log(logstr, 'user is logged out, queue consumer has been halted.');
		return false;
	}
	if (response.status === 404) {
		await finish({ kind: 'record', state: HistoryStateGone });
		console.log(logstr, `could not ${verb} ${FormatLegacyName(user.user)}, X returned HTTP 404`);
		return false;
	}
	if (response.status === 429) {
		const retryAt = Math.max(
			consumer.cooldownUntil(),
			parseServerResetDeadline(response.headers) ?? 0,
		);
		await finish({ kind: 'release', retryAt, ...(unpaced ? { breaker: 'rate' } : {}) });
		consumer.deferUntil(retryAt);
		console.warn(logstr, 'rate limited by x.com. Queue delivery has paused.');
		return false;
	}
	if (!response.ok) {
		if (unpaced && response.status >= 400 && response.status < 500) {
			await finish({ kind: 'defer' });
			console.warn(
				logstr,
				`deferred ${FormatLegacyName(user.user)} to the bottom of the queue after HTTP ${response.status} during no-delay mode.`,
			);
			return true;
		}
		await finish({ kind: 'hold' });
		throw new Error(`The ${verb} returned HTTP ${response.status}. Its outcome requires review.`);
	}
	try {
		if (confirmedActionAccount(JSON.parse(body)) !== user.user_id) {
			throw new Error('X did not confirm the queued account ID');
		}
	} catch (error) {
		await finish({ kind: 'hold' });
		throw error;
	}

	await finish({ kind: 'record', state: HistoryStateBlocked, action: effectiveAction });
	if (generation !== localDataGeneration) return false;
	console.log(
		logstr,
		`${effectiveAction === 'mute' ? 'mut' : 'block'}ed ${FormatLegacyName(user.user)} due to ${
			ReasonMap?.[user.reason] ?? user?.external_reason
		}.`,
	);
	if (config.showBlockPopups && sameSession(epoch)) {
		try {
			showCompletedAction(epoch, user, config, effectiveAction);
		} catch {
			console.error(logstr, 'could not show the completed action');
		}
	}
	return true;
}

const blockableAffiliateLabels: Set<string> = new Set([]);
const blockableVerifiedTypes: Set<string> = new Set(['Business']);
export async function BlockBlueVerified(user: BlueBlockerUser, config: CompiledConfig) {
	// We're not currently adding anything to the queue so give up.
	if (config.suspendedBlockCollection) {
		return;
	}

	if (!user || user.rest_id === undefined) {
		return;
	}

	const generation = localDataGeneration;
	if (await isMxgaWhitelisted(String(user.rest_id)) || generation !== localDataGeneration) {
		// An imported MXGA whitelist outranks every other rule: the community
		// has confirmed this account as legitimate.
		return;
	}

	let formattedUserName: string;
	try {
		formattedUserName = FormatBlueBlockerUser(user);
	} catch (e) {
		// Newer payloads occasionally omit both name fields. Skipping is
		// correct: an unnamed user cannot be rendered in the history or toast.
		console.debug(logstr, 'skipped a user object without a usable name', user);
		return;
	}

	// set up this funky little function so that we can return to exit early from verified block but continue with other steps
	const done: boolean = await (async (): Promise<boolean> => {
		try {
			const verifiedType = getVerifiedType(user);
			const hasBlockableVerifiedTypes = blockableVerifiedTypes.has(verifiedType);
			const hasBlockableGovernment =
				verifiedType === 'Government' && !config.skipGovernment;
			const hasBlockableAffiliateLabels = blockableAffiliateLabels.has(
				getAffiliateLabelType(user),
			);

			// some unified logic so it's not copied in a bunch of places. log everything as debug because it'll be noisy
			if (
				// group for if the user has unblocked them previously
				// you cannot store sets in sync memory, so this will be a janky object
				config.unblocked.hasOwnProperty(String(user.rest_id))
			) {
				console.debug(
					logstr,
					`skipped user ${formattedUserName} because you un${
						config.mute ? 'mut' : 'block'
					}ed them previously.`,
				);
				return true;
			} else if (
				// group for block-following option
				!config.blockFollowing &&
				(isFollowing(user) || user.super_following)
			) {
				console.debug(logstr, `skipped user ${formattedUserName} because you follow them.`);
				return true;
			} else if (
				// group for block-followers option
				!config.blockFollowers &&
				isFollowedBy(user)
			) {
				console.debug(logstr, `skipped user ${formattedUserName} because they follow you.`);
				return true;
			} else if (isBlocking(user) || (config.mute && isMuting(user))) {
				return true;
			}

			// since we can be fairly certain all user objects will be the same, break this into a separate function
			if (verifiedType && !isBlockableVerifiedType(verifiedType, config.skipGovernment)) {
				return false;
			}

			// step 1: is user verified
			if (
				!config.skipBlueCheckmark &&
				(isBlueVerified(user) ||
					hasBlockableVerifiedTypes ||
					hasBlockableAffiliateLabels ||
					hasBlockableGovernment)
			) {
				const legacyVerified = config.skipVerified && await IsUserLegacyVerified(user.rest_id, getScreenName(user));
				if (generation !== localDataGeneration) return true;
				if (legacyVerified) {
					console.log(
						logstr,
						`did not ${
							config.mute ? 'mute' : 'block'
						} Twitter Blue verified user ${formattedUserName} because they are legacy verified.`,
					);
				} else if (
					// verified via an affiliated organization instead of blue
					config.skipAffiliated &&
					(hasBlockableAffiliateLabels || hasBlockableVerifiedTypes)
				) {
					console.log(
						logstr,
						`did not ${
							config.mute ? 'mute' : 'block'
						} Twitter Blue verified user ${formattedUserName} because they are verified through an affiliated organization.`,
					);
				} else if (
					// verified by follower count
					config.skip1Mplus &&
					exceedsFollowerThreshold(user, config.skipFollowerCount)
				) {
					console.log(
						logstr,
						`did not ${
							config.mute ? 'mute' : 'block'
						} Twitter Blue verified user ${formattedUserName} because they have over ${commafy(
							config.skipFollowerCount,
						)} followers and Elon is an idiot.`,
					);
				} else {
					const reason = hasBlockableVerifiedTypes
						? ReasonBusinessVerified
						: hasBlockableGovernment
						? ReasonGovernmentVerified
						: ReasonBlueVerified;
					queueBlockUser(user, String(user.rest_id), reason);
					return true;
				}
			}
		} catch (e) {
			console.error(logstr, e);
		}

		return false;
	})();

	if (done || generation !== localDataGeneration) {
		return;
	}

	if (config.blockForUse && user.used_blue) {
		queueBlockUser(user, String(user.rest_id), ReasonUsingBlueFeatures);
		return;
	}

	if (config.blockForGrok && user.used_grok) {
		queueBlockUser(user, String(user.rest_id), ReasonUsingGrok);
		return;
	}

	// Step 1.5: Check for disallowed words or emojis in usernames.
	const username = getUserName(user);
	if (
		config.blockDisallowedWords &&
		config.disallowedWords?.test(username.replace(/\s{2,}/g, ' '))
	) {
		queueBlockUser(user, user.rest_id, ReasonDisallowedWordsOrEmojis);
		console.log(
			logstr,
			`${
				config.mute ? 'muted' : 'blocked'
			} ${formattedUserName} for having disallowed words/emojis in their username.`,
		);
		return true;
	}

	// step 2: promoted tweets
	if (config.blockPromoted && user.promoted_tweet) {
		queueBlockUser(user, String(user.rest_id), ReasonPromoted);
		return;
	}

	// external integrations always come last and have their own error handling

	let updateIntegrations = false;
	api.storage.local
		.get({ integrations: {}, integrationConsent: null, ...StartupConsentDefaults })
		.then(
			items =>
				items as {
					integrations: { [id: string]: { name: string; state: number } };
					integrationConsent: unknown;
					startupConsentVersion: number;
				},
		)
		.then(async items => {
			if (!hasStartupConsent(items) || generation !== localDataGeneration) return;
			const integrations = items.integrations;
			if (config.soupcanIntegration) {
				// Migrate Soupcan into the new system as DISABLED: consent to the
				// old checkbox does not satisfy the current warning screen.
				updateIntegrations = true;

				integrations[SoupcanExtensionId] = {
					name: 'Soupcan',
					state: IntegrationStateDisabled,
				};

				// Set the variable so we don't loop with this batch
				config.soupcanIntegration = false;
				// Save the setting
				api.storage.sync.set({ soupcanIntegration: false });
			}

			if (!isCurrentIntegrationConsent(items.integrationConsent)) {
				if (updateIntegrations) {
					api.storage.local.set({ integrations });
				}
				console.debug(logstr, 'integrations are gated until the warning is accepted');
				return;
			}

			for (const [extensionId, integration] of Object.entries(integrations)) {
				if (
					!extensionId ||
					(integration.state !== IntegrationStateSendOnly &&
					integration.state !== IntegrationStateSendAndReceive)
				) {
					continue;
				}

				const refid = RefId();
				try {
					const current = await api.storage.local.get({ integrations: {}, integrationConsent: null, ...StartupConsentDefaults, activeAccount: null });
					if (!hasCurrentSession() || current.activeAccount?.session !== documentBinding()?.session) return;
					if (!hasStartupConsent(current) || !isCurrentIntegrationConsent(current.integrationConsent) || generation !== localDataGeneration) return;
					const state = (current.integrations as typeof integrations)[extensionId]?.state;
					if (state !== IntegrationStateSendOnly && state !== IntegrationStateSendAndReceive) continue;
					const handle = getScreenName(user);
					if (!/^[a-z0-9_]{1,15}$/i.test(handle)) return;
					const message = { action: 'check_twitter_user', data: integrationAccount(String(user.rest_id), handle), refid };
					console.debug(logstr, refid, 'sending integration request');
					const response = (await api.runtime.sendMessage(
						extensionId,
						message,
					)) as MessageResponse;
					if (generation !== localDataGeneration) return;
					console.debug(logstr, refid, 'integration response status', response?.status);

					if (response?.status !== SuccessStatus) {
						console.error(
							logstr,
							refid,
							'received a non-success status from',
							integration.name,
						);
						continue;
					}

					const successResponse = response as SuccessResponse;
					const result = successResponse.result as ExternalBlockResponse;
					if (result?.block === true) {
						const reason = typeof result.reason === 'string' ? result.reason.slice(0, 1000) : null;
						queueBlockUser(user, String(user.rest_id), ReasonExternal, reason);
						return;
					}
				} catch (_e) {
					if (generation !== localDataGeneration) return;
					const e = _e as Error;
					if (
						e.message ===
						'Could not establish connection. Receiving end does not exist.'
					) {
						updateIntegrations = true;
						integration.state = IntegrationStateDisabled;
						console.log(
							logstr,
							refid,
							'looks like',
							integration.name,
							'was uninstalled, disabling integration.',
						);
					} else {
						console.error(
							logstr,
							refid,
							`an unknown error occurred while messaging ${integration.name}:`,
							e,
						);
					}
				}
			}

			if (updateIntegrations && generation === localDataGeneration) {
				api.storage.local.set({ integrations });
			}
		})
		.catch(e =>
			// this error should basically be unreachable
			console.error(logstr, 'an unexpected error occurred while processing integrations:', e),
		);
}
