import { api, HistoryStateBlocked, HistoryStateGone, ReasonExternal, ReasonMap, logstr } from '../../constants';
import { QueuedAccountIds, WholeHistory, WholeQueue } from '../../background/db';
import {
	formatMxgaReason,
	parseMxgaApiList,
	parseMxgaList,
	recentUnavailableIds,
	selectBlacklist,
} from '../../models/mxga';
import type { MxgaList } from '../../models/mxga';
import { buildMxgaBackup } from '../../models/mxga_export';
import type { BlockRecordLike } from '../../models/mxga_export';
import { importQueueAccounts, notifyQueueReady, updateSafelist } from '../../utilities';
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
const whitelistButton = document.getElementById('whitelist-import') as HTMLButtonElement;
const whitelistClear = document.getElementById('whitelist-clear') as HTMLButtonElement;
const whitelistCount = document.getElementById('whitelist-count') as HTMLElement;
const exportButton = document.getElementById('export-mxga') as HTMLElement;
const exportQueue = document.getElementById('export-queue') as HTMLInputElement;
const exportStatus = document.getElementById('export-status') as HTMLElement;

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
	const [{ unblocked }, { mxgaWhitelist }, history, queued] = await Promise.all([
		api.storage.sync.get({ unblocked: {} }),
		api.storage.local.get({ mxgaWhitelist: [] as string[] }),
		WholeHistory(),
		QueuedAccountIds(),
	]);
	return {
		safelisted: new Set([...Object.keys(unblocked), ...mxgaWhitelist]),
		unavailable: recentUnavailableIds(history, HistoryStateGone),
		queued,
	};
}

function showCandidateCounts(selection: ReturnType<typeof selectBlacklist>, limit: number) {
	const { candidates, eligible, skipped } = selection;
	const remaining = eligible > candidates.length ? ` ${eligible} eligible in total.` : '';
	candidateCounts.textContent =
		`${candidates.length} of ${limit} requested candidates from this list. ` +
		`Excluded ${skipped.safelisted} safelisted, ${skipped.unavailable} recently unavailable, ` +
		`${skipped.duplicates} duplicate entries, and ${skipped.queued} already queued.${remaining}`;
	const rows = candidates.slice(0, 10).map(entry => {
		const row = document.createElement('li');
		const confidence = entry.confidence === null ? 'confidence unavailable' : `confidence ${entry.confidence}`;
		row.textContent = `@${entry.handle} · ${confidence}`;
		return row;
	});
	rankedCandidateList.replaceChildren(...rows);
	rankedCandidates.hidden = rows.length === 0;
	queueButton.disabled = queueing || candidates.length === 0;
}

async function refreshBlacklistPreview() {
	const source = list;
	if (source?.kind !== 'blacklist' || queueing) return;
	const revision = ++previewRevision;
	queueButton.disabled = true;
	rankedCandidates.hidden = true;
	candidateCounts.textContent = 'Checking local exclusions…';
	try {
		const { safelisted, unavailable, queued } = await loadLocalExclusions();
		if (list !== source || revision !== previewRevision || queueing) return;
		const limit = requestedQueueCount();
		showCandidateCounts(selectBlacklist(source.entries, limit, safelisted, unavailable, queued), limit);
	} catch (error) {
		if (list === source && revision === previewRevision) {
			candidateCounts.textContent = 'Could not read local exclusions. Reload the list to try again.';
			console.error(logstr, 'could not read local import exclusions', error);
		}
	}
}

queueLimit.addEventListener('input', refreshBlacklistPreview);

async function refreshWhitelistCount() {
	const stored =
		((await api.storage.local.get({ mxgaWhitelist: [] })).mxgaWhitelist as string[]) ?? [];
	whitelistCount.innerText = String(stored.length);
}

const showWhitelistError = (error: unknown) => {
	console.error(logstr, 'could not update the imported MXGA safelist', error);
	setStatus(`Could not update the imported MXGA safelist. ${(error as Error).message}`);
};

void refreshWhitelistCount().catch(showWhitelistError);

function setStatus(message: string) {
	status.innerText = message;
}

function resetPreview() {
	list = null;
	preview.hidden = true;
	blacklistActions.hidden = true;
	whitelistActions.hidden = true;
	previewKind.innerText = '';
	previewCounts.innerText = '';
	previewBreakdown.innerText = '';
	candidateCounts.textContent = '';
	rankedCandidates.open = false;
	rankedCandidates.hidden = true;
	rankedCandidateList.replaceChildren();
}

function renderPreview() {
	if (!list) {
		resetPreview();
		return;
	}

	preview.hidden = false;
	previewKind.innerText = list.kind === 'blacklist' ? 'MXGA blacklist' : 'MXGA whitelist';

	const date = new Date(list.generatedAt ?? NaN);
	const generated = Number.isNaN(date.valueOf()) ? 'unknown date' : date.toISOString().slice(0, 10);
	previewCounts.innerText = `${list.entries.length} entries, ${list.withoutId} without an X numeric ID, generated ${generated}`;

	if (list.kind === 'blacklist') {
		const byVerdict = new Map<string, number>();
		for (const entry of list.entries) {
			const key = entry.verdict ?? 'unlabelled';
			byVerdict.set(key, (byVerdict.get(key) ?? 0) + 1);
		}
		previewBreakdown.innerText = [...byVerdict.entries()]
			.map(([verdict, count]) => `${verdict}: ${count}`)
			.join(' · ');
		blacklistActions.hidden = false;
		whitelistActions.hidden = true;
		void refreshBlacklistPreview();
	} else {
		previewBreakdown.innerText = 'accounts the MXGA maintainers have confirmed as legitimate';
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
			list.kind === 'blacklist'
				? 'blacklist loaded. Choose how many accounts to queue.'
				: 'whitelist loaded. Add it to the local safelist.',
		);
	} catch (error) {
		if (revision !== sourceRevision) return;
		resetPreview();
		setStatus(`could not read ${file.name}: ${(error as Error).message}`);
	}
});

async function fetchLatest(kind: 'blacklist' | 'whitelist') {
	const requested = parseInt(fetchLimit.value, 10) || 100;
	const limit = Math.max(1, Math.min(kind === 'blacklist' ? 500 : 2000, requested));
	const revision = ++sourceRevision;
	resetPreview();
	fetchBlacklist.disabled = true;
	fetchWhitelist.disabled = true;
	setStatus(`fetching the latest MXGA ${kind}...`);

	try {
		const endpoint = kind === 'blacklist' ? '/v1/list' : '/v1/whitelist';
		const response = await fetch(`${MXGA_API}${endpoint}?limit=${limit}`, {
			headers: { accept: 'application/json' },
		});
		if (!response.ok) {
			throw new Error(`MXGA returned HTTP ${response.status}`);
		}
		const parsed = await response.json();
		if (revision !== sourceRevision) return;
		list = parseMxgaApiList(kind, parsed);
		renderPreview();
		setStatus(
			`fetched ${list.entries.length} ${kind} entries from MXGA; choose an action below.`,
		);
	} catch (error) {
		if (revision !== sourceRevision) return;
		resetPreview();
		setStatus(`could not fetch the MXGA ${kind}: ${(error as Error).message}`);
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
		const selection = selectBlacklist(source.entries, limit, initial.safelisted, initial.unavailable, initial.queued);
		showCandidateCounts(selection, limit);
		if (!selection.candidates.length || !confirm(
			`Queue ${selection.candidates.length} MXGA candidates for blocking or muting?\n\n` +
				'BB-Plus processes the queue at your configured interval.',
		)) return;

		const result = await importQueueAccounts(selection.candidates.map(entry => ({
			user_id: entry.userId,
			user: { name: entry.handle, screen_name: entry.handle },
			reason: ReasonExternal,
			external_reason: formatMxgaReason(entry),
		})));
		if (result.added > 0) await notifyQueueReady();
		if (list === source) {
			const skipped = result.safelisted + result.unavailable + result.duplicates;
			const change = skipped ? ` Skipped ${skipped} newly excluded or already queued.` : '';
			setStatus(`Added ${result.added} ${result.added === 1 ? 'account' : 'accounts'} to the queue.${change}`);
		}
	} catch (error) {
		console.error(logstr, error);
		if (list === source) setStatus('Could not save the Queue import. Try again.');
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
		setStatus('nothing to add: the whitelist has no X numeric IDs.');
		return;
	}

	const source = list;
	whitelistButton.disabled = whitelistClear.disabled = true;
	try {
		const { total, added, queueUpdate } = await updateSafelist({ kind: 'mxga-add', ids: [...new Set(ids)] });
		const queueMessage = {
			complete: 'Matching queued entries were removed.',
			'in-progress': 'A matching request already in progress may finish.',
			failed: 'The safelist was saved. Retry the import to remove matching queued entries.',
		}[queueUpdate];
		whitelistCount.textContent = String(total);
		if (list === source) setStatus(`The MXGA safelist holds ${total} accounts. ${added} added. ${queueMessage}`);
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
		if (list === source) setStatus('Cleared the imported MXGA safelist.');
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
		const history = await WholeHistory();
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
			const queued = await WholeQueue();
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
		exportStatus.innerText = `exported ${backup.data.hidden.records.length} accounts (${withVerdict} with an MXGA verdict).`;
	} catch (error) {
		console.error(logstr, error);
		exportStatus.innerText = `export failed: ${(error as Error).message}`;
	} finally {
		exportButton.classList.remove('disabled');
	}
});
