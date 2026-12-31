import { clearActionHeaders, hasCurrentSession, SetHeaders } from '../shared';
import { api, logstr, DefaultOptions, emojiRegExp, ErrorEvent, EventKey } from '../constants';
import { escapeRegExp } from '../utilities';
import { HandleInstructionsResponse } from '../parsers/instructions';
import { HandleGenericResponse } from '../parsers/generic';
import { HandleForYou } from '../parsers/timeline';
import { HandleTypeahead } from '../parsers/search';
import { HandleUnblock } from '../parsers/unblock';
import { responseBridge } from './startup';
import { HandleRecommendations, HandleUserByScreenName } from '../parsers/user';
import { hasStartupConsent, StartupConsentDefaults } from '../models/startup_consent';
import { matchEndpoint } from '../injected/match';

function compileConfig(config: Config): CompiledConfig {
	return {
		suspendedBlockCollection: config.suspendedBlockCollection,
		showBlockPopups: config.showBlockPopups,
		toastsLocation: config.toastsLocation,
		mute: config.mute,
		blockFollowing: config.blockFollowing,
		blockFollowers: config.blockFollowers,
		skipFollowingQrts: config.skipFollowingQrts,
		skipBlueCheckmark: config.skipBlueCheckmark,
		skipVerified: config.skipVerified,
		skipAffiliated: config.skipAffiliated,
		skip1Mplus: config.skip1Mplus,
		skipGovernment: config.skipGovernment,
		unblocked: config.unblocked,
		popupTimer: config.popupTimer,
		skipFollowerCount: config.skipFollowerCount,
		soupcanIntegration: config.soupcanIntegration,
		blockPromoted: config.blockPromoted,
		blockForUse: config.blockForUse,
		blockForGrok: config.blockForGrok,
		silentMode: config.silentMode,
		language: config.language,
		blockDisallowedWords: config.blockDisallowedWords,
		disallowedWords:
			config.disallowedWords.length === 0
				? null
				: new RegExp(
						config.disallowedWords
						.map(word =>
							word.match(emojiRegExp)
							? word
						: `(?:^|\\s)${escapeRegExp(word)}(?:$|\\s)`,
					)
					.join('|'),
					'i',
				),
	} as CompiledConfig;
}

// Unknown operations that can still carry users. This is deliberately broad:
// X renames GraphQL operations without notice, and the shape-based parser is
// the fallback that keeps blocking alive across those renames.
const TimelineLikeOperation = /(Timeline|Tweets|Tweet|Follow|Search|UserBy|Recommend|List|Community)/i;

function handleInstructions(
	e: CustomEvent<BlueBlockerEvent>,
	body: unknown,
	config: CompiledConfig,
) {
	if (HandleInstructionsResponse(e, body, config) === 0) {
		console.debug(
			logstr,
			'path-based parsing found no usable users for',
			e.detail.parsedUrl[1],
			'- using shape-based parsing',
		);
		HandleGenericResponse(e, body, config);
	}
}

async function eventHandler(e: CustomEvent<BlueBlockerEvent>) {
	// A static content-script entry may be installed before consent. Guard each
	// response-processing path so X data and request headers are not read/stored
	// or acted upon until the consent flag is set.
	if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults))) {
		return;
	}

	// Receipt is consent-gated and does not imply successful parsing or a usable
	// session. OldTwitter's independent message path must not mark hook receipt.
	const script = responseBridge.script;
	if (e.type === responseBridge.event && script?.dataset.active === 'true') {
		script.dataset.received = 'true';
	}

	if (e.detail.status < 300) {
		await SetHeaders(e.detail.request.headers);
	} else {
		if (e.detail.status === 401 || e.detail.status === 403) clearActionHeaders();
		return;
	}

	api.storage.sync.get(DefaultOptions).then(async _config => {
		if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults))) return;
		const config = _config as Config;
		const body_str = e.detail.body;
		try {
			// XHR with responseType "json" hands over an object instead of text.
			const parsed_body = typeof body_str === 'string' ? JSON.parse(body_str) : body_str;
			if (parsed_body?.error || parsed_body?.errors) {
				// another error response, this time returned as a 200!
				console.debug(
					logstr,
					'skipped',
					e.detail.parsedUrl[1],
					'response because it contained an error key',
				);
				return;
			}

			switch (e.detail.parsedUrl[1]) {
				case 'blocks/destroy.json':
					return HandleUnblock('block', parsed_body, config);
				case 'mutes/users/destroy.json':
					return HandleUnblock('mute', parsed_body, config);
				case 'HomeLatestTimeline':
				case 'HomeTimeline':
				case 'SearchTimeline':
				case 'UserTweets':
				case 'TweetDetail':
				case 'ModeratedTimeline':
				case 'Following':
				case 'Followers':
				case 'UserCreatorSubscriptions':
				case 'FollowersYouKnow':
				case 'BlueVerifiedFollowers':
				case 'Favoriters':
				case 'Retweeters':
					return handleInstructions(e, parsed_body, compileConfig(config));
				case 'timeline/home.json':
				case 'search/adaptive.json':
					return HandleForYou(e, parsed_body, compileConfig(config));
				case 'search/typeahead.json':
					return HandleTypeahead(e, parsed_body, compileConfig(config));
				case 'UserByScreenName':
					return HandleUserByScreenName(e, parsed_body, compileConfig(config));
				case 'recommendations.json':
					return HandleRecommendations(e, parsed_body, compileConfig(config));
				default: {
					const operation = String(e.detail.parsedUrl[1] ?? '');
					if (TimelineLikeOperation.test(operation)) {
						console.debug(
							logstr,
						'unrecognized timeline operation, using shape-based parsing:',
						operation,
					);
					return HandleGenericResponse(e, parsed_body, compileConfig(config));
					}
					console.debug(
						logstr,
						'ignoring an endpoint with no parseable users:',
					operation,
					);
				}
			}
		} catch (error) {
			console.error(logstr, 'unexpected error occurred while parsing request body', error);
			api.storage.local.set({
				[EventKey]: {
					type: ErrorEvent,
				},
			});
		}
	});
}

// Export only on Firefox; the explicit marker tells the page hook which
// transport to use. The nonce-based identifier contains no raw extension ID.
/** @ts-ignore Firefox-only runtime API */
if (typeof api?.runtime?.getBrowserInfo === 'function') {
	/** @ts-ignore Firefox-only exportFunction */
	exportFunction(event => {
		eventHandler(event).catch(() => console.error(logstr, 'response processing failed'));
	}, window, { defineAs: responseBridge.event });
	responseBridge.transport = 'firefox';
} else {
	document.addEventListener(responseBridge.event, event => {
		eventHandler(event as CustomEvent<BlueBlockerEvent>).catch(() => console.error(logstr, 'response processing failed'));
	});
}

// Add support for OldTwitter requests.
window.addEventListener('message', async function (ev) {
	if (ev.source !== window || ev.origin !== window.location.origin) return;
	if (ev.data?.type !== 'OLDTWITTER_REQUEST_LOAD') return;
	if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults))) return;
	if (typeof ev.data.url !== 'string' || !ev.data.body || !ev.data.headers ||
		typeof ev.data.headers !== 'object' || Array.isArray(ev.data.headers)) {
		return console.error(logstr, 'OldTwitter sent an invalid payload.');
	}

	const parsedUrl = matchEndpoint(ev.data.url);
	if (!parsedUrl) return;
	const body_str = JSON.stringify(ev.data.body);

	await eventHandler(
		new CustomEvent('blue-blocker-event', {
			detail: {
				parsedUrl,
				url: ev.data.url,
				body: body_str as XMLHttpRequest['response'],
				request: {
					headers: ev.data.headers,
				},
				status: 200,
			},
		}),
	);
});

// Only extension pages can ask. Never send credentials or account information.
api.runtime.onMessage.addListener((message, sender, respond) => {
	if (message?.action !== 'bb-plus-session-ready' || sender.id !== api.runtime.id) return;
	respond(hasCurrentSession());
});
