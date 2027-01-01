/// <reference types="vite/client" />

interface Config {
	suspendedBlockCollection: boolean;
	showBlockPopups: boolean;
	toastsLocation: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
	mute: boolean;
	actionPacing: import('./models/pacing').ActionPacing;
	blockFollowing: boolean;
	blockFollowers: boolean;
	skipFollowingQrts: boolean;
	skipBlueCheckmark: boolean;
	skipVerified: boolean;
	skipAffiliated: boolean;
	skip1Mplus: boolean;
	skipGovernment: boolean;
	unblocked: { [k: string]: string? };
	popupTimer: number;
	skipFollowerCount: number;
	soupcanIntegration: boolean;
	blockPromoted: boolean;
	blockForUse: boolean;
	blockForGrok: boolean;
	silentMode: boolean;
	blockDisallowedWords: boolean;
	disallowedWords: string[];
	language?: import('./i18n/core').LanguagePreference;
}

interface CompiledConfig {
	suspendedBlockCollection: boolean;
	showBlockPopups: boolean;
	toastsLocation: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
	mute: boolean;
	blockFollowing: boolean;
	blockFollowers: boolean;
	skipFollowingQrts: boolean;
	skipBlueCheckmark: boolean;
	skipVerified: boolean;
	skipAffiliated: boolean;
	skip1Mplus: boolean;
	skipGovernment: boolean;
	unblocked: { [k: string]: string? };
	popupTimer: number;
	skipFollowerCount: number;
	soupcanIntegration: boolean;
	blockPromoted: boolean;
	blockForUse: boolean;
	blockForGrok: boolean;
	silentMode: boolean;
	blockDisallowedWords: boolean;
	disallowedWords: RegExp | null;
	language?: import('./i18n/core').LanguagePreference;
}

interface BlueBlockerUser {
	__typename: 'User';
	// X still reports this at the top level, but newer payloads also carry a
	// `verification` object; both are accepted.
	is_blue_verified?: boolean;
	rest_id: string;
	id?: string;
	affiliates_highlighted_label?: {
		label?: {
			userLabelType?: string;
		};
	};
	verification?: {
		is_blue_verified?: boolean;
		verified?: boolean;
		verified_type?: string;
	};
	core?: {
		created_at?: string;
		name?: string;
		screen_name?: string;
	};
	// `legacy` was largely dropped in July 2026; treat every field as optional.
	legacy?: {
		blocking?: boolean;
		followed_by?: boolean;
		following?: boolean;
		name?: string;
		screen_name?: string;
		verified?: boolean;
		verified_type?: string;
		followers_count?: number;
		muting?: boolean;
		is_blue_verified?: boolean;
	};
	relationship_counts?: {
		followers?: number;
		following?: number;
	};
	relationship_perspectives?: {
		following?: boolean;
		followed_by?: boolean;
		blocking?: boolean;
		muting?: boolean;
	};
	public_metrics?: {
		followers_count?: number;
	};
	is_following?: boolean;
	is_followed_by?: boolean;
	super_following?: boolean;
	has_graduated_access?: boolean;
	profile_image_shape?: string;
	promoted_tweet?: boolean;
	used_blue?: boolean;
	used_grok?: boolean;
}

// extension message types
type SuccessStatus = 'SUCCESS';
type ErrorStatus = 'ERROR';
type MessageStatus = SuccessStatus | ErrorStatus;

interface RuntimeMessage {
	binding?: import('./models/account').Binding | null;
	action: string;
	data: any;
}

interface RegisterRequest {
	action: 'register';
	name: string;
}

interface SuccessResponse {
	status: SuccessStatus;
	result: any;
}

interface ErrorResponse {
	status: ErrorStatus;
	message: string;
}

type MessageResponse = SuccessResponse | ErrorResponse;

interface ExternalBlockResponse {
	block: boolean;
	reason?: string;
}

interface BlueBlockerEvent {
	url: URL | string;
	parsedUrl: RegExpExecArray;
	body: any;
	request: { headers: { [k: string]: string } };
	status: number;
}

interface CustomEventMap {
	'blue-blocker-event': CustomEvent<BlueBlockerEvent>;
}

// https://stackoverflow.com/a/68783088/5808621
// https://github.com/microsoft/TypeScript/issues/28357#issuecomment-1493069662
interface Document {
	addEventListener<K extends keyof CustomEventMap>(
		type: K,
		listener: (this: Document, ev: CustomEventMap[K]) => void,
	): void;
	dispatchEvent<K extends keyof CustomEventMap>(ev: CustomEventMap[K]): void;
}

interface BlueBlockerXLMRequest extends XMLHttpRequest {
	_method: string;
	_url: string;
	_requestHeaders: any;
	_startTime: string;
}

interface BlockUser {
	user_id: string;
	user: { name: string; screen_name: string };
	reason: number;
	external_reason?: string;
}

type QueueClaim =
	| { status: 'empty' }
	| { status: 'waiting'; retryAt: number }
	| { status: 'claimed'; token: string; user: BlockUser; effectiveAction?: HistoryAction; unpaced?: boolean };

type HistoryAction = 'mute' | 'block';

type QueueOutcome =
	| { kind: 'release'; retryAt?: number; breaker?: 'rate' | 'auth' | 'transport' }
	| { kind: 'discard' }
	| { kind: 'hold'; retryAt?: number; breaker?: 'rate' | 'auth' | 'transport' }
	| { kind: 'defer' }
	| { kind: 'record'; state: number; action?: HistoryAction };

interface QueuedAccount extends BlockUser {
	delivery?: 'sending' | 'needs-review';
}

interface BlockedUser {
	user_id: string;
	user: { name: string; screen_name: string };
	reason: number;
	external_reason?: string;
	state: number;
	action?: HistoryAction;
	time: Date | number | string;
}

interface Integration {
	name: string;
	state: number;
}
