import { commafy, UsernameElement } from '../../utilities';
import {
	api,
	logstr,
	HistoryStateBlocked,
	ReasonMap,
	ReasonExternal,
	HistoryStateUnblocked,
	HistoryStateGone,
	MatchHistoryCountAction,
	SuccessStatus,
} from '../../constants';
import { ClearHistory, WholeHistory } from '../../background/db';
import '../style.css';
import './style.css';

const clearButton = document.querySelector<HTMLButtonElement>('#clear-history')!;
const status = document.getElementById('history-status')!;
const queueDiv = document.getElementById('block-history')!;
const detailedCounts = document.getElementById('detailed-counts')!;
const resetCounter = document.getElementById('reset-counter')!;
let historyCleared = false;

function countsAsHandled(item: BlockedUser): boolean {
	return item.state === HistoryStateBlocked || item.state === HistoryStateUnblocked;
}

clearButton.addEventListener('click', async () => {
	if (!confirm('Clear the records BB-Plus keeps in this browser? Actions already applied on X stay in place.')) return;
	clearButton.disabled = true;
	try {
		await ClearHistory();
		historyCleared = true;
		queueDiv.textContent = 'Your block history is empty.';
		detailedCounts.textContent = '';
		resetCounter.style.display = 'none';
		document.getElementsByName('blocked-users-count').forEach(node => { node.textContent = '0'; });
		status.textContent = 'History cleared.';
	} catch {
		status.textContent = 'BB-Plus could not clear History. Please try again.';
	} finally {
		clearButton.disabled = false;
	}
});

WholeHistory()
	.then(users => {
		clearButton.disabled = false;

		queueDiv.innerText = '';
		const blockedCount = users.filter(countsAsHandled).length;

		const reasons: { [r: number]: number } = {};
		users.sort((left, right) => new Date(right.time).getTime() - new Date(left.time).getTime()).forEach(item => {
			if (!reasons.hasOwnProperty(item.reason)) {
				reasons[item.reason] = 0;
			}

			const div = document.createElement('div');
			const p = UsernameElement(item.user.name, item.user.screen_name);
			div.appendChild(p);

			const p2 = document.createElement('p');
			const reason = item?.external_reason ?? ReasonMap[item.reason];
			p2.innerText = 'reason: ' + reason;
			div.appendChild(p2);

			const p3 = document.createElement('p');
			let state: string;
			switch (item.state) {
				case HistoryStateBlocked:
					state = item.action === 'mute' ? 'muted' : item.action === 'block' ? 'blocked' : 'handled';
					reasons[item.reason]++;
					break;

				case HistoryStateUnblocked:
					state = item.action === 'mute' ? 'unmuted' : item.action === 'block' ? 'unblocked' : 'action reversed';
					reasons[item.reason]++;
					break;

				case HistoryStateGone:
					state = 'user no longer exists';
					break;

				default:
					state = 'unreadable state';
			}
			p3.innerText = 'current state: ' + state;
			div.appendChild(p3);

			const p4 = document.createElement('p');
			const time = new Date(item.time);
			const datetime =
				time
					.toLocaleDateString('en', {
						year: 'numeric',
						month: 'short',
						day: 'numeric',
					})
					.replace(`, ${new Date().getFullYear()}`, '') +
				', ' +
				time.toLocaleTimeString().toLowerCase();
			p4.innerText = state + ' on ' + datetime;
			div.appendChild(p4);

			queueDiv.appendChild(div);
		});

		document
			.getElementsByName('blocked-users-count')
			.forEach(e => (e.innerText = commafy(blockedCount)));

		void api.storage.local.get({ BlockCounter: 0 })
			.then(items => items.BlockCounter as number)
			.then(count => {
				if (historyCleared || blockedCount === count) {
					return;
				}

				const blockCounterCurrentValue = document.getElementById(
					'block-counter-current-value',
				) as HTMLElement;
				blockCounterCurrentValue.innerText = commafy(count);

				const matchHistoryCount = document.querySelector<HTMLButtonElement>('#match-history-count')!;
				matchHistoryCount.addEventListener('click', async () => {
					matchHistoryCount.disabled = true;
					status.textContent = '';
					try {
						if (historyCleared) return;
						const response = await api.runtime.sendMessage<RuntimeMessage, MessageResponse>({
							action: MatchHistoryCountAction,
							data: { history: blockedCount, toolbar: count },
						});
						if (response?.status !== SuccessStatus) throw new Error('Could not match the toolbar count');
						if (!response.result) {
							status.textContent = 'The counts changed. Refresh History before matching the toolbar count.';
							return;
						}
						console.log(logstr, 'reset block counter to', blockedCount);
						resetCounter.style.display = '';
					} catch {
						status.textContent = 'BB-Plus could not match the toolbar count. Please try again.';
					} finally {
						matchHistoryCount.disabled = false;
					}
				});

				resetCounter.style.display = 'block';
			})
			.catch(error => console.error(logstr, 'could not read the toolbar count', error));

		if (users.length === 0) {
			queueDiv.textContent = 'your block history is empty';
			return;
		}

		const reasonMap = {
			[ReasonExternal]: 'external extension',
			...ReasonMap,
		};
		detailedCounts.innerText =
			'(' +
			Object.entries(reasons)
				.map(item => reasonMap[parseInt(item[0])] + ': ' + commafy(item[1]))
				.join(', ') +
			')';
	}).catch(() => {
		clearButton.disabled = false;
		queueDiv.textContent = 'BB-Plus could not load History.';
	});
