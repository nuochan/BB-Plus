import { activePageKey, pageKey, showAccount } from '../../account_page';
import { showQueueStatus } from '../../queue_status';
import { commafy, importQueueAccounts, notifyQueueReady, updateSafelist, UsernameElement } from '../../utilities';
import { parseQueueImport } from '../../models/import_lists';
import { LocalResetPendingKey } from '../../models/startup_consent';
import { api, logstr } from '../../constants';
import { ClearQueue, RemoveUsersFromQueue, RetryHeldQueueUser, WholeQueue } from '../../background/db';
import {
	applyDocumentI18n,
	DefaultLanguage,
	formatReason,
	loadLocale,
	resolveActiveLocale,
	t,
	watchLocale,
} from '../../i18n/index';
import type { SupportedLocale } from '../../i18n/index';
import '../style.css';
import './style.css';

const queueDiv = document.getElementById('block-queue') as HTMLElement;
const clearQueueButton = document.querySelector<HTMLButtonElement>('#clear-queue')!;
const clearStatus = document.getElementById('queue-clear-status') as HTMLElement;
const dbLimitReached = document.getElementById('db-limit-reached') as HTMLElement;
let clearingQueue = false;
let currentLocale: SupportedLocale = resolveActiveLocale(DefaultLanguage);
let loadedItems: QueuedAccount[] | null = null;
let accountRequired = false;
let inputStatusHasCustomMessage = false;

function applyQueueLocale(locale: SupportedLocale) {
	currentLocale = locale;
	applyDocumentI18n(document, locale);
	document.title = t(locale, 'pageTitle.queue');
	if (accountRequired) {
		queueDiv.textContent = t(locale, 'account.wait');
	} else if (loadedItems !== null) {
		renderQueue(loadedItems);
	}
	if (!inputStatusHasCustomMessage) {
		const importLabel = document.getElementById('block-import-label');
		const inputStatus = importLabel?.firstElementChild as HTMLElement | null;
		if (inputStatus) {
			inputStatus.textContent = t(locale, 'queue.import.defaultPrompt');
		}
	}
}

async function unqueueUser(userId: string, screenName: string, safelist: boolean) {
	if (safelist) {
		await updateSafelist({ kind: 'manual-add', entries: [[String(userId), screenName]] });
	}

	if (!await RemoveUsersFromQueue([userId], await pageKey())) {
		throw new Error(t(currentLocale, 'queue.error.inProgress'));
	}
}

function renderQueue(items: QueuedAccount[]) {
	loadedItems = items;
	clearQueueButton.disabled = clearingQueue || items.length === 0;
	dbLimitReached.hidden = items.length < 10_000;
	if (items.length === 0) {
		queueDiv.textContent = t(currentLocale, 'queue.empty');
		return;
	}

	queueDiv.replaceChildren();
	let position = 0;
	for (const { user, user_id, delivery, reason, external_reason } of items) {
		const div = document.createElement('div');
		const account = UsernameElement(user.name, user.screen_name);
		if (!delivery) {
			const positionLabel = document.createElement('span');
			positionLabel.className = 'queue-position';
			positionLabel.textContent = `#${commafy(++position)}`;
			account.prepend(positionLabel, ' ');
		}
		const reasonLabel = document.createElement('span');
		reasonLabel.className = 'queue-reason';
		reasonLabel.textContent = formatReason(currentLocale, reason, external_reason);
		account.appendChild(reasonLabel);
		div.appendChild(account);
		queueDiv.appendChild(div);

		if (delivery) {
			const status = document.createElement('p');
			status.className = 'queue-status';
			status.textContent = t(
				currentLocale,
				delivery === 'sending' ? 'queue.status.sending' : 'queue.status.needsReview',
			);
			div.appendChild(status);
		}
		if (delivery === 'sending') continue;

		const actions = document.createElement('span');
		actions.className = 'queue-actions';
		div.appendChild(actions);

		const addButton = (label: string, run: () => Promise<void>) => {
			const button = document.createElement('button');
			button.textContent = label;
			button.onclick = async () => {
				const buttons = div.querySelectorAll('button');
				buttons.forEach(control => { control.disabled = true; });
				try {
					await run();
					await loadQueue();
				} catch (error) {
					alert(error instanceof Error ? error.message : String(error));
					buttons.forEach(control => { control.disabled = false; });
				}
			};
			actions.appendChild(button);
			return button;
		};
		addButton(t(currentLocale, 'queue.action.remove'), () => unqueueUser(user_id, user.screen_name, false));
		addButton(t(currentLocale, 'queue.action.neverBlock'), () => unqueueUser(user_id, user.screen_name, true));

		if (delivery === 'needs-review') {
			const retry = addButton(t(currentLocale, 'queue.action.retry'), async () => {
				if (!confirm(t(currentLocale, 'queue.retryConfirm'))) return;
				if (!await RetryHeldQueueUser(user_id, await pageKey())) {
					throw new Error(t(currentLocale, 'queue.error.changed'));
				}
				await notifyQueueReady();
			});
			retry.className = 'queue-retry';
		}
	}
}

let queueRead = 0;
let refreshing = false;

async function loadQueue(automatic = false) {
	const read = ++queueRead;
	const key = await activePageKey();
	if (read !== queueRead) return;
	if (!key) {
		accountRequired = true;
		loadedItems = null;
		clearQueueButton.disabled = true;
		dbLimitReached.hidden = true;
		queueDiv.textContent = t(currentLocale, 'account.wait');
		return;
	}
	accountRequired = false;
	const items = await WholeQueue(key);
	if (read !== queueRead) return;
	if (automatic && (queueBusy() || JSON.stringify(items) === JSON.stringify(loadedItems))) return;
	renderQueue(items);
}

function queueBusy() {
	return clearingQueue || !!queueDiv.querySelector('button:disabled') ||
		document.querySelector<HTMLInputElement>('#block-import')?.disabled;
}

async function refreshQueue() {
	if (refreshing || queueBusy()) return;
	refreshing = true;
	try {
		await loadQueue(true);
	} catch (error) {
		console.error(logstr, 'could not refresh the queue', error);
	} finally {
		refreshing = false;
	}
}

clearQueueButton.addEventListener('click', async () => {
	if (!confirm(t(currentLocale, 'queue.clearConfirm'))) return;
	clearingQueue = true;
	clearQueueButton.disabled = true;
	clearStatus.textContent = '';
	try {
		const { inProgress } = await ClearQueue(await pageKey());
		clearStatus.textContent = t(
			currentLocale,
			inProgress ? 'queue.clearDoneInProgress' : 'queue.clearDone',
		);
		await loadQueue().catch(error => {
			console.error(logstr, 'could not refresh the cleared queue', error);
			clearStatus.textContent += ' ' + t(currentLocale, 'queue.clearRefreshHint');
		});
	} catch (error) {
		console.error(logstr, 'could not clear the queue', error);
		clearStatus.textContent = t(currentLocale, 'queue.clearFailed');
	} finally {
		clearingQueue = false;
		clearQueueButton.disabled = queueDiv.childElementCount === 0;
	}
});

applyQueueLocale(currentLocale);
watchLocale(applyQueueLocale);
void loadLocale()
	.then(({ locale }) => applyQueueLocale(locale))
	.catch(() => undefined)
	.finally(() => {
		loadQueue().catch(error => console.error(logstr, 'could not load the queue', error));
		window.setInterval(refreshQueue, 60_000);
	});

document.addEventListener('DOMContentLoaded', () => {
	applyQueueLocale(currentLocale);

	const importButton = document.getElementById('import-button') as HTMLElement;
	const importArrow = document.getElementById('import-arrow') as HTMLElement;
	const importBlock = document.getElementById('importer') as HTMLElement;

	function setImporterOpen(open: boolean) {
		importBlock.hidden = !open;
		importButton.setAttribute('aria-expanded', String(open));
		importArrow.textContent = open ? '▴' : '▾';
	}

	setImporterOpen(location.hash === '#importer');
	importButton.addEventListener('click', event => {
		event.preventDefault();
		setImporterOpen(importBlock.hidden);
	});

	const input = document.getElementById('block-import') as HTMLInputElement;
	const importLabel = document.getElementById('block-import-label') as HTMLElement;
	const inputStatus = importLabel.firstElementChild as HTMLElement;
	inputStatus.textContent = t(currentLocale, 'queue.import.defaultPrompt');
	let resetGeneration = 0;
	api.storage.local.onChanged.addListener(items => {
		if (items[LocalResetPendingKey]?.newValue === true) resetGeneration++;
	});
	async function onInput(files: FileList | null | undefined) {
		if (!files?.length || input.disabled) return;
		const generation = resetGeneration;
		const batch = Array.from(files);
		input.disabled = true;
		input.value = '';
		inputStatusHasCustomMessage = true;
		inputStatus.textContent = t(currentLocale, 'queue.import.importing');
		let added = 0;
		let safelisted = 0;
		let duplicates = 0;
		const issues: string[] = [];
		try {
			for (const [index, file] of batch.entries()) {
				let users: BlockUser[];
				try {
					users = parseQueueImport(await file.text());
				} catch (error) {
					const message =
						error instanceof SyntaxError
							? t(currentLocale, 'queue.import.invalidJson')
							: (error as Error).message;
					issues.push(t(currentLocale, 'queue.import.fileIssue', { index: index + 1, message }));
					continue;
				}
				if (generation !== resetGeneration) return;

				const result = await importQueueAccounts(users);
				if (generation !== resetGeneration) return;
				added += result.added;
				safelisted += result.safelisted;
				duplicates += result.duplicates + result.queued;
				if (result.conflictingHandles > 0) {
					issues.push(
						t(currentLocale, 'queue.import.conflictingHandles', {
							count: commafy(result.conflictingHandles),
						}),
					);
				}
			}
		} catch (error) {
			console.error(logstr, 'queue import could not finish', error);
			issues.push(t(currentLocale, 'queue.import.saveFailed'));
		} finally {
			const interrupted = generation !== resetGeneration;
			inputStatus.textContent = interrupted
				? t(currentLocale, 'queue.import.interrupted')
				: [
						t(currentLocale, 'queue.import.summary', {
							added: commafy(added),
							safelisted: commafy(safelisted),
							duplicates: commafy(duplicates),
						}),
						...issues,
					].join(' ');
			input.disabled = false;
			if (added > 0 && !interrupted) {
				await notifyQueueReady();
				await loadQueue().catch(error => console.error(logstr, 'could not refresh the queue', error));
			}
		}
	}

	input.addEventListener('input', () => void onInput(input.files));
	importLabel.addEventListener('dragenter', e => e.preventDefault());
	importLabel.addEventListener('dragover', e => e.preventDefault());
	importLabel.addEventListener('drop', e => {
		e.preventDefault();
		onInput(e?.dataTransfer?.files);
	});
});

showQueueStatus(() => currentLocale);

void showAccount('queue');
