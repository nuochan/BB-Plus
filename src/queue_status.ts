import { activePageKey } from './account_page';
import { api } from './constants';
import { readQueueStatus } from './background/db';
import { countdown, queueState } from './models/queue_status';
import { hasStartupConsent, StartupConsentDefaults } from './models/startup_consent';
import { t, type SupportedLocale } from './i18n/index';
import './queue_status.css';

// Tab URLs and titles are unnecessary. Only our X content scripts can reply.
export async function sessionReady() {
	const tabs = await api.tabs.query({});
	const replies = await Promise.all(tabs.map(async tab => {
		if (tab.id === undefined || tab.discarded) return false;
		try {
			return await api.tabs.sendMessage(tab.id, { action: 'bb-plus-session-ready' }, { frameId: 0 }) === true;
		} catch {
			return false;
		}
	}));
	return replies.some(Boolean);
}

export function showQueueStatus(locale: () => SupportedLocale, onCount?: (count: number) => void) {
	const element = document.getElementById('queue-status')!;
	let busy = false;
	let ready = false;
	let checkSessionAt = 0;

	async function refresh() {
		if (busy || document.hidden) return;
		busy = true;
		try {
			if (!hasStartupConsent(await api.storage.local.get(StartupConsentDefaults))) {
				element.hidden = true;
				return;
			}
			const key = await activePageKey();
			if (!key) {
				onCount?.(0);
				element.hidden = false;
				element.dataset.state = 'account';
				const text = t(locale(), 'processor.account');
				if (element.textContent !== text) element.textContent = text;
				return;
			}
			const snapshot = await readQueueStatus(key);
			onCount?.(snapshot.count);
			const now = Date.now();
			if (queueState(snapshot, now, false) === 'session' && now >= checkSessionAt) {
				ready = await Promise.race([
					sessionReady(),
					new Promise<boolean>(resolve => window.setTimeout(() => resolve(false), 1500)),
				]);
				checkSessionAt = now + 5000;
			}
			const state = queueState(snapshot, now, ready);
			const text = t(locale(), `processor.${state}`, { time: countdown(snapshot.deadline - now) });
			element.hidden = false;
			element.dataset.state = state;
			if (element.textContent !== text) element.textContent = text;
		} catch {
			element.hidden = false;
			element.dataset.state = 'unavailable';
			element.textContent = t(locale(), 'processor.unavailable');
		} finally {
			busy = false;
		}
	}

	document.addEventListener('visibilitychange', () => {
		checkSessionAt = 0;
		void refresh();
	});
	window.setInterval(refresh, 1000);
	void refresh();
}
