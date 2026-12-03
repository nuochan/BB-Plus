import { BlockCounter } from './models/block_counter';
import { QueueConsumer } from './models/queue_consumer';
import {
	api,
	DefaultOptions,
	logstr,
	Headers,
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
	EscapeHtml,
	FormatLegacyName,
	IsUserLegacyVerified,
	MakeToast,
	RemoveUserBlockHistory,
	QueueClaimNext,
	QueueBegin,
	QueueFinish,
	QueuePush,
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
} from './utilities';

import { isCurrentIntegrationConsent } from './models/integration_consent';

// TODO: tbh this file shouldn't even exist anymore and should be
// split between content/startup.ts and utilities.ts

// Define constants that shouldn't be exported to the rest of the addon
const blockCounter = new BlockCounter(api.storage.local);
const blockCache: Set<string> = new Set();
let queueChangedDuringClaim = false;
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

// Keep the CSRF fallback and filter both existing and incoming headers.
export async function SetHeaders(headers: { [k: string]: string }) {
	const items = await api.storage.local.get({ headers: {}, canLoad: false });
	if (items.canLoad !== true) return;
	const filtered: Record<string, string> = {};
	for (const [header, value] of [...Object.entries(items.headers ?? {}), ...Object.entries(headers ?? {})]) {
		const normalized = header.toLowerCase();
		if ((Headers.includes(normalized) || normalized === 'x-csrf-token') &&
			typeof value === 'string' && value.length <= 8192) {
			filtered[normalized] = value;
		}
	}
	await api.storage.local.set({ headers: filtered });
}

// Passing the method itself loses its `this` binding; every call then throws
// and the caches are never cleared.
setInterval(() => blockCache.clear(), 10 * 60e3); // clear the cache every 10 minutes
// this is just here so we don't double add users unnecessarily (and also overwrite name)
setInterval(() => UnblockCache.clear(), 10 * 60e3);

const twitterWindowRegex = /^https?:\/\/(?:\w+\.)?(?:twitter|x)\.com(?=$|\/)/;

async function unblockUser(
	user: { name: string; screen_name: string },
	user_id: string,
	reason: number,
	attempt: number = 1,
) {
	if ((await api.storage.local.get({ canLoad: false })).canLoad !== true) return;
	UnblockCache.add(user_id);
	api.storage.sync.get({ unblocked: {} }).then(items => {
		items.unblocked[String(user_id)] = user.screen_name;
		api.storage.sync.set(items);
	});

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
		if (config.mute) {
			url += 'mutes/users/destroy.json';
		} else {
			url += 'blocks/destroy.json';
		}

		api.storage.local
			.get({ headers: null })
			.then(items => items.headers as { [k: string]: string })
			.then((req_headers: { [k: string]: string }) => {
				const body = `user_id=${user_id}`;
				const headers: { [k: string]: string } = {
					'content-length': body.length.toString(),
					'content-type': 'application/x-www-form-urlencoded',
				};

				for (const header of Headers) {
					if (req_headers[header]) {
						headers[header] = req_headers[header];
					}
				}

				// attempt to manually set the csrf token to the current active cookie
				const csrf = CsrfTokenRegex.exec(document.cookie);
				if (csrf) {
					headers['x-csrf-token'] = csrf[1];
				} else {
					// default to the request's csrf token
					headers['x-csrf-token'] = req_headers['x-csrf-token'];
				}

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
					.then(response => {
						if (response.status === 403) {
							// user has been logged out, we need to stop queue and re-add
							MakeToast(
								`could not un${config.mute ? 'mute' : 'block'} @${
									user.screen_name
								}, you may have been logged out.`,
								config,
							);
							console.log(
								logstr,
								`user is logged out, failed to un${
									config.mute ? 'mute' : 'block'
								} user.`,
							);
						} else if (response.status === 404) {
							// notice the wording here is different than the blocked 404. the difference is that if the user
							// is unbanned, they will still be blocked and we want the user to know about that
							MakeToast(
								`could not un${config.mute ? 'mute' : 'block'} @${
									user.screen_name
								}, user has been suspended or no longer exists.`,
								config,
							);
							console.log(
								logstr,
								`failed to un${config.mute ? 'mute' : 'block'} ${FormatLegacyName(
									user,
								)}, user no longer exists`,
							);
						} else if (response.status >= 300) {
							MakeToast(
								`could not un${config.mute ? 'mute' : 'block'} @${
									user.screen_name
								}, twitter gave an unfamiliar response code.`,
								config,
							);
							console.error(
								logstr,
								`failed to un${config.mute ? 'mute' : 'block'} ${FormatLegacyName(
									user,
								)}:`,
								user,
								response,
							);
						} else {
							RemoveUserBlockHistory(user_id).catch(e => console.error(logstr, e));
							console.log(
								logstr,
								`un${config.mute ? 'mut' : 'block'}ed ${FormatLegacyName(user)}`,
							);
							MakeToast(
								`un${config.mute ? 'mut' : 'block'}ed @${
									user.screen_name
								}, they won't be ${config.mute ? 'mut' : 'block'}ed again.`,
								config,
							);
						}
					})
					.catch(error => {
						if (attempt < 3) {
							unblockUser(user, user_id, reason, attempt + 1).catch(() => console.error(logstr, 'unblock retry failed'));
						} else {
							console.error(
								logstr,
								`failed to un${config.mute ? 'mute' : 'block'} ${FormatLegacyName(
									user,
								)}:`,
								user,
								error,
							);
						}
					});
			});
	});
}

const UserBlockedEvent = 'UserBlockedEvent';
const UserLogoutEvent = 'UserLogoutEvent';
api.storage.local.onChanged.addListener(items => {
	// we're using local storage as a really dirty event driver
	// TODO: replace this with chrome.tabs.sendmessage at some point. (requires adding tabs permission)

	// Consent granted while this page is open: start work that was queued
	// before it, which the guarded wake above left alone. Only an X page can
	// dispatch, so extension pages must not start a consumer that would claim a
	// row and then release it as an "unexpected url".
	if (items.canLoad?.newValue === true && twitterWindowRegex.test(window.location.href)) {
		consumer.start();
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
		switch (e.type) {
			case MessageEvent:
				if (config.showBlockPopups) {
					MakeToast(e.message, config, e.options);
				}
				break;

			case UserBlockedEvent:
				if (config.showBlockPopups) {
					const event = e as BlockUser;
					const { user, user_id, reason } = event;
					const name =
						user.name.length > 25
							? user.name.substring(0, 23).trim() + '...'
							: user.name;
					const b = document.createElement('button');
					b.innerText = 'undo';
					b.onclick = () => {
						unblockUser(user, user_id, reason).catch(() => console.error(logstr, 'unblock failed'));
						const parent = b.parentNode as ParentNode;
						parent.removeChild(b);
					};
					const span = document.createElement('span');
					span.appendChild(
						document.createTextNode(
							`${config.mute ? 'mut' : 'block'}ed ${EscapeHtml(name)} (`,
						),
					);
					span.appendChild(
						((): HTMLAnchorElement => {
							const screen_name = EscapeHtml(user.screen_name); // this shouldn't really do anything, but can't be too careful
							const a = document.createElement('a');
							a.href = '/' + screen_name;
							a.innerText = '@' + screen_name;
							return a;
						})(),
					);
					span.appendChild(document.createTextNode(')'));
					MakeToast('', config, { elements: [span, b] });
				}
				break;

			case UserLogoutEvent:
				if (config.showBlockPopups) {
					MakeToast(
						`You have been logged out, and ${
							config.mute ? 'mut' : 'block'
						}ing has been paused.`,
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
				const p = document.createElement('p');
				p.appendChild(
					document.createTextNode(
						'an error occurred! check the console and create an issue on ',
					),
				);
				p.appendChild(
					((): HTMLAnchorElement => {
						const a = document.createElement('a');
						a.href = 'https://github.com/nuochan/BB-Plus/issues';
						a.innerText = 'GitHub';
						return a;
					})(),
				);
				MakeToast('', config, { error: true, elements: [p] });
				break;

			default:
				console.error(logstr, 'unknown multitab event occurred:', e);
		}
	});
});

// Dispatching a queued action needs startup consent, and the consumer claims
// rows before it dispatches them. A wake that arrives before consent must
// therefore be ignored rather than claimed: the canLoad listener in the storage
// handler starts the consumer once consent is granted, so nothing is stranded.
function wakeQueueConsumer() {
	queueChangedDuringClaim = true;
	void api.storage.local
		.get({ canLoad: false })
		.then(({ canLoad }) => {
			if (canLoad !== true) {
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
	if ((await api.storage.local.get({ canLoad: false })).canLoad !== true) {
		throw new Error('startup consent required');
	}

	let claim: QueueClaim;
	queueChangedDuringClaim = false;
	try {
		claim = await QueueClaimNext();
	} catch (error) {
		console.error(logstr, 'could not claim a queued action. The consumer will retry.', error);
		return false;
	}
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
		return await blockUser(claim.user, claim.token);
	} catch (error) {
		console.error(logstr, 'unexpected error while processing the queue', error);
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
api.storage.local.get({ canLoad: false }).then(({ canLoad }) => {
	if (canLoad) consumer.start();
}).catch(error => console.error(logstr, 'could not check consent before starting queue', error));

const CsrfTokenRegex = /ct0=\s*(\w+)(?:;|$)/;
const RequestTimeoutMs = 30_000;

async function blockUser(user: BlockUser, token: string): Promise<boolean> {
	const match = window.location.href.match(twitterWindowRegex);
	if (!match) {
		await QueueFinish(token, { kind: 'release' });
		throw new Error('unexpected or incorrectly formatted url');
	}

	const [settings, local] = await Promise.all([
		api.storage.sync.get(DefaultOptions),
		api.storage.local.get({ canLoad: false, headers: {}, mxgaWhitelist: [] }),
	]);
	const config = settings as Config;
	if (local.canLoad !== true) {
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
	const url = base + (config.mute ? 'mutes/users/create.json' : 'blocks/create.json');
	const verb = config.mute ? 'mute' : 'block';
	const storedHeaders = local.headers as Record<string, string> | null;
	const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
	for (const header of Headers) {
		if (storedHeaders?.[header]) headers[header] = storedHeaders[header];
	}
	const csrf = CsrfTokenRegex.exec(document.cookie)?.[1] ?? storedHeaders?.['x-csrf-token'];
	if (csrf) headers['x-csrf-token'] = csrf;

	const sendBy = await QueueBegin(token);
	if (sendBy === null || Date.now() >= sendBy) {
		await QueueFinish(token, { kind: 'release' });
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
	try {
		response = await fetch(url, {
			body: new URLSearchParams({ user_id: user.user_id }),
			headers,
			method: 'POST',
			credentials: 'include',
			redirect: 'error',
			signal: abort.signal,
		});
		if (response.ok) {
			const result: unknown = await response.json();
			if (!result || typeof result !== 'object' || Array.isArray(result) ||
				'error' in result || 'errors' in result) {
				throw new Error('X returned an unconfirmed action result');
			}
			const { id_str, rest_id, id } = result as Record<string, unknown>;
			const resultId = id_str ?? rest_id ?? (typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id);
			if (resultId !== user.user_id) {
				throw new Error('X did not confirm the queued account ID');
			}
		}
	} catch (error) {
		await finish({ kind: 'hold' });
		throw error;
	} finally {
		clearTimeout(timeout);
	}

	if (response.status === 403 || response.status === 401) {
		await api.storage.local.set({ headers: {}, [EventKey]: { type: UserLogoutEvent } });
		await finish({ kind: 'release' });
		consumer.stop();
		console.log(logstr, 'user is logged out, queue consumer has been halted.');
		return false;
	}
	if (response.status === 404) {
		await finish({ kind: 'record', state: HistoryStateGone });
		console.log(logstr, `could not ${verb} ${FormatLegacyName(user.user)}, user no longer exists`);
		return false;
	}
	if (response.status === 429) {
		const retryAt = consumer.cooldownUntil();
		await finish({ kind: 'release', retryAt });
		consumer.deferUntil(retryAt);
		console.warn(logstr, `rate limited by x.com, retained ${FormatLegacyName(user.user)} in the queue.`);
		return false;
	}
	if (!response.ok) {
		await finish({ kind: 'hold' });
		throw new Error(`The ${verb} returned HTTP ${response.status}. Its outcome requires review.`);
	}

	await finish({ kind: 'record', state: HistoryStateBlocked });
	blockCounter.increment();
	console.log(
		logstr,
		`${config.mute ? 'mut' : 'block'}ed ${FormatLegacyName(user.user)} due to ${
			ReasonMap?.[user.reason] ?? user?.external_reason
		}.`,
	);
	await api.storage.local.set({
		[EventKey]: { type: UserBlockedEvent, ...user },
	}).catch(error => console.error(logstr, 'could not notify tabs of the completed action', error));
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

	if (await isMxgaWhitelisted(String(user.rest_id))) {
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
				if (
					// group for skip-verified option
					config.skipVerified &&
					(await IsUserLegacyVerified(user.rest_id, getScreenName(user)))
				) {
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

	if (done) {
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
		.get({ integrations: {}, integrationConsent: null })
		.then(
			items =>
				items as {
					integrations: { [id: string]: { name: string; state: number } };
					integrationConsent: unknown;
				},
		)
		.then(async items => {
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
					const message = { action: 'check_twitter_user', data: user, refid };
					console.debug(logstr, refid, 'sending integration request');
					const response = (await api.runtime.sendMessage(
						extensionId,
						message,
					)) as MessageResponse;
					console.debug(logstr, refid, 'integration response status', response?.status);

					if (response?.status !== SuccessStatus) {
						console.error(
							logstr,
							refid,
							'received a non-success status from',
							integration.name,
							response,
						);
						return;
					}

					const successResponse = response as SuccessResponse;
					const result = successResponse.result as ExternalBlockResponse;
					if (result.block) {
						queueBlockUser(user, String(user.rest_id), ReasonExternal, result.reason);
						return;
					}
				} catch (_e) {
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

			if (updateIntegrations) {
				api.storage.local.set({ integrations });
			}
		})
		.catch(e =>
			// this error should basically be unreachable
			console.error(logstr, 'an unexpected error occurred while processing integrations:', e),
		);
}
