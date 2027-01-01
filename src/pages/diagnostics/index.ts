import { activePageKey } from '../../account_page';
import { api, Browser, DefaultOptions } from '../../constants';
import { ReadQueueControlMeta, readQueueStatus } from '../../background/db';
import { queueState } from '../../models/queue_status';
import { sessionReady } from '../../queue_status';
import {
	hasStartupConsent,
	LocalResetPendingKey,
	StartupConsentDefaults,
} from '../../models/startup_consent';
import { isUnsafePacingAuthorized, UnsafePacingKey } from '../../models/unsafe_pacing';
import { diagnosticReport } from '../../models/diagnostics';
import {
	applyDocumentI18n,
	DefaultLanguage,
	loadLocale,
	resolveActiveLocale,
	t,
	watchLocale,
	type MessageKey,
	type SupportedLocale,
} from '../../i18n/index';
import '../style.css';
import './style.css';

const consent = document.querySelector<HTMLElement>('#consent')!;
const result = document.querySelector<HTMLElement>('#result')!;
const generate = document.querySelector<HTMLButtonElement>('#generate')!;
const copy = document.querySelector<HTMLButtonElement>('#copy')!;
const preview = document.querySelector('textarea')!;
const status = document.querySelector<HTMLElement>('[role=status]')!;
let locale: SupportedLocale = resolveActiveLocale(DefaultLanguage);
let statusKey: MessageKey | null = null;
let revision = 0;

function setStatus(key: MessageKey | null) {
	statusKey = key;
	status.textContent = key ? t(locale, key) : '';
}

function applyDiagnosticsLocale(nextLocale: SupportedLocale) {
	locale = nextLocale;
	applyDocumentI18n(document, locale);
	document.title = 'BB-Plus · ' + t(locale, 'diagnostics.title');
	if (statusKey) status.textContent = t(locale, statusKey);
}

function reset() {
	revision++;
	preview.value = '';
	setStatus(null);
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
		const key = await activePageKey();
		if (!key) return { state: 'account', count: -1, minAuthorizedRevision: 0 };
		const [snapshot, meta] = await Promise.all([readQueueStatus(key), ReadQueueControlMeta(key)]);
		const now = Date.now();
		const ready =
			queueState(snapshot, now, false) === 'session' &&
			(await Promise.race([
				sessionReady(),
				new Promise<boolean>(resolve => window.setTimeout(() => resolve(false), 1500)),
			]));
		return {
			state: queueState(snapshot, now, ready),
			count: snapshot.count,
			minAuthorizedRevision: meta.minAuthorizedRevision,
		};
	} catch {
		return { state: 'unavailable', count: -1, minAuthorizedRevision: 0 };
	}
}

window.addEventListener('pagehide', reset);
api.storage.onChanged.addListener((changes, area) => {
	if (area === 'local' && (LocalResetPendingKey in changes || 'startupConsentVersion' in changes))
		reset();
});

document.querySelector<HTMLButtonElement>('#decline')!.onclick = () => {
	reset();
	setStatus('diagnostics.cancelled');
	window.close();
};
document.querySelector<HTMLButtonElement>('#discard')!.onclick = () => {
	reset();
	generate.focus();
};

generate.onclick = async () => {
	const request = ++revision;
	generate.disabled = true;
	setStatus('common.loading');
	try {
		if (!(await permitted()) || request !== revision) {
			if (request === revision) setStatus('diagnostics.consent');
			return;
		}
		const { mute, actionPacing, suspendedBlockCollection } = DefaultOptions;
		const [settings, local, { state, count, minAuthorizedRevision }] = await Promise.all([
			api.storage.sync.get({ mute, actionPacing, suspendedBlockCollection }),
			api.storage.local.get({
				...StartupConsentDefaults,
				[LocalResetPendingKey]: false,
				activeAccount: null,
				[UnsafePacingKey]: null,
			}),
			processor(),
		]);
		if (!(await permitted()) || request !== revision) return;
		const activeAccount = local.activeAccount as { session?: string } | null;
		const rawGrant = local[UnsafePacingKey];
		const unpaced = isUnsafePacingAuthorized(rawGrant, {
			consentValid: hasStartupConsent(local),
			resetPending: local[LocalResetPendingKey] === true,
			activeSession: typeof activeAccount?.session === 'string' ? activeAccount.session : null,
			minAuthorizedRevision,
		});
		// C5: project strictly bounded enums; never pass session, revision, or raw grant fields.
		const projectedSettings = {
			mute: settings.mute,
			effectiveAction: unpaced ? rawGrant.action : undefined,
			suspendedBlockCollection: settings.suspendedBlockCollection,
			actionPacing: { mode: unpaced ? 'unpaced' : settings.actionPacing?.mode },
		};
		preview.value = diagnosticReport(
			api.runtime.getManifest().version,
			Browser,
			state,
			count,
			projectedSettings,
		);
		consent.hidden = true;
		result.hidden = false;
		setStatus(null);
		preview.focus();
	} catch {
		if (request === revision) setStatus('diagnostics.failed');
	} finally {
		if (request === revision) generate.disabled = false;
	}
};

copy.onclick = async () => {
	if (!preview.value) return;
	const request = revision;
	try {
		await navigator.clipboard.writeText(preview.value);
		if (request === revision) setStatus('diagnostics.copied');
	} catch {
		if (request !== revision) return;
		preview.select();
		setStatus('diagnostics.manual');
	}
};

applyDiagnosticsLocale(locale);
watchLocale(applyDiagnosticsLocale);
void loadLocale()
	.then(data => applyDiagnosticsLocale(data.locale))
	.catch(() => undefined)
	.finally(() => {
		reset();
	});
