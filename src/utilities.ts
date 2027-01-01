import { documentBinding } from './models/account';
import {
	api,
	logstr,
	AddToHistoryAction,
	IsVerifiedAction,
	RemoveFromHistoryAction,
	SuccessStatus,
	ClaimFromQueueAction,
	BeginQueueAction,
	FinishQueueAction,
	AddToQueueAction,
	EventKey,
	QueueReadyEvent,
	HistoryStateBlocked,
	ChangeSafelistAction,
	ImportQueueAction,
	ClearQueueAction,
	RemoveFromQueueAction,
	RetryHeldQueueAction,
	TripUnsafePacingBreakerAction,
} from './constants';
import type { SafelistChange } from './models/safelist';
import { formatSafelistCsv } from './models/import_lists';
import type { QueueImportResult } from './models/import_lists';
import { DefaultLanguage, loadLocale, resolveActiveLocale, t } from './i18n/index';

export function abbreviate(value: number): string {
	if (value >= 995e7) {
		return `${Math.round(value / 1e9)}B`;
	}
	if (value >= 9995e5) {
		return `${(value / 1e9).toFixed(1)}B`;
	}
	if (value >= 995e4) {
		return `${Math.round(value / 1e6)}M`;
	}
	if (value >= 9995e2) {
		return `${(value / 1e6).toFixed(1)}M`;
	}
	if (value >= 9950) {
		return `${Math.round(value / 1e3)}K`;
	}
	if (value >= 1e3) {
		return `${(value / 1e3).toFixed(1)}K`;
	}
	return `${value}`;
}

export function commafy(x: number): string {
	// from https://stackoverflow.com/a/2901298
	let parts = x.toString().split('.');
	parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	return parts.join('.');
}

// 64bit random number generator. I believe it's not truly 64 bit
// due to floating point bullshit, but it's good enough
const MaxId: number = Number.MAX_SAFE_INTEGER;
export const RefId = (): number => Math.round(Math.random() * MaxId);
const epoch: number = 2500000000000;
export const QueueId = (time: Date | null = null): number =>
	epoch - ((time ?? new Date()).valueOf() + Math.random() * 1000);

async function sendMessage<T extends MessageResponse>(
	message: RuntimeMessage,
	err: string,
): Promise<T> {
	message = { ...message, binding: documentBinding() };
	const maxAttempts = 5;
	let attempt: number = 0;
	let response: MessageResponse | null = null;

	for (;;) {
		response = await api.runtime.sendMessage<RuntimeMessage, MessageResponse>(message);
		if (response.status === SuccessStatus) {
			return response as T;
		}
		if (attempt < maxAttempts) {
			await new Promise(r => setTimeout(r, attempt ** 2 * 1000));
			attempt++;
		} else {
			break;
		}
	}

	console.error(logstr, err, response);
	throw new Error(err);
}

export async function IsUserLegacyVerified(user_id: string, handle: string): Promise<boolean> {
	interface LegacyVerifiedResponse {
		status: SuccessStatus;
		result: boolean;
	}

	const response = await sendMessage<LegacyVerifiedResponse>(
		{
			action: IsVerifiedAction,
			data: { user_id, handle },
		},
		'legacy verified db returned non-success status',
	);
	return response.result;
}

export async function AddUserBlockHistory(
	user: BlockUser,
	state: number = HistoryStateBlocked,
): Promise<void> {
	// we are explicitly redefining this in case there are extraneous fields included in user
	const data: BlockedUser = {
		user_id: user.user_id,
		user: {
			name: user.user.name,
			screen_name: user.user.screen_name,
		},
		reason: user.reason,
		time: new Date(),
		state,
	};

	if (user?.external_reason) {
		data.external_reason = user.external_reason;
	}

	await sendMessage(
		{
			action: AddToHistoryAction,
			data,
		},
		'unable to add user to block history',
	);
}

export async function RemoveUserBlockHistory(user_id: string, action: HistoryAction): Promise<void> {
	await sendMessage(
		{
			action: RemoveFromHistoryAction,
			data: { user_id, action },
		},
		'unable to remove user from block history',
	);
}

export function FormatLegacyName(user: { name: string; screen_name: string }) {
	const legacyName = user?.name;
	const screenName = user?.screen_name;
	return `${legacyName} (@${screenName})`;
}

export function FormatBlueBlockerUser(user: BlueBlockerUser) {
	const username = getUserName(user);
	const screenName = getScreenName(user);
	return FormatLegacyName({
		name: username,
		screen_name: screenName,
	});
}

export function MakeToast(
	content: string,
	config: Config,
	options: {
		html?: false;
		warn?: boolean;
		error?: boolean;
		elements?: Array<HTMLElement>;
	} = {},
) {
	if (config.silentMode) {
		// The user asked for no popups of any kind, including errors.
		return;
	}

	const ele = document.getElementById('injected-blue-block-toasts');
	if (!ele) return;

	const t = document.createElement('div');
	let popupTimer: number = 60e3;
	if (options?.error) {
		t.className = 'toast error';
	} else if (options?.warn) {
		t.className = 'toast warn';
	} else {
		t.className = 'toast';
		popupTimer = config.popupTimer * 1000;
	}
	t.innerText = content;

	if (options?.elements) {
		options.elements.forEach(e => t.appendChild(e));
	}
	const close = document.createElement('a');
	close.innerText = '✕';
	close.className = 'close';

	const timeout = setTimeout(() => t.remove(), popupTimer);
	close.onclick = () => {
		t.remove();
		clearTimeout(timeout);
	};

	t.appendChild(close);
	ele.appendChild(t);
}

export function escapeRegExp(text: string) {
	// stolen straight from MDN, o7
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function EscapeHtml(unsafe: string): string {
	// Step 1, create an element
	const element = document.createElement('div');
	// Step 2, safely add text to the element
	element.textContent = unsafe;
	/**
	 * Step 3, let the browser handle turning "<", ">", and "&" into entities
	 * Using innerText here returns a string that doesn't use HTML entities, so we use innerHTML to get entities.
	 *
	 * If a browser engine cannot do this, it means that setting Element.textContent is unsafe...
	 */
	const partiallySafe = element.innerHTML;
	// Step 4, replace single and double quotes with entities so that the string can be added to attributes safely
	const safe = partiallySafe.replace(/'/g, '&#039;').replace(/"/g, '&quot;');

	return safe;
}

export async function QueueClaimNext(): Promise<QueueClaim> {
	const response = await sendMessage<SuccessResponse & { result: QueueClaim }>(
		{
			action: ClaimFromQueueAction,
			data: null,
		},
		'unable to claim user from queue',
	);
	return response.result;
}

export async function QueueBegin(token: string, action: HistoryAction): Promise<number | null> {
	const response = await sendMessage<SuccessResponse & { result: number | null }>(
		{ action: BeginQueueAction, data: { token, action } },
		'unable to mark the queued action as dispatched',
	);
	return response.result;
}

export async function QueueFinish(token: string, outcome: QueueOutcome, userId?: string): Promise<boolean> {
	const response = await sendMessage<SuccessResponse & { result: boolean }>(
		{ action: FinishQueueAction, data: { token, outcome, userId } },
		'unable to record the queued action outcome',
	);
	return response.result;
}

export async function QueuePush(user: BlockUser): Promise<void> {
	await sendMessage(
		{
			action: AddToQueueAction,
			data: user,
		},
		'unable to push user to queue',
	);
}

export async function notifyQueueReady(): Promise<void> {
	try {
		await api.storage.local.set({ [EventKey]: { type: QueueReadyEvent, time: Date.now() } });
	} catch (error) {
		console.error(logstr, 'could not notify open X tabs about queued accounts', error);
	}
}

export function updateSafelist(change: Extract<SafelistChange, { kind: 'mxga-add' }>): Promise<{
	total: number;
	added: number;
	queueUpdate: 'complete' | 'in-progress' | 'failed';
}>;
export function updateSafelist(change: Exclude<SafelistChange, { kind: 'mxga-add' }>): Promise<null>;
export async function updateSafelist(change: SafelistChange): Promise<unknown> {
	const response = await api.runtime.sendMessage<RuntimeMessage, MessageResponse>({
		action: ChangeSafelistAction,
		binding: documentBinding(),
		data: change,
	});
	if (!response || response.status !== SuccessStatus) {
		throw new Error(response?.message ?? 'Could not save the safelist.');
	}
	return response.result;
}

export async function importQueueAccounts(users: BlockUser[], limit?: number): Promise<QueueImportResult> {
	const response = await api.runtime.sendMessage<RuntimeMessage, MessageResponse>({
		action: ImportQueueAction,
		binding: documentBinding(),
		data: limit === undefined ? { users } : { users, limit },
	});
	if (!response || response.status !== SuccessStatus) {
		throw new Error(response?.message ?? 'Could not save the queue import.');
	}
	return response.result;
}

export async function clearAccountQueue(): Promise<{ inProgress: boolean }> {
	const response = await api.runtime.sendMessage<RuntimeMessage, MessageResponse>({
		action: ClearQueueAction,
		binding: documentBinding(),
		data: null,
	});
	if (!response || response.status !== SuccessStatus) {
		throw new Error(response?.message ?? 'Could not clear the queue.');
	}
	return response.result;
}

export async function removeAccountQueueUsers(userIds: string[]): Promise<boolean> {
	const response = await api.runtime.sendMessage<RuntimeMessage, MessageResponse>({
		action: RemoveFromQueueAction,
		binding: documentBinding(),
		data: { userIds },
	});
	if (!response || response.status !== SuccessStatus) {
		throw new Error(response?.message ?? 'Could not remove accounts from the queue.');
	}
	return response.result;
}

export async function retryHeldAccountQueueUser(userId: string): Promise<boolean> {
	const response = await api.runtime.sendMessage<RuntimeMessage, MessageResponse>({
		action: RetryHeldQueueAction,
		binding: documentBinding(),
		data: { userId },
	});
	if (!response || response.status !== SuccessStatus) {
		throw new Error(response?.message ?? 'Could not retry the queued action.');
	}
	return response.result;
}

export async function tripUnsafePacingBreaker(
	reason: 'rate' | 'auth' | 'transport',
	retryAt?: number,
): Promise<void> {
	try {
		await api.runtime.sendMessage<RuntimeMessage, MessageResponse>({
			action: TripUnsafePacingBreakerAction,
			binding: documentBinding(),
			data: retryAt !== undefined ? { reason, retryAt } : { reason },
		});
	} catch (error) {
		console.error(logstr, 'could not trip the no-delay pacing breaker', error);
	}
}

export function showSafelistStatus(message: string) {
	document.getElementsByName('safelist-status').forEach(element => {
		element.textContent = message;
	});
}

export async function clearSafelist() {
	const locale = (await loadLocale().catch(() => ({ locale: resolveActiveLocale(DefaultLanguage) }))).locale;
	try {
		await updateSafelist({ kind: 'manual-clear' });
		showSafelistStatus(t(locale, 'safelist.status.cleared'));
	} catch (error) {
		showSafelistStatus(t(locale, 'safelist.status.clearFailed', { message: (error as Error).message }));
	}
}

export async function exportSafelist() {
	try {
		const { unblocked } = await api.storage.sync.get({ unblocked: {} });
		const anchor = document.createElement('a');
		anchor.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(formatSafelistCsv(unblocked));
		anchor.download = 'bb-plus-safelist.csv';
		anchor.click();
	} catch (error) {
		const locale = (await loadLocale().catch(() => ({ locale: resolveActiveLocale(DefaultLanguage) }))).locale;
		showSafelistStatus(t(locale, 'safelist.status.exportFailed', { message: (error as Error).message }));
	}
}

export function UsernameElement(userName: string, screenName: string): HTMLParagraphElement {
	const p = document.createElement('p');
	const a = document.createElement('a');
	a.href = 'https://twitter.com/' + screenName;
	a.target = '_blank';
	a.textContent = '@' + screenName;
	p.appendChild(document.createTextNode(userName + ' ('));
	p.appendChild(a);
	p.appendChild(document.createTextNode(')'));
	return p;
}

import {
	getScreenName,
	getUserName,
} from './user_fields';

export {
	exceedsFollowerThreshold,
	getAffiliateLabelType,
	getFollowersCount,
	getScreenName,
	getUserName,
	getVerifiedType,
	isBlockableVerifiedType,
	isBlocking,
	isBlueVerified,
	isFollowedBy,
	isFollowing,
	isMuting,
} from './user_fields';
