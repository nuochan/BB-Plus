import { api, HistoryStateBlocked, ReasonExternal, ReasonMap, logstr } from '../../constants';
import {
	AddUserToQueue,
	ConnectDb,
	RemoveUsersFromQueue,
	WholeHistory,
	WholeQueue,
} from '../../background/db';
import {
	formatMxgaReason,
	mergeIds,
	parseMxgaApiList,
	parseMxgaList,
	prioritizeBlacklist,
} from '../../models/mxga';
import type { MxgaList } from '../../models/mxga';
import { buildMxgaBackup } from '../../models/mxga_export';
import type { BlockRecordLike } from '../../models/mxga_export';
import { notifyQueueReady } from '../../utilities';
import '../style.css';
import './style.css';

const MXGA_API = 'https://x.zuoluo.tv';

const fileInput = document.getElementById('import-file') as HTMLInputElement;
const status = document.getElementById('import-status') as HTMLElement;
const fetchLimit = document.getElementById('fetch-limit') as HTMLInputElement;
const fetchBlacklist = document.getElementById('fetch-blacklist') as HTMLElement;
const fetchWhitelist = document.getElementById('fetch-whitelist') as HTMLElement;
const preview = document.getElementById('preview') as HTMLElement;
const previewKind = document.getElementById('preview-kind') as HTMLElement;
const previewCounts = document.getElementById('preview-counts') as HTMLElement;
const previewBreakdown = document.getElementById('preview-breakdown') as HTMLElement;
const blacklistActions = document.getElementById('blacklist-actions') as HTMLElement;
const whitelistActions = document.getElementById('whitelist-actions') as HTMLElement;
const queueLimit = document.getElementById('queue-limit') as HTMLInputElement;
const queueButton = document.getElementById('queue-import') as HTMLElement;
const whitelistButton = document.getElementById('whitelist-import') as HTMLElement;
const whitelistClear = document.getElementById('whitelist-clear') as HTMLElement;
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

async function refreshWhitelistCount() {
	const stored =
		((await api.storage.local.get({ mxgaWhitelist: [] })).mxgaWhitelist as string[]) ?? [];
	whitelistCount.innerText = String(stored.length);
}

refreshWhitelistCount();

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
}

function renderPreview() {
	if (!list) {
		resetPreview();
		return;
	}

	preview.hidden = false;
	previewKind.innerText = list.kind === 'blacklist' ? 'MXGA blacklist' : 'MXGA whitelist';

	const generated = list.generatedAt
		? new Date(list.generatedAt).toISOString().slice(0, 10)
		: 'unknown date';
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

	try {
		const parsed = JSON.parse(await file.text());
		list = parseMxgaList(parsed);
		renderPreview();
		setStatus(
			list.kind === 'blacklist'
				? 'blacklist loaded. Choose how many accounts to queue.'
				: 'whitelist loaded. Add it to the local safelist.',
		);
	} catch (error) {
		resetPreview();
		setStatus(`could not read ${file.name}: ${(error as Error).message}`);
	}
});

async function fetchLatest(kind: 'blacklist' | 'whitelist') {
	const requested = parseInt(fetchLimit.value, 10) || 100;
	const limit = Math.max(1, Math.min(kind === 'blacklist' ? 500 : 2000, requested));
	fetchBlacklist.classList.add('disabled');
	fetchWhitelist.classList.add('disabled');
	setStatus(`fetching the latest MXGA ${kind}...`);

	try {
		const endpoint = kind === 'blacklist' ? '/v1/list' : '/v1/whitelist';
		const response = await fetch(`${MXGA_API}${endpoint}?limit=${limit}`, {
			headers: { accept: 'application/json' },
		});
		if (!response.ok) {
			throw new Error(`MXGA returned HTTP ${response.status}`);
		}
		list = parseMxgaApiList(kind, await response.json());
		renderPreview();
		setStatus(
			`fetched ${list.entries.length} ${kind} entries from MXGA; choose an action below.`,
		);
	} catch (error) {
		resetPreview();
		setStatus(`could not fetch the MXGA ${kind}: ${(error as Error).message}`);
	} finally {
		fetchBlacklist.classList.remove('disabled');
		fetchWhitelist.classList.remove('disabled');
	}
}

fetchBlacklist.addEventListener('click', () => fetchLatest('blacklist'));
fetchWhitelist.addEventListener('click', () => fetchLatest('whitelist'));

queueButton.addEventListener('click', async () => {
	if (!list || list.kind !== 'blacklist') {
		return;
	}

	const limit = Math.max(1, Math.min(5000, parseInt(queueLimit.value, 10) || 100));
	const existingWhitelist =
		((await api.storage.local.get({ mxgaWhitelist: [] })).mxgaWhitelist as string[]) ?? [];
	const whitelisted = new Set(existingWhitelist);
	const candidates = prioritizeBlacklist(list.entries, limit).filter(
		entry => entry.userId !== null && !whitelisted.has(entry.userId),
	);

	if (candidates.length === 0) {
		setStatus('nothing to queue: no entries with an X numeric ID remain.');
		return;
	}

	const confirmed = confirm(
		`Queue ${candidates.length} MXGA accounts for blocking or muting?\n\n` +
			'Safe pacing allows roughly one block every 45 seconds to 4 minutes.',
	);
	if (!confirmed) {
		return;
	}

	queueButton.classList.add('disabled');
	let queued = 0;
	try {
		await ConnectDb();
		for (const entry of candidates) {
			await AddUserToQueue({
				user_id: entry.userId as string,
				user: { name: entry.handle, screen_name: entry.handle },
				reason: ReasonExternal,
				external_reason: formatMxgaReason(entry),
			});
			queued++;
			if (queued % 25 === 0) {
				setStatus(`queued ${queued}/${candidates.length}...`);
			}
		}
		setStatus(
			`queued ${queued} accounts. The consumer will block or mute them at the safe pacing; review the queue page before leaving it running.`,
		);
	} catch (error) {
		console.error(logstr, error);
		setStatus(`queued ${queued} accounts, then stopped: ${(error as Error).message}`);
	} finally {
		queueButton.classList.remove('disabled');
		if (queued > 0) {
			await notifyQueueReady();
		}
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

	const existing =
		((await api.storage.local.get({ mxgaWhitelist: [] })).mxgaWhitelist as string[]) ?? [];
	const before = new Set(existing);
	const merged = mergeIds(existing, ids);
	const added = merged.filter(id => !before.has(id)).length;
	await api.storage.local.set({ mxgaWhitelist: merged });
	const removed = await RemoveUsersFromQueue(ids);

	setStatus(
		`local MXGA safelist now holds ${merged.length} accounts. ${added} were new. ` +
			(removed ? 'Matching queued entries were removed.' : 'A matching request already in progress may finish.'),
	);
	await refreshWhitelistCount();
});

whitelistClear.addEventListener('click', async () => {
	await api.storage.local.set({ mxgaWhitelist: [] });
	await refreshWhitelistCount();
	setStatus('cleared the imported MXGA safelist.');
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
