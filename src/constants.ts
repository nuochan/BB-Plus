import { resolveExtensionApi } from './api';
import { DefaultActionPacing } from './models/pacing';

export const logstr: string = '[BB-Plus]';
export const api = resolveExtensionApi(globalThis);
export const DefaultOptions: Config = {
	// by default, spare as many people as possible
	// let the user decide if they want to be stricter
	suspendedBlockCollection: false,
	toastsLocation: 'bottom-left',
	showBlockPopups: true,
	mute: true,
	actionPacing: DefaultActionPacing,
	blockFollowing: false,
	blockFollowers: false,
	skipFollowingQrts: false,
	skipBlueCheckmark: false,
	skipVerified: true,
	skipAffiliated: true,
	skip1Mplus: true,
	skipGovernment: true,
	popupTimer: 30,
	skipFollowerCount: 500,
	soupcanIntegration: false,
	blockPromoted: false,
	blockDisallowedWords: false,
	disallowedWords: [],

	// this isn"t set, but is used
	// TODO: when migrating to firefox manifest v3, check to see if sets can be stored yet
	unblocked: {},
	blockForUse: false,
	blockForGrok: false,
	silentMode: false,
};
export const Headers = [
	// set by function:
	// "content-type",
	// "content-length",
	// "x-csrf-token",  // this is a special one with special logic
	// set by fetch:
	// "host",
	// "origin",
	// "referer",
	// "connection",
	// "keep-alive",
	// loaded from requests:
	'accept',
	'accept-encoding',
	'accept-language',
	'authorization',
	'sec-ch-ua',
	'sec-ch-ua-mobile',
	'sec-ch-ua-platform',
	'sec-fetch-dest',
	'sec-fetch-mode',
	'sec-fetch-site',
	'user-agent',
	'x-client-uuid',
	'x-twitter-active-user',
	'x-twitter-auth-type',
	'x-twitter-client-language',
];
export const [HistoryStateBlocked, HistoryStateUnblocked, HistoryStateGone] = [0, 1, 2];
export const ReasonExternal: number = -1;
export const ReasonBlueVerified: number = 0;
export const ReasonNftAvatar: number = 1;
export const ReasonBusinessVerified: number = 2;
export const ReasonTransphobia: number = 3;
export const ReasonPromoted: number = 4;
export const ReasonDisallowedWordsOrEmojis: number = 5;
export const ReasonUsingBlueFeatures: number = 6;
export const ReasonUsingGrok: number = 7;
export const ReasonGovernmentVerified: number = 8;
export const ReasonMap = {
	[ReasonBlueVerified]: 'Twitter Blue verified',
	[ReasonNftAvatar]: 'NFT avatar',
	[ReasonBusinessVerified]: 'Twitter Business verified',
	[ReasonTransphobia]: 'transphobia',
	[ReasonPromoted]: 'promoting tweets',
	[ReasonDisallowedWordsOrEmojis]: 'disallowed words or emojis',
	[ReasonUsingBlueFeatures]: 'using Twitter Blue features',
	[ReasonUsingGrok]: 'using Grok',
	[ReasonGovernmentVerified]: 'Government verified',
};

export const emojiRegExp = RegExp(/^[\p{Emoji_Presentation}\u200d]+$/u, 'u');

// Fixed snapshot of accounts holding legacy verification on 4 April 2023.
// X ended legacy verification in 2023, so there are no new legacy accounts to
// add. The revision is pinned deliberately: a changed gist should not silently
// alter who is spared.
export const LegacyVerifiedUrl: string =
	'https://gist.githubusercontent.com/travisbrown/b50d6745298cccd6b1f4697e4ec22103/raw/012009351630dc351e3a763b49bf24fa50ca3eb7/legacy-verified.csv';
export const Browser = (() => {
	const manifest = api.runtime.getManifest?.();
	if (manifest?.browser_specific_settings?.gecko !== undefined) {
		return 'firefox';
	}

	const navigatorInfo = typeof navigator !== 'undefined' ? navigator : undefined;
	const vendor = navigatorInfo?.vendor ?? '';
	const userAgent = navigatorInfo?.userAgent ?? '';
	// Safari is the only common Apple-vendor extension host; Chrome and Edge on
	// macOS report Google/Microsoft vendors.
	if (/Apple/i.test(vendor) && !/CriOS|FxiOS|EdgiOS/i.test(userAgent)) {
		return 'safari';
	}

	return 'chrome';
})();
export const SoupcanExtensionId =
	Browser === 'chrome' ? 'hcneafegcikghlbibfmlgadahjfckonj' : 'soupcan@beth.lgbt';

// internal message actions
export const [
	IsVerifiedAction,
	AddToHistoryAction,
	RemoveFromHistoryAction,
	AddToQueueAction,
	ClaimFromQueueAction,
	BeginQueueAction,
	FinishQueueAction,
	ConsentGranted,
	OpenConsentPage,
] = [
	'is_verified',
	'add_user_to_history',
	'remove_user_from_history',
	'add_user_to_queue',
	'claim_user_from_queue',
	'begin_queued_action',
	'finish_queued_action',
	"consent_granted",
	"pop_consent",
];
export const SuccessStatus: SuccessStatus = 'SUCCESS';
export const ErrorStatus: ErrorStatus = 'ERROR';

// multi-tab event keys
export const EventKey = 'MultiTabEvent';
export const ErrorEvent = 'ErrorEvent';
export const MessageEvent = 'MessageEvent';
export const QueueReadyEvent = 'QueueReadyEvent';

export const IntegrationStateDisabled = 0;
export const IntegrationStateReceiveOnly = 1;
export const IntegrationStateSendAndReceive = 2;
export const IntegrationStateSendOnly = 3;
