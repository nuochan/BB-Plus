import '../style.css';
import './style.css';
import { api, ConsentGranted, ConsentWithdrawn, SuccessStatus } from '../../constants';
import { hasStartupConsent, StartupConsentDefaults } from '../../models/startup_consent';

const accept = document.querySelector<HTMLButtonElement>('#accept')!;
const refuse = document.querySelector<HTMLButtonElement>('#refuse')!;
const withdraw = document.querySelector<HTMLButtonElement>('#withdraw')!;
const status = document.getElementById('consent-status')!;
const buttons = [accept, refuse, withdraw];
let saving = false;

function showCurrentChoice(accepted: boolean) {
	accept.hidden = refuse.hidden = accepted;
	withdraw.hidden = !accepted;
	buttons.forEach(button => { button.disabled = saving; });
}

async function saveChoice(granted: boolean) {
	saving = true;
	status.textContent = '';
	buttons.forEach(button => { button.disabled = true; });
	try {
		const response = await api.runtime.sendMessage({ action: granted ? ConsentGranted : ConsentWithdrawn });
		if (response?.status !== SuccessStatus) throw new Error('Consent state was not saved');
		if (granted) window.close();
		else status.textContent = 'Consent withdrawn. X processing is paused.';
		showCurrentChoice(granted);
	} catch {
		status.textContent = 'BB-Plus could not save your choice. Please try again.';
	} finally {
		saving = false;
		buttons.forEach(button => { button.disabled = false; });
	}
}

accept.addEventListener('click', () => { void saveChoice(true); });
withdraw.addEventListener('click', () => { void saveChoice(false); });
refuse.addEventListener('click', () => { void api.management.uninstallSelf(); });

api.storage.local.get(StartupConsentDefaults).then(items => {
	showCurrentChoice(hasStartupConsent(items));
}).catch(() => {
	status.textContent = 'BB-Plus could not read your consent setting. Reload this page to try again.';
});
