import { api, Browser, DefaultOptions } from '../../constants';
import { readQueueStatus } from '../../background/db';
import { queueState } from '../../models/queue_status';
import { sessionReady } from '../../queue_status';
import {
	hasStartupConsent,
	LocalResetPendingKey,
	StartupConsentDefaults,
} from '../../models/startup_consent';
import { diagnosticReport } from '../../models/diagnostics';
import { applyDocumentI18n, loadLocale, t, type SupportedLocale } from '../../i18n/index';
import '../style.css';
import './style.css';

const consent = document.querySelector<HTMLElement>('#consent')!;
const result = document.querySelector<HTMLElement>('#result')!;
const generate = document.querySelector<HTMLButtonElement>('#generate')!;
const copy = document.querySelector<HTMLButtonElement>('#copy')!;
const preview = document.querySelector('textarea')!;
const status = document.querySelector<HTMLElement>('[role=status]')!;
let locale: SupportedLocale = 'en';
let revision = 0;

function reset() {
	revision++;
	preview.value = status.textContent = '';
	result.hidden = true;
	consent.hidden = false;
	generate.disabled = false;
}

async function permitted() {
	const data = await api.storage.local.get({
		...StartupConsentDefaults,
		[LocalResetPendingKey]: false,
	});
	return hasStartupConsent(data) && !data[LocalResetPendingKey];
}

async function processor() {
	try {
		const snapshot = await readQueueStatus();
		const now = Date.now();
		const ready =
			queueState(snapshot, now, false) === 'session' &&
			(await Promise.race([
				sessionReady(),
				new Promise<boolean>(resolve => window.setTimeout(() => resolve(false), 1500)),
			]));
		return { state: queueState(snapshot, now, ready), count: snapshot.count };
	} catch {
		return { state: 'unavailable', count: -1 };
	}
}

window.addEventListener('pagehide', reset);
api.storage.onChanged.addListener((changes, area) => {
	if (area === 'local' && (LocalResetPendingKey in changes || 'startupConsentVersion' in changes))
		reset();
});

document.querySelector<HTMLButtonElement>('#decline')!.onclick = () => {
	reset();
	status.textContent = t(locale, 'diagnostics.cancelled');
	window.close();
};
document.querySelector<HTMLButtonElement>('#discard')!.onclick = () => {
	reset();
	generate.focus();
};

generate.onclick = async () => {
	const request = ++revision;
	generate.disabled = true;
	status.textContent = t(locale, 'common.loading');
	try {
		if (!(await permitted()) || request !== revision) {
			if (request === revision) status.textContent = t(locale, 'diagnostics.consent');
			return;
		}
		const { mute, actionPacing, suspendedBlockCollection } = DefaultOptions;
		const [settings, { state, count }] = await Promise.all([
			api.storage.sync.get({ mute, actionPacing, suspendedBlockCollection }),
			processor(),
		]);
		if (!(await permitted()) || request !== revision) return;
		preview.value = diagnosticReport(
			api.runtime.getManifest().version,
			Browser,
			state,
			count,
			settings,
		);
		consent.hidden = true;
		result.hidden = false;
		status.textContent = '';
		preview.focus();
	} catch {
		if (request === revision) status.textContent = t(locale, 'diagnostics.failed');
	} finally {
		if (request === revision) generate.disabled = false;
	}
};

copy.onclick = async () => {
	if (!preview.value) return;
	const request = revision;
	try {
		await navigator.clipboard.writeText(preview.value);
		if (request === revision) status.textContent = t(locale, 'diagnostics.copied');
	} catch {
		if (request !== revision) return;
		preview.select();
		status.textContent = t(locale, 'diagnostics.manual');
	}
};

void loadLocale()
	.then(data => {
		locale = data.locale;
	})
	.catch(() => undefined)
	.finally(() => {
		applyDocumentI18n(document, locale);
		document.title = 'BB-Plus · ' + t(locale, 'diagnostics.title');
		reset();
	});
