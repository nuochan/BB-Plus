import { commafy, RefId, UsernameElement } from '../../utilities';
import {
	api,
	logstr,
	HistoryStateBlocked,
	ReasonMap,
	ReasonExternal,
	HistoryStateUnblocked,
	HistoryStateGone,
} from '../../constants';
import { ClearHistory, WholeHistory } from '../../background/db';
import { BlockCounter } from '../../models/block_counter';
import '../style.css';
import './style.css';

const blockCounter = new BlockCounter(api.storage.local);
const refid = RefId();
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

// grab block counter critical point to compare counters safely
blockCounter
	.getCriticalPoint(refid)
	.then(WholeHistory)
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
					state = 'blocked';
					reasons[item.reason]++;
					break;

				case HistoryStateUnblocked:
					state = 'unblocked';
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

		blockCounter
			.getCriticalPoint(refid)
			.then(() => blockCounter.storage.get({ BlockCounter: 0 }))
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
					const matchRefId = RefId();
					matchHistoryCount.disabled = true;
					status.textContent = '';
					try {
						await blockCounter.getCriticalPoint(matchRefId);
						const [currentHistory, counter] = await Promise.all([
							WholeHistory(),
							blockCounter.storage.get({ BlockCounter: 0 }),
						]);
						if (historyCleared) return;
						if (currentHistory.filter(countsAsHandled).length !== blockedCount || counter.BlockCounter !== count) {
							status.textContent = 'The counts changed. Refresh History before matching the toolbar count.';
							return;
						}
						await blockCounter.storage.set({ BlockCounter: blockedCount });
						console.log(logstr, 'reset block counter to', blockedCount);
						resetCounter.style.display = '';
					} catch {
						status.textContent = 'BB-Plus could not match the toolbar count. Please try again.';
					} finally {
						matchHistoryCount.disabled = false;
						void blockCounter.releaseCriticalPoint(matchRefId).catch(error => console.error(logstr, error));
					}
				});

				resetCounter.style.display = 'block';
			})
			.finally(() => blockCounter.releaseCriticalPoint(refid));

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
		void blockCounter.releaseCriticalPoint(refid);
		clearButton.disabled = false;
		queueDiv.textContent = 'BB-Plus could not load History.';
	});
