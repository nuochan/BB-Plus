import { pageKey, showAccount } from '../../account_page';
import {
	api,
	DefaultOptions,
	HistoryStateBlocked,
	HistoryStateGone,
	HistoryStateUnblocked,
	ReasonExternal,
	ReasonMap,
	logstr,
} from '../../constants';
import { QueuedAccountIndex, WholeHistory, WholeQueue } from '../../background/db';
import {
	alreadyHandledIds,
	formatMxgaReason,
	parseMxgaApiList,
	parseMxgaList,
	rankMxgaEntries,
	recentUnavailableIds,
	selectBlacklist,
} from '../../models/mxga';
import type { MxgaList } from '../../models/mxga';
import { buildMxgaBackup } from '../../models/mxga_export';
import type { BlockRecordLike } from '../../models/mxga_export';
import { importQueueAccounts, notifyQueueReady, updateSafelist } from '../../utilities';
import {
	applyDocumentI18n,
	DefaultLanguage,
	loadLocale,
	resolveActiveLocale,
	t,
	watchLocale,
} from '../../i18n/index';
import type { SupportedLocale } from '../../i18n/index';
import '../style.css';
import './style.css';

const MXGA_API = 'https://x.zuoluo.tv';

const fileInput = document.getElementById('import-file') as HTMLInputElement;
const status = document.getElementById('import-status') as HTMLElement;
const fetchLimit = document.getElementById('fetch-limit') as HTMLInputElement;
const fetchBlacklist = document.getElementById('fetch-blacklist') as HTMLButtonElement;
const fetchWhitelist = document.getElementById('fetch-whitelist') as HTMLButtonElement;
const preview = document.getElementById('preview') as HTMLElement;
const previewKind = document.getElementById('preview-kind') as HTMLElement;
const previewCounts = document.getElementById('preview-counts') as HTMLElement;
const previewBreakdown = document.getElementById('preview-breakdown') as HTMLElement;
const blacklistActions = document.getElementById('blacklist-actions') as HTMLElement;
const whitelistActions = document.getElementById('whitelist-actions') as HTMLElement;
const queueLimit = document.getElementById('queue-limit') as HTMLInputElement;
const queueButton = document.getElementById('queue-import') as HTMLButtonElement;
const candidateCounts = document.getElementById('candidate-counts') as HTMLElement;
const rankedCandidates = document.getElementById('ranked-candidates') as HTMLDetailsElement;
const rankedCandidateList = document.getElementById('ranked-candidate-list') as HTMLOListElement;
const conflictingHandlesDetails = document.getElementById('conflicting-handles') as HTMLDetailsElement;
const conflictingHandleList = document.getElementById('conflicting-handle-list') as HTMLUListElement;
const whitelistButton = document.getElementById('whitelist-import') as HTMLButtonElement;
const whitelistClear = document.getElementById('whitelist-clear') as HTMLButtonElement;
const whitelistCount = document.getElementById('whitelist-count') as HTMLElement;
const exportButton = document.getElementById('export-mxga') as HTMLElement;
const exportQueue = document.getElementById('export-queue') as HTMLInputElement;
const exportStatus = document.getElementById('export-status') as HTMLElement;

let currentLocale: SupportedLocale = resolveActiveLocale(DefaultLanguage);

function applyImportLocale(locale: SupportedLocale) {
	currentLocale = locale;
	applyDocumentI18n(document, locale);
	document.title = t(locale, 'pageTitle.import');
	if (list) {
		renderPreview();
	}
}

function downloadJson(filename: string, value: unknown) {
	const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = filename;
	anchor.click();
	setTimeout(() => URL.revokeObjectURL(url), 0);
}

let list: MxgaList | null = null;
let sourceRevision = 0;
let queueing = false;
let previewRevision = 0;

function requestedQueueCount(): number {
	return Math.max(1, Math.min(5000, parseInt(queueLimit.value, 10) || 100));
}

async function loadLocalExclusions() {
	const scope = await pageKey();
	const [{ unblocked, mute }, { mxgaWhitelist }, history, queueIndex] = await Promise.all([
		api.storage.sync.get({ unblocked: {}, mute: DefaultOptions.mute }),
		api.storage.local.get({ mxgaWhitelist: [] as string[] }),
		WholeHistory(scope),
		QueuedAccountIndex(scope),
	]);
	const targetAction: HistoryAction = mute ? 'mute' : 'block';
	return {
		safelisted: new Set([...Object.keys(unblocked), ...mxgaWhitelist]),
		unavailable: recentUnavailableIds(history, HistoryStateGone),
		alreadyHandled: alreadyHandledIds(history, targetAction, HistoryStateBlocked, HistoryStateUnblocked),
		queued: queueIndex.ids,
		queuedHandles: queueIndex.handles,
	};
}

function showCandidateCounts(selection: ReturnType<typeof selectBlacklist>, limit: number) {
	const { candidates, eligible, skipped, conflicts } = selection;
	const remaining =
		eligible > candidates.length
			? t(currentLocale, 'import.candidates.eligibleTotal', { eligible })
			: '';
	candidateCounts.textContent =
		t(currentLocale, 'import.candidates.summary', {
			selected: candidates.length,
			limit,
			safelisted: skipped.safelisted,
			unavailable: skipped.unavailable,
			alreadyHandled: skipped.alreadyHandled,
			duplicates: skipped.duplicates,
			queued: skipped.queued,
			conflictingHandles: skipped.conflictingHandles,
		}) + remaining;
	const rows = candidates.slice(0, 10).map(entry => {
		const row = document.createElement('li');
		const confidence =
			entry.confidence === null
				? t(currentLocale, 'import.candidates.confidenceUnavailable')
				: t(currentLocale, 'import.candidates.confidenceValue', { confidence: entry.confidence });
		row.textContent = `@${entry.handle} · ${confidence}`;
		return row;
	});
	rankedCandidateList.replaceChildren(...rows);
	rankedCandidates.hidden = rows.length === 0;
	const conflictRows = conflicts.map(conflict => {
		const row = document.createElement('li');
		row.textContent = t(currentLocale, 'import.conflictingHandlesItem', {
			handle: conflict.handle,
			ids: conflict.userIds.join(', '),
		});
		return row;
	});
	conflictingHandleList.replaceChildren(...conflictRows);
	conflictingHandlesDetails.hidden = conflictRows.length === 0;
	queueButton.disabled = queueing || candidates.length === 0;
}

async function refreshBlacklistPreview() {
	const source = list;
	if (source?.kind !== 'blacklist' || queueing) return;
	const revision = ++previewRevision;
	queueButton.disabled = true;
	rankedCandidates.hidden = true;
	conflictingHandlesDetails.hidden = true;
	candidateCounts.textContent = t(currentLocale, 'import.candidates.checking');
	try {
		const { safelisted, unavailable, alreadyHandled, queued, queuedHandles } = await loadLocalExclusions();
		if (list !== source || revision !== previewRevision || queueing) return;
		const limit = requestedQueueCount();
		showCandidateCounts(
			selectBlacklist(source.entries, limit, safelisted, unavailable, queued, alreadyHandled, queuedHandles),
			limit,
		);
	} catch (error) {
		if (list === source && revision === previewRevision) {
			candidateCounts.textContent = t(currentLocale, 'import.candidates.checkFailed');
			console.error(logstr, 'could not read local import exclusions', error);
		}
	}
}

queueLimit.addEventListener('input', refreshBlacklistPreview);

async function refreshWhitelistCount() {
	const stored =
		((await api.storage.local.get({ mxgaWhitelist: [] })).mxgaWhitelist as string[]) ?? [];
	whitelistCount.textContent = String(stored.length);
}

const showWhitelistError = (error: unknown) => {
	console.error(logstr, 'could not update the imported MXGA safelist', error);
	setStatus(t(currentLocale, 'import.status.whitelistError', { message: (error as Error).message }));
};

applyImportLocale(currentLocale);
watchLocale(applyImportLocale);
void loadLocale()
	.then(({ locale }) => applyImportLocale(locale))
	.catch(() => undefined)
	.finally(() => {
		void refreshWhitelistCount().catch(showWhitelistError);
	});

function setStatus(message: string) {
	status.textContent = message;
}

function resetPreview() {
	list = null;
	preview.hidden = true;
	blacklistActions.hidden = true;
	whitelistActions.hidden = true;
	previewKind.textContent = '';
	previewCounts.textContent = '';
	previewBreakdown.textContent = '';
	candidateCounts.textContent = '';
	rankedCandidates.open = false;
	rankedCandidates.hidden = true;
	rankedCandidateList.replaceChildren();
	conflictingHandlesDetails.open = false;
	conflictingHandlesDetails.hidden = true;
	conflictingHandleList.replaceChildren();
}

function renderPreview() {
	if (!list) {
		resetPreview();
		return;
	}

	preview.hidden = false;
	previewKind.textContent = t(
		currentLocale,
		list.kind === 'blacklist' ? 'import.preview.blacklist' : 'import.preview.whitelist',
	);

	const date = new Date(list.generatedAt ?? NaN);
	const generated = Number.isNaN(date.valueOf())
		? t(currentLocale, 'import.preview.unknownDate')
		: date.toISOString().slice(0, 10);
	previewCounts.textContent = t(currentLocale, 'import.preview.counts', {
		entries: list.entries.length,
		withoutId: list.withoutId,
		date: generated,
	});

	if (list.kind === 'blacklist') {
		const byVerdict = new Map<string, number>();
		for (const entry of list.entries) {
			const key = entry.verdict ?? t(currentLocale, 'import.preview.unlabelled');
			byVerdict.set(key, (byVerdict.get(key) ?? 0) + 1);
		}
		previewBreakdown.textContent = [...byVerdict.entries()]
			.map(([verdict, count]) => `${verdict}: ${count}`)
			.join(' · ');
		blacklistActions.hidden = false;
		whitelistActions.hidden = true;
		void refreshBlacklistPreview();
	} else {
		previewBreakdown.textContent = t(currentLocale, 'import.preview.whitelistDesc');
		blacklistActions.hidden = true;
		whitelistActions.hidden = false;
	}
}

fileInput.addEventListener('change', async () => {
	const file = fileInput.files?.[0];
	if (!file) {
		return;
	}
	fileInput.value = '';
	const revision = ++sourceRevision;
	resetPreview();

	try {
		const parsed = JSON.parse(await file.text());
		if (revision !== sourceRevision) return;
		list = parseMxgaList(parsed);
		renderPreview();
		setStatus(
			t(
				currentLocale,
				list.kind === 'blacklist' ? 'import.status.blacklistLoaded' : 'import.status.whitelistLoaded',
			),
		);
	} catch (error) {
		if (revision !== sourceRevision) return;
		resetPreview();
		setStatus(
			t(currentLocale, 'import.status.fileReadFailed', {
				filename: file.name,
				message: (error as Error).message,
			}),
		);
	}
});

async function fetchLatest(kind: 'blacklist' | 'whitelist') {
	const requested = parseInt(fetchLimit.value, 10) || 100;
	const limit = Math.max(1, Math.min(kind === 'blacklist' ? 500 : 2000, requested));
	const revision = ++sourceRevision;
	resetPreview();
	fetchBlacklist.disabled = true;
	fetchWhitelist.disabled = true;
	setStatus(
		t(
			currentLocale,
			kind === 'blacklist' ? 'import.status.fetchingBlacklist' : 'import.status.fetchingWhitelist',
		),
	);

	try {
		const endpoint = kind === 'blacklist' ? '/v1/list' : '/v1/whitelist';
		const response = await fetch(`${MXGA_API}${endpoint}?limit=${limit}`, {
			headers: { accept: 'application/json' },
		});
		if (!response.ok) {
			throw new Error(t(currentLocale, 'import.status.httpError', { status: response.status }));
		}
		const parsed = await response.json();
		if (revision !== sourceRevision) return;
		list = parseMxgaApiList(kind, parsed);
		renderPreview();
		setStatus(
			t(
				currentLocale,
				kind === 'blacklist' ? 'import.status.fetchedBlacklist' : 'import.status.fetchedWhitelist',
				{ count: list.entries.length },
			),
		);
	} catch (error) {
		if (revision !== sourceRevision) return;
		resetPreview();
		setStatus(
			t(
				currentLocale,
				kind === 'blacklist'
					? 'import.status.fetchBlacklistFailed'
					: 'import.status.fetchWhitelistFailed',
				{ message: (error as Error).message },
			),
		);
	} finally {
		fetchBlacklist.disabled = false;
		fetchWhitelist.disabled = false;
	}
}

fetchBlacklist.addEventListener('click', () => fetchLatest('blacklist'));
fetchWhitelist.addEventListener('click', () => fetchLatest('whitelist'));

queueButton.addEventListener('click', async () => {
	const source = list;
	if (source?.kind !== 'blacklist' || queueing) {
		return;
	}

	queueing = true;
	queueButton.disabled = true;
	const limit = requestedQueueCount();
	try {
		const initial = await loadLocalExclusions();
		if (list !== source || requestedQueueCount() !== limit) return;
		const selection = selectBlacklist(
			source.entries,
			limit,
			initial.safelisted,
			initial.unavailable,
			initial.queued,
			initial.alreadyHandled,
			initial.queuedHandles,
		);
		showCandidateCounts(selection, limit);
		if (
			!selection.candidates.length ||
			!confirm(t(currentLocale, 'import.queueConfirm', { count: selection.candidates.length }))
		) {
			return;
		}

		const rankedEntries = rankMxgaEntries(source.entries);
		const result = await importQueueAccounts(
			rankedEntries.map(entry => ({
				user_id: entry.userId,
				user: { name: entry.handle, screen_name: entry.handle },
				reason: ReasonExternal,
				external_reason: formatMxgaReason(entry),
			})),
			limit,
		);
		if (result.added > 0) await notifyQueueReady();
		if (list === source) {
			const skipped =
				result.safelisted +
				result.unavailable +
				result.alreadyHandled +
				result.duplicates +
				result.queued +
				result.conflictingHandles;
			const change = skipped
				? t(currentLocale, 'import.status.addedSkipped', { skipped })
				: '';
			setStatus(
				t(
					currentLocale,
					result.added === 1 ? 'import.status.addedOne' : 'import.status.addedMany',
					{ added: result.added },
				) + change,
			);
		}
	} catch (error) {
		console.error(logstr, error);
		if (list === source) setStatus(t(currentLocale, 'import.status.queueSaveFailed'));
	} finally {
		queueing = false;
		void refreshBlacklistPreview();
	}
});

whitelistButton.addEventListener('click', async () => {
	if (!list || list.kind !== 'whitelist') {
		return;
	}

	const ids = list.entries
		.map(entry => entry.userId)
		.filter((id): id is string => id !== null);
	if (ids.length === 0) {
		setStatus(t(currentLocale, 'import.status.whitelistEmpty'));
		return;
	}

	const source = list;
	whitelistButton.disabled = whitelistClear.disabled = true;
	try {
		const { total, added, queueUpdate } = await updateSafelist({ kind: 'mxga-add', ids: [...new Set(ids)] });
		const queueMessage = t(
			currentLocale,
			{
				complete: 'import.status.whitelistQueueComplete' as const,
				'in-progress': 'import.status.whitelistQueueInProgress' as const,
				failed: 'import.status.whitelistQueueFailed' as const,
			}[queueUpdate],
		);
		whitelistCount.textContent = String(total);
		if (list === source) {
			setStatus(t(currentLocale, 'import.status.whitelistUpdated', { total, added, queueMessage }));
		}
	} catch (error) {
		if (list === source) showWhitelistError(error);
	} finally {
		whitelistButton.disabled = whitelistClear.disabled = false;
		void refreshBlacklistPreview();
	}
});

whitelistClear.addEventListener('click', async () => {
	const source = list;
	whitelistButton.disabled = whitelistClear.disabled = true;
	try {
		await updateSafelist({ kind: 'mxga-clear' });
		whitelistCount.textContent = '0';
		if (list === source) setStatus(t(currentLocale, 'import.status.whitelistCleared'));
	} catch (error) {
		if (list === source) showWhitelistError(error);
	} finally {
		whitelistButton.disabled = whitelistClear.disabled = false;
		void refreshBlacklistPreview();
	}
});

exportButton.addEventListener('click', async () => {
	exportButton.classList.add('disabled');
	try {
		const history = await WholeHistory(await pageKey());
		const records: BlockRecordLike[] = history
			.filter(item => item.state === HistoryStateBlocked)
			.map(item => ({
				user_id: item.user_id,
				user: item.user,
				reason: item.reason,
				external_reason: item.external_reason,
				time: item.time,
			}));

		if (exportQueue.checked) {
			const queued = await WholeQueue(await pageKey());
			for (const item of queued) {
				if (item.delivery) continue;
				records.push({
					user_id: item.user_id,
					user: item.user,
					reason: item.reason,
					external_reason: item.external_reason,
					time: new Date(),
				});
			}
		}

		const backup = buildMxgaBackup(records, {
			extensionVersion: api.runtime.getManifest().version,
			reasonText: record =>
				record.external_reason ??
				(ReasonMap as Record<number, string>)[record.reason] ??
				'BB-Plus block',
		});
		const stamp = new Date().toISOString().slice(0, 10);
		downloadJson(`bb-plus-mxga-${stamp}.json`, backup);

		const withVerdict = backup.data.hidden.records.filter(record => record.verdict).length;
		exportStatus.textContent = t(currentLocale, 'import.status.exported', {
			count: backup.data.hidden.records.length,
			withVerdict,
		});
	} catch (error) {
		console.error(logstr, error);
		exportStatus.textContent = t(currentLocale, 'import.status.exportFailed', {
			message: (error as Error).message,
		});
	} finally {
		exportButton.classList.remove('disabled');
	}
});

void showAccount('import');
