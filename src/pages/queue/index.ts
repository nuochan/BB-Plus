import { commafy, importQueueAccounts, notifyQueueReady, updateSafelist, UsernameElement } from '../../utilities';
import { parseQueueImport } from '../../models/import_lists';
import { LocalResetPendingKey } from '../../models/startup_consent';
import { api, logstr, ReasonExternal, ReasonMap } from '../../constants';
import { ClearQueue, RemoveUsersFromQueue, RetryHeldQueueUser, WholeQueue } from '../../background/db';
import '../style.css';
import './style.css';

const queueDiv = document.getElementById('block-queue') as HTMLElement;
const clearQueueButton = document.querySelector<HTMLButtonElement>('#clear-queue')!;
const clearStatus = document.getElementById('queue-clear-status') as HTMLElement;
const dbLimitReached = document.getElementById('db-limit-reached') as HTMLElement;
let clearingQueue = false;

async function unqueueUser(userId: string, screenName: string, safelist: boolean) {
	if (safelist) {
		await updateSafelist({ kind: 'manual-add', entries: [[String(userId), screenName]] });
	}

	if (!await RemoveUsersFromQueue([userId])) {
		throw new Error('This request is already in progress. Refresh the queue to review its outcome.');
	}
}

async function loadQueue() {
	const items = await WholeQueue();
	clearQueueButton.disabled = clearingQueue || items.length === 0;
	dbLimitReached.hidden = items.length < 10_000;
	if (items.length === 0) {
		queueDiv.textContent = 'Your block queue is empty.';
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
		reasonLabel.textContent = external_reason?.trim() ||
			(reason === ReasonExternal ? 'External request' : ReasonMap[reason] ?? 'Reason unavailable');
		account.appendChild(reasonLabel);
		div.appendChild(account);
		queueDiv.appendChild(div);

		if (delivery) {
			const status = document.createElement('p');
			status.className = 'queue-status';
			status.textContent = delivery === 'sending'
				? 'Action in progress. Refresh the queue to check its outcome.'
				: 'Outcome unknown. Check the account on X before retrying or removing it.';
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
		addButton('remove', () => unqueueUser(user_id, user.screen_name, false));
		addButton('never block', () => unqueueUser(user_id, user.screen_name, true));

		if (delivery === 'needs-review') {
			const retry = addButton('retry', async () => {
				if (!confirm('Retry this action? First check whether the account is already muted or blocked on X.')) return;
				if (!await RetryHeldQueueUser(user_id)) {
					throw new Error('This queued action changed. Refresh the queue and review its status.');
				}
				await notifyQueueReady();
			});
			retry.className = 'queue-retry';
		}
	}
}

clearQueueButton.addEventListener('click', async () => {
	if (!confirm('Clear all queued accounts in this browser? An action already in progress can finish.')) return;
	clearingQueue = true;
	clearQueueButton.disabled = true;
	clearStatus.textContent = '';
	try {
		const { inProgress } = await ClearQueue();
		clearStatus.textContent = inProgress ? 'Queue cleared. One action was already in progress.' : 'Queue cleared.';
		await loadQueue().catch(error => {
			console.error(logstr, 'could not refresh the cleared queue', error);
			clearStatus.textContent += ' Refresh the page to update the list.';
		});
	} catch (error) {
		console.error(logstr, 'could not clear the queue', error);
		clearStatus.textContent = 'BB-Plus could not clear the queue. Please try again.';
	} finally {
		clearingQueue = false;
		clearQueueButton.disabled = queueDiv.childElementCount === 0;
	}
});

loadQueue().catch(error => console.error(logstr, 'could not load the queue', error));

document.addEventListener('DOMContentLoaded', () => {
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

	const defaultInputText = 'Choose or drop JSON files';
	const input = document.getElementById('block-import') as HTMLInputElement;
	const importLabel = document.getElementById('block-import-label') as HTMLElement;
	const inputStatus = importLabel.firstElementChild as HTMLElement;
	inputStatus.innerText = defaultInputText;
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
		inputStatus.textContent = 'Importing…';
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
					const message = error instanceof SyntaxError ? 'Invalid JSON.' : (error as Error).message;
					issues.push(`File ${index + 1}: ${message}`);
					continue;
				}
				if (generation !== resetGeneration) return;

				const result = await importQueueAccounts(users);
				if (generation !== resetGeneration) return;
				added += result.added;
				safelisted += result.safelisted;
				duplicates += result.duplicates;
			}
		} catch (error) {
			console.error(logstr, 'queue import could not finish', error);
			issues.push('Could not finish saving the queue. Try again.');
		} finally {
			const interrupted = generation !== resetGeneration;
			inputStatus.textContent = interrupted ? 'Import interrupted by the local data reset.' : [
				`Added ${commafy(added)} accounts. Skipped ${commafy(safelisted)} safelisted and ${commafy(duplicates)} duplicate entries.`,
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
