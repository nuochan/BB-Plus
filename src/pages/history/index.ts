import { documentBinding } from '../../models/account';
import { activePageKey, pageKey, showAccount } from '../../account_page';
import { showQueueStatus } from '../../queue_status';
import { commafy, UsernameElement } from '../../utilities';
import {
	api,
	logstr,
	HistoryStateBlocked,
	HistoryStateUnblocked,
	HistoryStateGone,
	MatchHistoryCountAction,
	SuccessStatus,
} from '../../constants';
import { ClearHistory, WholeHistory } from '../../background/db';
import {
	applyDocumentI18n,
	DefaultLanguage,
	formatHistorySummaryReason,
	formatHistoryTimestamp,
	formatReason,
	loadLocale,
	resolveActiveLocale,
	t,
	watchLocale,
} from '../../i18n/index';
import type { SupportedLocale } from '../../i18n/index';
import '../style.css';
import './style.css';

const clearButton = document.querySelector<HTMLButtonElement>('#clear-history')!;
const status = document.getElementById('history-status')!;
const queueDiv = document.getElementById('block-history')!;
const detailedCounts = document.getElementById('detailed-counts')!;
const resetCounter = document.getElementById('reset-counter')!;
let historyCleared = false;
let currentLocale: SupportedLocale = resolveActiveLocale(DefaultLanguage);
let loadedUsers: BlockedUser[] | null = null;

function countsAsHandled(item: BlockedUser): boolean {
	return item.state === HistoryStateBlocked || item.state === HistoryStateUnblocked;
}

function stateLabel(item: BlockedUser, locale: SupportedLocale): string {
	switch (item.state) {
		case HistoryStateBlocked:
			return t(
				locale,
				item.action === 'mute'
					? 'history.state.muted'
					: item.action === 'block'
						? 'history.state.blocked'
						: 'history.state.handled',
			);
		case HistoryStateUnblocked:
			return t(
				locale,
				item.action === 'mute'
					? 'history.state.unmuted'
					: item.action === 'block'
						? 'history.state.unblocked'
						: 'history.state.reversed',
			);
		case HistoryStateGone:
			return t(locale, 'history.state.gone');
		default:
			return t(locale, 'history.state.unreadable');
	}
}

function renderHistory(users: BlockedUser[]) {
	loadedUsers = users;
	queueDiv.replaceChildren();
	const blockedCount = users.filter(countsAsHandled).length;

	const handles = new Set<string>();
	const repeated = new Set<string>();
	for (const { user } of users) {
		const handle = user.screen_name?.toLowerCase();
		if (!handle) continue;
		if (handles.has(handle)) repeated.add(handle);
		handles.add(handle);
	}

	const reasons: { [r: number]: number } = {};
	[...users]
		.sort((left, right) => new Date(right.time).getTime() - new Date(left.time).getTime())
		.forEach(item => {
			if (!reasons.hasOwnProperty(item.reason)) {
				reasons[item.reason] = 0;
			}

			const div = document.createElement('div');
			const p = UsernameElement(item.user.name, item.user.screen_name);
			div.appendChild(p);
			if (repeated.has(item.user.screen_name?.toLowerCase())) {
				const identity = document.createElement('p');
				identity.textContent = t(currentLocale, 'history.sharedHandle', { id: String(item.user_id) });
				div.appendChild(identity);
			}

			const p2 = document.createElement('p');
			const reason = formatReason(currentLocale, item.reason, item.external_reason);
			p2.textContent = t(currentLocale, 'history.item.reason', { reason });
			div.appendChild(p2);

			const p3 = document.createElement('p');
			const state = stateLabel(item, currentLocale);
			if (item.state === HistoryStateBlocked || item.state === HistoryStateUnblocked) {
				reasons[item.reason]++;
			}
			p3.textContent = t(currentLocale, 'history.item.currentState', { state });
			div.appendChild(p3);

			const p4 = document.createElement('p');
			const time = new Date(item.time);
			const datetime = formatHistoryTimestamp(time, currentLocale);
			p4.textContent = t(currentLocale, 'history.item.stateOnDate', { state, datetime });
			div.appendChild(p4);

			queueDiv.appendChild(div);
		});

	document
		.getElementsByName('blocked-users-count')
		.forEach(e => (e.textContent = commafy(blockedCount)));

	if (users.length === 0) {
		queueDiv.textContent = t(
			currentLocale,
			historyCleared ? 'history.clearedEmpty' : 'history.empty',
		);
		detailedCounts.textContent = '';
		return;
	}

	detailedCounts.textContent =
		'(' +
		Object.entries(reasons)
			.map(item => formatHistorySummaryReason(currentLocale, parseInt(item[0], 10)) + ': ' + commafy(item[1]))
			.join(', ') +
		')';
}

let accountRequired = false;

function applyHistoryLocale(locale: SupportedLocale) {
	currentLocale = locale;
	applyDocumentI18n(document, locale);
	document.title = t(locale, 'pageTitle.history');
	if (accountRequired) {
		queueDiv.textContent = t(locale, 'account.wait');
	} else if (loadedUsers !== null) {
		renderHistory(loadedUsers);
	}
}

clearButton.addEventListener('click', async () => {
	if (!confirm(t(currentLocale, 'history.clearConfirm'))) return;
	historyRevision++;
	clearingHistory = true;
	clearButton.disabled = true;
	try {
		await ClearHistory(await pageKey());
		historyCleared = true;
		loadedUsers = [];
		queueDiv.textContent = t(currentLocale, 'history.clearedEmpty');
		detailedCounts.textContent = '';
		resetCounter.style.display = 'none';
		document.getElementsByName('blocked-users-count').forEach(node => { node.textContent = '0'; });
		status.textContent = t(currentLocale, 'history.status.cleared');
	} catch {
		status.textContent = t(currentLocale, 'history.status.clearFailed');
	} finally {
		clearingHistory = false;
		clearButton.disabled = false;
	}
});

applyHistoryLocale(currentLocale);
watchLocale(applyHistoryLocale);

const matchHistoryCount = document.querySelector<HTMLButtonElement>('#match-history-count')!;
let mismatch: { blockedCount: number; count: number } | null = null;
let historyRevision = 0;
let refreshing = false;
let clearingHistory = false;

matchHistoryCount.addEventListener('click', async () => {
	if (!mismatch) return;
	const { blockedCount, count } = mismatch;
	historyRevision++;
	matchHistoryCount.disabled = true;
	status.textContent = '';
	try {
		if (historyCleared) return;
		const response = await api.runtime.sendMessage<RuntimeMessage, MessageResponse>({
			action: MatchHistoryCountAction,
			binding: documentBinding(),
			data: { history: blockedCount, toolbar: count },
		});
		if (response?.status !== SuccessStatus) throw new Error('Could not match the toolbar count');
		if (!response.result) {
			status.textContent = t(currentLocale, 'history.status.countsChanged');
			return;
		}
		console.log(logstr, 'reset block counter to', blockedCount);
		resetCounter.style.display = 'none';
	} catch {
		status.textContent = t(currentLocale, 'history.status.matchFailed');
	} finally {
		matchHistoryCount.disabled = false;
	}
});

async function refreshHistory() {
	if (refreshing || matchHistoryCount.disabled || clearingHistory) return;
	const revision = historyRevision;
	refreshing = true;
	try {
		const key = await activePageKey();
		if (revision !== historyRevision) return;
		if (!key) {
			accountRequired = true;
			loadedUsers = null;
			mismatch = null;
			resetCounter.style.display = 'none';
			clearButton.disabled = true;
			detailedCounts.textContent = '';
			queueDiv.textContent = t(currentLocale, 'account.wait');
			return;
		}
		accountRequired = false;
		const users = await WholeHistory(key);
		if (revision !== historyRevision) return;
		if (users.length && historyCleared) {
			historyCleared = false;
			status.textContent = '';
		}
		if (JSON.stringify(users) !== JSON.stringify(loadedUsers)) renderHistory(users);
		const blockedCount = users.filter(countsAsHandled).length;
		const items = await api.storage.local.get({ BlockCounter: 0 });
		if (revision !== historyRevision) return;
		const count = items.BlockCounter as number;
		mismatch = historyCleared || blockedCount === count ? null : { blockedCount, count };
		resetCounter.style.display = mismatch ? 'block' : 'none';
		document.getElementById('block-counter-current-value')!.textContent = commafy(count);
	} catch (error) {
		console.error(logstr, 'could not refresh history', error);
		if (loadedUsers === null) queueDiv.textContent = t(currentLocale, 'history.status.loadFailed');
	} finally {
		if (revision === historyRevision && !accountRequired) clearButton.disabled = false;
		refreshing = false;
	}
}

void loadLocale()
	.then(({ locale }) => applyHistoryLocale(locale))
	.catch(() => undefined)
	.finally(() => {
		void refreshHistory();
		window.setInterval(refreshHistory, 60_000);
	});

showQueueStatus(() => currentLocale);

void showAccount('history', stateLabel);
