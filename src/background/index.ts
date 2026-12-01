import { isCurrentIntegrationConsent } from '../models/integration_consent';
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
	PopFromQueueAction,
	IntegrationStateSendAndReceive,
	IntegrationStateDisabled,
	IntegrationStateSendOnly,
	EventKey,
	MessageEvent,
	ConsentGranted,
	OpenConsentPage,
} from '../constants';
import { abbreviate, RefId } from '../utilities';
import {
	AddUserToHistory,
	AddUserToQueue,
	CheckDbIsUserLegacyVerified,
	ConnectDb,
	PopUserFromQueue,
	PopulateVerifiedDb,
	RemoveUserFromHistory,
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
			text: abbreviate(items.BlockCounter.newValue),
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
});

// populate verified db
api.storage.sync.onChanged.addListener(async items => {
	if (
		items.hasOwnProperty('skipVerified') &&
		items.skipVerified.oldValue === false &&
		items.skipVerified.newValue === true
	) {
		await PopulateVerifiedDb();
	}
});

ConnectDb();

let ContentScript: {unregister: Function};
// @ts-ignore
import consent from '../content/consent?script'
async function registerConsentScript() {
	const path = new URL(api.runtime.getURL(consent)).pathname;
	const consentScript = {
		matches: ['*://*.twitter.com/*', '*://twitter.com/*', '*://*.x.com/*', '*://x.com/*'],
		js: [{file: path}],
		runAt: 'document_start',
	}
	// this is a method in MV2, so it's kosher here
	// @ts-ignore
	api.contentScripts.register(consentScript).then(
		(newScript: any) => {
			ContentScript = newScript;
		}
	);
}

// @ts-ignore
import content from '../content/index?script'
async function registerContentScript() {
	const path = new URL(api.runtime.getURL(content)).pathname;
	const contentScript = {
		matches: ['*://*.twitter.com/*', '*://twitter.com/*', '*://*.x.com/*', '*://x.com/*'],
		js: [{file: path}],
		runAt: 'document_start',
	};
	// @ts-ignore see above
	api.contentScripts.register(contentScript).then(
		(newScript: any) => {
			ContentScript = newScript;
			api.storage.local.set({canLoad: true});
		}
	)
}

api.runtime.onStartup.addListener(() => {
	try{
		// @ts-ignore
		api.runtime?.getBrowserInfo().then(info => {
			if(/Firefox/.test(info.name)) {
				api.storage.local.get({"canLoad": false}).then( val => {
					// The previous check tested the wrapper object, which is always
					// truthy, so every start skipped the consent screen.
					if (!val.canLoad) {
						registerConsentScript();
					}
					else {
						registerContentScript();
					}
				});
			}
			else {
				// In a FF based browser, that isn't FF
				registerContentScript();
			}
		})
	}
	catch {
		console.debug(logstr, "not running on Firefox!");
	}
})

const minConsentVersion = '0.4.14';

function isBelowMinVer(newVersion: string, minVersion: string) {
	const [newMajor, newMinor, newPatch] = String(newVersion).split('.').map(Number);
	const [minMajor, minMinor, minPatch] = String(minVersion).split('.').map(Number);

	if (newMajor !== minMajor) {
		return newMajor < minMajor;
	}

	if (newMinor !== minMinor) {
		return newMinor < minMinor;
	}

	return newPatch < minPatch;
}

api.runtime.onInstalled.addListener(async ({reason, previousVersion}) => {
	// The Chromium static content script is gated by this persisted flag.
	const { canLoad } = await api.storage.local.get({ canLoad: false });
	if (reason === 'install' || !canLoad) {
		await api.storage.local.set({ canLoad: false });
		await api.tabs.create({ url: api.runtime.getURL('src/pages/consent/index.html') });
		return;
	}
	try {
		/** @ts-ignore I hate that I have to use FF specific APIs to detect FF :)))*/
		api.runtime?.getBrowserInfo().then(info => {
			if (info.name == 'Firefox') {
				if(reason == 'install' || (reason == 'update' && isBelowMinVer(previousVersion as string, minConsentVersion))) {
					registerConsentScript();
					const url = api.runtime.getURL('src/pages/consent/index.html');
					api.tabs.create({url})
				}
			}
			else {
				// In a FF based browser, that isn't FF
				registerConsentScript();
			}
		})
	}
	catch {
		console.debug(logstr, "not running on Firefox!");
	}
})

api.runtime.onMessage.addListener((m, s, r) => {
	let response: MessageResponse;
	(async (message: RuntimeMessage, sender) => {
		const refid = RefId();
		console.debug(logstr, refid, 'internal action received', message?.action);
		// messages are ALWAYS expected to be:
		// 	1. objects
		// 	2. contain a string value stored under message.action. should be one defined above
		// other message contents change based on the defined action
		try {
			switch (message?.action) {
				case IsVerifiedAction:
					const verifiedMessage = message.data as { user_id: string; handle: string };
					const isVerified = await CheckDbIsUserLegacyVerified(
						verifiedMessage.user_id,
						verifiedMessage.handle,
					);
					response = { status: SuccessStatus, result: isVerified } as SuccessResponse;
					break;

				case AddToHistoryAction:
					const historyMessage = message.data as BlockedUser;
					await AddUserToHistory(historyMessage);
					response = { status: SuccessStatus, result: null } as SuccessResponse;
					break;

				case RemoveFromHistoryAction:
					const removeMessage = message.data as { user_id: string };
					await RemoveUserFromHistory(removeMessage.user_id);
					response = { status: SuccessStatus, result: null } as SuccessResponse;
					break;

				case AddToQueueAction:
					const addToQueueMessage = message.data as BlockUser;
					await AddUserToQueue(addToQueueMessage);
					response = { status: SuccessStatus, result: null } as SuccessResponse;
					break;

				case PopFromQueueAction:
					// no payload with this request
					const user = await PopUserFromQueue();
					response = { status: SuccessStatus, result: user } as SuccessResponse;
					break;

				case ConsentGranted:
					await api.storage.local.set({ canLoad: true });
					ContentScript?.unregister();
					if (api.contentScripts?.register) {
						await registerContentScript();
					}
					response = {status: SuccessStatus} as SuccessResponse;
					break;

				case OpenConsentPage:
					const url = api.runtime.getURL('src/pages/consent/index.html');
					api.tabs.create({url});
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
	})(m, s).finally(() => r(response));
	return true;
});

function isValidUserId(value: unknown): value is string {
	return typeof value === 'string' && /^\\d{1,25}$/.test(value);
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
		external_reason: data.external_reason as string | undefined,
	};
}

////////////////////////////////////////////////// EXTERNAL MESSAGE HANDLING //////////////////////////////////////////////////

const [blockActionV1, blockAction, registerAction] = ['BLOCK', 'block_user', 'register'];

api.runtime.onMessageExternal.addListener((m, s, r) => {
	let response: MessageResponse;
	(async (message, sender) => {
		const refid = RefId();
		console.debug(logstr, refid, 'external message received', sender.id);
		const storedIntegrationState = await api.storage.local.get({ integrations: {}, integrationConsent: null });
		const integrations = storedIntegrationState.integrations as {
			[id: string]: Integration;
		};
		const senderId = sender.id ?? '';
		if (!senderId || !isCurrentIntegrationConsent(storedIntegrationState.integrationConsent)) {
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
					`registered a new extention: ${reg_request.name} ${senderId}. ext resp:`,
					response,
				);
				return;
			}
			response = { status: ErrorStatus, message: 'extension not allowed' } as ErrorResponse;
			return;
		}
		if (
			integrations[senderId].state === IntegrationStateDisabled ||
			integrations[senderId].state === IntegrationStateSendOnly
		) {
			response = {
				status: ErrorStatus,
				message: 'extension disabled or not allowed to send messages',
			} as ErrorResponse;
			return;
		}

		// messages are ALWAYS expected to be:
		// 	1. objects
		// 	2. contain a string value stored under message.action. should be one defined above
		// other message contents change based on the defined action
		try {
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
					await AddUserToQueue(userV1).catch(() => AddUserToQueue(userV1));
					response = {
						status: SuccessStatus,
						result: 'user queued for blocking',
					} as SuccessResponse;
					break;

				case blockAction:
					const blockMessage = parseExternalBlockUser(message?.data);
					await AddUserToQueue(blockMessage).catch(() => AddUserToQueue(blockMessage));
					response = {
						status: SuccessStatus,
						result: 'user queued for blocking',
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
	})(m, s).finally(() => r(response));
	return true;
});
