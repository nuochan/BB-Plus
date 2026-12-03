import { commafy, notifyQueueReady, UsernameElement } from '../../utilities';
import { api, logstr } from '../../constants';
import { AddUserToQueue, RemoveUsersFromQueue, RetryHeldQueueUser, WholeQueue } from '../../background/db';
import '../style.css';
import './style.css';

async function unqueueUser(userId: string, screenName: string, safelist: boolean) {
	if (safelist) {
		const { unblocked } = await api.storage.sync.get({ unblocked: {} });
		unblocked[userId] = screenName;
		await api.storage.sync.set({ unblocked });
	}

	if (!await RemoveUsersFromQueue([userId])) {
		throw new Error('This request is already in progress. Refresh the queue to review its outcome.');
	}
}

async function loadQueue() {
	const queueDiv = document.getElementById('block-queue') as HTMLElement;
	const items = await WholeQueue();
	if (items.length === 0) {
		queueDiv.textContent = 'your block queue is empty';
		return;
	}
	if (items.length >= 10e3) {
		const dbLimitReached = document.getElementById('db-limit-reached') as HTMLElement;
		dbLimitReached.style.display = 'block';
	}

	queueDiv.replaceChildren();
	for (const { user, user_id, delivery } of items) {
		const div = document.createElement('div');
		div.appendChild(UsernameElement(user.name, user.screen_name));
		queueDiv.appendChild(div);

		if (delivery) {
			const status = document.createElement('p');
			status.textContent = delivery === 'sending'
				? 'Action in progress. Refresh the queue to check its outcome.'
				: 'Outcome unknown. Check the account on X before retrying or removing it.';
			div.appendChild(status);
		}
		if (delivery === 'sending') continue;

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
			div.appendChild(button);
		};
		addButton('remove', () => unqueueUser(user_id, user.screen_name, false));
		addButton('never block', () => unqueueUser(user_id, user.screen_name, true));

		if (delivery === 'needs-review') {
			addButton('retry', async () => {
				if (!confirm('Retry this action? First check whether the account is already muted or blocked on X.')) return;
				if (!await RetryHeldQueueUser(user_id)) {
					throw new Error('This queued action changed. Refresh the queue and review its status.');
				}
				await notifyQueueReady();
			});
		}
	}
}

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

	const defaultInputText = 'Click or Drag to Import File';
	const input = document.getElementById('block-import') as HTMLInputElement;
	const importLabel = document.getElementById('block-import-label') as HTMLElement;
	const inputStatus = importLabel.firstElementChild as HTMLElement;
	inputStatus.innerText = defaultInputText;
	let timeout: number | null = null;

	function onInput(files: FileList | null | undefined) {
		if (timeout) {
			clearTimeout(timeout);
		}

		if (!files?.length) {
			return;
		}

		const reader = new FileReader();
		let loaded: number = 0;
		let failures: number = 0;
		let safelisted: number = 0;
		reader.addEventListener('load', l => {
			inputStatus.innerText = 'importing...';
			// @ts-ignore
			const payload = l.target.result as string;
			api.storage.sync
				.get({ unblocked: {} })
				.then(items => items.unblocked as { [k: string]: string | null })
				.then(safelist => {
					return new Promise<void>(async resolve => {
						const userList = JSON.parse(payload) as BlockUser[];
						for (const user of userList) {
							try {
								// explicitly check to make sure all fields are populated
								if (
									user?.user_id === undefined ||
									user?.user?.name === undefined ||
									user?.user?.screen_name === undefined ||
									user?.reason === undefined
								) {
									throw new Error('user object could not be processed:');
								}

								if (safelist.hasOwnProperty(user.user_id)) {
									safelisted++;
									continue;
								}

								await AddUserToQueue(user);
								loaded++;
							} catch (_e) {
								const e = _e as Error;
								console.error(logstr, e.message, user, e);
								failures++;
							}
						}
						resolve();
					})
						.then(async () => {
							if (loaded > 0) {
								await notifyQueueReady();
							}
							console.log(
								logstr,
								'successfully loaded',
								loaded,
								'users into queue. failures:',
								failures,
							);
							inputStatus.innerText = `loaded ${commafy(
								loaded,
							)} users into queue (${commafy(failures)} failures)`;
							loadQueue();
						})
						.catch(e => {
							console.error(logstr, e);
							inputStatus.innerText = e.message;
						})
						.finally(() => {
							timeout = setTimeout(() => {
								inputStatus.innerText = 'Click or Drag to Import File';
								timeout = null;
							}, 10e3);
						});
				});
		});
		for (const i of files) {
			reader.readAsText(i);
		}
	}

	input.addEventListener('input', e => {
		const target = e.target as HTMLInputElement;
		onInput(target.files);
	});
	importLabel.addEventListener('dragenter', e => e.preventDefault());
	importLabel.addEventListener('dragover', e => e.preventDefault());
	importLabel.addEventListener('drop', e => {
		e.preventDefault();
		onInput(e?.dataTransfer?.files);
	});
});
