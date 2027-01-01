import { api } from './constants';
import { accountState, authorized, documentBinding, pin } from './models/account';
import { t, loadLocale, watchLocale, type SupportedLocale } from './i18n/index';
import { WholeHistory, WholeQueue } from './background/db';
import { hasStartupConsent } from './models/startup_consent';

const initial = accountState();
api.storage.local.onChanged.addListener(changes => {
	if (changes.activeAccount?.oldValue?.session !== changes.activeAccount?.newValue?.session) {
		document.body?.replaceChildren();
		location.reload();
	}
});

export async function activePageKey(): Promise<string | null> {
	const first = await initial;
	const state = await accountState();
	if (!authorized(first.activeAccount, state) || !pin(first.activeAccount)) {
		return null;
	}
	return first.activeAccount.key;
}

export async function pageKey() {
	const key = await activePageKey();
	if (!key) {
		throw new Error('Open BB-Plus on X to approve the current account');
	}
	return key;
}

export async function accountPrompt(locale: SupportedLocale) {
	const state = await initial;
	const [tab] = await api.tabs.query({ active: true, currentWindow: true });
	let actor: string | null = null;
	if (tab?.id !== undefined) {
		try {
			actor = await api.tabs.sendMessage(tab.id, { action: 'bb-plus-actor' }, { frameId: 0 });
		} catch { /* No content script on this tab. */ }
	}
	const anchor = document.querySelector('.blocked-users-count');
	if (!anchor) return;
	const panel = document.createElement('section');
	panel.className = 'account-panel';
	anchor.before(panel);
	let currentLocale = locale;
	let mode: 'active' | 'wait' | 'approve' = 'wait';
	let activeActor: string | null = null;
	if (authorized(state.activeAccount, state)) {
		activeActor = state.activeAccount.actor;
		if (!actor || actor === activeActor) mode = 'active';
		else mode = 'approve';
	} else if (actor) {
		mode = 'approve';
	}
	const button = document.createElement('button');
	button.className = 'button';
	button.onclick = async () => {
		if (!actor || tab?.id === undefined) return;
		button.disabled = true;
		try {
			const reply = await api.runtime.sendMessage({ action: 'approve-account', data: { actor, tab: tab.id } });
			if (reply?.result) return;
		} catch { /* Require a fresh observation before another attempt. */ }
		mode = 'wait';
		render(currentLocale);
	};
	const render = (nextLocale: SupportedLocale) => {
		currentLocale = nextLocale;
		panel.replaceChildren();
		if (mode === 'active' && activeActor) {
			panel.textContent = t(nextLocale, 'account.active', { actor: activeActor });
			return;
		}
		if (mode === 'approve' && actor) {
			button.textContent = t(nextLocale, 'account.enable');
			panel.append(t(nextLocale, 'account.approve', { actor }), ' ', button);
			return;
		}
		panel.textContent = t(nextLocale, 'account.wait');
	};
	render(currentLocale);
	watchLocale(render);
}

export async function showAccount(kind: 'history' | 'queue' | 'import', label?: (row: BlockedUser, locale: SupportedLocale) => string) {
	const { locale } = await loadLocale();
	const state = await initial;
	if (!hasStartupConsent(state)) {
		// Complete the existing local migration without exposing the records.
		if (kind === 'queue') await WholeQueue();
		return;
	}
	if (!document.body) return;
	const panel = document.createElement('section');
	document.body.prepend(panel);
	const ready = authorized(state.activeAccount, state) && pin(state.activeAccount);
	const activeActor = ready ? documentBinding()!.actor : null;
	// Only these explicit legacy reads use the old store. No retry/Undo or
	// automatic reassignment, including for interrupted sends.
	const rows = kind === 'import' ? [] : kind === 'queue' ? await WholeQueue() : await WholeHistory();
	const render = (nextLocale: SupportedLocale) => {
		const wasOpen = panel.querySelector('details')?.open ?? false;
		panel.replaceChildren();
		panel.append(
			activeActor
				? t(nextLocale, 'account.active', { actor: activeActor })
				: t(nextLocale, 'account.wait'),
		);
		if (!rows.length) return;
		const review = document.createElement('details');
		review.open = wasOpen;
		const title = document.createElement('summary');
		title.textContent = t(nextLocale, kind === 'queue' ? 'account.held' : 'account.history', { count: rows.length });
		review.append(title);
		for (const row of rows) {
			const line = document.createElement('p');
			line.textContent = '@' + row.user.screen_name + ' · ' + row.user_id +
				('time' in row ? ' · ' + new Date(row.time).toLocaleString() + ' · ' + label?.(row, nextLocale) : '');
			review.append(line);
		}
		panel.append(review);
	};
	render(locale);
	watchLocale(render);
}
