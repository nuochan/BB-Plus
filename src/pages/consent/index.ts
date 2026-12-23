import '../style.css';
import './style.css';
import { api, ConsentGranted, ConsentWithdrawn, SuccessStatus } from '../../constants';
import { hasStartupConsent, LocalResetPendingKey, StartupConsentDefaults } from '../../models/startup_consent';
import {
	applyDocumentI18n,
	DefaultLanguage,
	loadLocale,
	resolveActiveLocale,
	t,
	watchLocale,
} from '../../i18n/index';
import type { MessageKey, SupportedLocale } from '../../i18n/index';

const accept = document.querySelector<HTMLButtonElement>('#accept')!;
const refuse = document.querySelector<HTMLButtonElement>('#refuse')!;
const withdraw = document.querySelector<HTMLButtonElement>('#withdraw')!;
const status = document.getElementById('consent-status')!;
const buttons = [accept, refuse, withdraw];
let saving = false;
let currentLocale: SupportedLocale = resolveActiveLocale(DefaultLanguage);
let currentAccepted = false;
let currentResetPending = false;
let currentStatusKey: MessageKey | null = null;

function applyConsentLocale(locale: SupportedLocale) {
	currentLocale = locale;
	applyDocumentI18n(document, locale);
	document.title = t(locale, 'pageTitle.consent');
	withdraw.textContent = t(locale, currentResetPending ? 'consent.retryClear' : 'consent.withdraw');
	if (currentStatusKey) {
		status.textContent = t(locale, currentStatusKey);
	}
}

function setStatusKey(key: MessageKey | null) {
	currentStatusKey = key;
	status.textContent = key ? t(currentLocale, key) : '';
}

function showCurrentChoice(accepted: boolean, resetPending = false) {
	currentAccepted = accepted;
	currentResetPending = resetPending;
	accept.hidden = accepted || resetPending;
	refuse.hidden = accepted;
	withdraw.hidden = !accepted && !resetPending;
	withdraw.textContent = t(currentLocale, resetPending ? 'consent.retryClear' : 'consent.withdraw');
	buttons.forEach(button => { button.disabled = saving; });
}

async function saveChoice(granted: boolean) {
	if (!granted && !confirm(t(currentLocale, 'consent.withdrawConfirm'))) return;
	saving = true;
	setStatusKey(null);
	buttons.forEach(button => { button.disabled = true; });
	try {
		const response = await api.runtime.sendMessage({ action: granted ? ConsentGranted : ConsentWithdrawn });
		if (response?.status !== SuccessStatus) throw new Error('Consent state was not saved');
		if (granted) window.close();
		else setStatusKey('consent.status.withdrawn');
		showCurrentChoice(granted);
	} catch {
		await loadChoice().catch(() => undefined);
		setStatusKey(granted ? 'consent.status.saveFailed' : 'consent.status.clearFailed');
	} finally {
		saving = false;
		buttons.forEach(button => { button.disabled = false; });
	}
}

accept.addEventListener('click', () => { void saveChoice(true); });
withdraw.addEventListener('click', () => { void saveChoice(false); });
refuse.addEventListener('click', async () => {
	saving = true;
	setStatusKey(null);
	buttons.forEach(button => { button.disabled = true; });
	try {
		if (typeof api.management?.uninstallSelf !== 'function') {
			throw new Error('uninstall unavailable');
		}
		await api.management.uninstallSelf({ showConfirmDialog: true });
	} catch {
		setStatusKey('popup.consent.stillInstalled');
	} finally {
		saving = false;
		buttons.forEach(button => { button.disabled = false; });
	}
});

async function loadChoice() {
	const items = await api.storage.local.get({ ...StartupConsentDefaults, [LocalResetPendingKey]: false });
	showCurrentChoice(hasStartupConsent(items), items[LocalResetPendingKey] === true);
	if (items[LocalResetPendingKey]) setStatusKey('consent.status.resetPending');
}

applyConsentLocale(currentLocale);
watchLocale(locale => {
	applyConsentLocale(locale);
	showCurrentChoice(currentAccepted, currentResetPending);
});

void loadLocale()
	.then(({ locale }) => applyConsentLocale(locale))
	.catch(() => undefined)
	.finally(() => {
		void loadChoice().catch(() => {
			setStatusKey('consent.status.readFailed');
		});
	});
