import '../style.css';
import './style.css';
import { api, ConsentGranted, ConsentWithdrawn, SuccessStatus } from '../../constants';
import { hasStartupConsent, LocalResetPendingKey, StartupConsentDefaults } from '../../models/startup_consent';

const accept = document.querySelector<HTMLButtonElement>('#accept')!;
const refuse = document.querySelector<HTMLButtonElement>('#refuse')!;
const withdraw = document.querySelector<HTMLButtonElement>('#withdraw')!;
const status = document.getElementById('consent-status')!;
const buttons = [accept, refuse, withdraw];
let saving = false;

function showCurrentChoice(accepted: boolean, resetPending = false) {
	accept.hidden = accepted || resetPending;
	refuse.hidden = accepted;
	withdraw.hidden = !accepted && !resetPending;
	withdraw.textContent = resetPending ? 'Retry clearing local data' : 'Withdraw consent';
	buttons.forEach(button => { button.disabled = saving; });
}

async function saveChoice(granted: boolean) {
	if (!granted && !confirm('Withdraw consent and permanently clear BB-Plus data stored in this browser? This removes the queue, Block History and imported MXGA list. Browser-synced settings and the manual safelist are kept.')) return;
	saving = true;
	status.textContent = '';
	buttons.forEach(button => { button.disabled = true; });
	try {
		const response = await api.runtime.sendMessage({ action: granted ? ConsentGranted : ConsentWithdrawn });
		if (response?.status !== SuccessStatus) throw new Error('Consent state was not saved');
		if (granted) window.close();
		else status.textContent = 'Consent withdrawn. Local BB-Plus data cleared.';
		showCurrentChoice(granted);
	} catch {
		await loadChoice().catch(() => undefined);
		status.textContent = granted ? 'BB-Plus could not save your choice. Please try again.'
			: 'BB-Plus could not finish clearing local data. Please try again.';
	} finally {
		saving = false;
		buttons.forEach(button => { button.disabled = false; });
	}
}

accept.addEventListener('click', () => { void saveChoice(true); });
withdraw.addEventListener('click', () => { void saveChoice(false); });
refuse.addEventListener('click', () => { void api.management.uninstallSelf(); });

async function loadChoice() {
	const items = await api.storage.local.get({ ...StartupConsentDefaults, [LocalResetPendingKey]: false });
	showCurrentChoice(hasStartupConsent(items), items[LocalResetPendingKey] === true);
	if (items[LocalResetPendingKey]) status.textContent = 'X processing is paused. Retry clearing local data before accepting again.';
}

void loadChoice().catch(() => {
	status.textContent = 'BB-Plus could not read your consent setting. Reload this page to try again.';
});
