import { RefId } from '../../utilities';
import {
	api,
	logstr,
	IntegrationStateDisabled,
	IntegrationStateReceiveOnly,
	IntegrationStateSendAndReceive,
	IntegrationStateSendOnly,
} from '../../constants';
import {
	isCurrentIntegrationConsent,
	makeIntegrationConsent,
} from '../../models/integration_consent';
import {
	applyDocumentI18n,
	DefaultLanguage,
	loadLocale,
	resolveActiveLocale,
	t,
	watchLocale,
} from '../../i18n/index';
import type { SupportedLocale } from '../../i18n/index';
import '../style.css';
import './style.css';

interface Integration {
	id: string;
	name: string;
	state: number;
}

const ConsentKey = 'integrationConsent';

document.addEventListener('DOMContentLoaded', async () => {
	let currentLocale: SupportedLocale = resolveActiveLocale(DefaultLanguage);

	function applyIntegrationsLocale(locale: SupportedLocale) {
		currentLocale = locale;
		applyDocumentI18n(document, locale);
		document.title = t(locale, 'pageTitle.integrations');
	}

	applyIntegrationsLocale(currentLocale);
	watchLocale(applyIntegrationsLocale);
	await loadLocale().then(({ locale }) => applyIntegrationsLocale(locale)).catch(() => undefined);

	const warning = document.getElementById('integrations-warning') as HTMLElement;
	const ui = document.getElementById('integrations-ui') as HTMLElement;
	const consentCheck = document.getElementById('consent-check') as HTMLInputElement;
	const consentAccept = document.getElementById('consent-accept') as HTMLButtonElement;
	const consentCancel = document.getElementById('consent-cancel') as HTMLButtonElement;
	const revokeButton = document.getElementById('revoke-button') as HTMLButtonElement;
	const integrationsDiv = document.getElementById('integrations') as HTMLElement;
	const i: { [n: string]: Integration } = {};
	let initialized = false;

	function add(integration: Integration): void {
		const refid = RefId().toString();

		i[refid] = {
			id: integration.id,
			name: integration.name,
			state: integration.state,
		};

		const div = document.createElement('div');
		div.id = `integration-${refid}`;

		const logupdate = () => console.debug(logstr, 'updated integration', refid, i[refid]);

		const select = document.createElement('select');
		select.addEventListener('change', e => {
			const input = e.target as HTMLSelectElement;
			i[refid].state = parseInt(input.value);
			logupdate();
		});

		const optionDisabled = document.createElement('option');
		optionDisabled.value = IntegrationStateDisabled.toString();
		optionDisabled.dataset.i18n = 'integrations.state.disabled';
		optionDisabled.textContent = t(currentLocale, 'integrations.state.disabled');
		select.appendChild(optionDisabled);

		const optionRecvOnly = document.createElement('option');
		optionRecvOnly.value = IntegrationStateReceiveOnly.toString();
		optionRecvOnly.dataset.i18n = 'integrations.state.receiveOnly';
		optionRecvOnly.textContent = t(currentLocale, 'integrations.state.receiveOnly');
		select.appendChild(optionRecvOnly);

		const optionSendOnly = document.createElement('option');
		optionSendOnly.value = IntegrationStateSendOnly.toString();
		optionSendOnly.dataset.i18n = 'integrations.state.sendOnly';
		optionSendOnly.textContent = t(currentLocale, 'integrations.state.sendOnly');
		select.appendChild(optionSendOnly);

		const optionSendRecv = document.createElement('option');
		optionSendRecv.value = IntegrationStateSendAndReceive.toString();
		optionSendRecv.dataset.i18n = 'integrations.state.sendAndReceive';
		optionSendRecv.textContent = t(currentLocale, 'integrations.state.sendAndReceive');
		select.appendChild(optionSendRecv);

		select.value = integration.state.toString();
		div.appendChild(select);

		const extId = document.createElement('input');
		extId.value = integration.id;
		extId.dataset.i18nPlaceholder = 'integrations.placeholder.id';
		extId.placeholder = t(currentLocale, 'integrations.placeholder.id');
		extId.autocomplete = 'off';
		extId.addEventListener('input', e => {
			const input = e.target as HTMLInputElement;
			i[refid].id = input.value;
			logupdate();
		});
		div.appendChild(extId);

		const extName = document.createElement('input');
		extName.value = integration.name;
		extName.dataset.i18nPlaceholder = 'integrations.placeholder.name';
		extName.placeholder = t(currentLocale, 'integrations.placeholder.name');
		extName.autocomplete = 'off';
		extName.addEventListener('input', e => {
			const input = e.target as HTMLInputElement;
			i[refid].name = input.value;
			logupdate();
		});
		div.appendChild(extName);

		const remove = document.createElement('button');
		remove.dataset.i18n = 'integrations.remove';
		remove.textContent = t(currentLocale, 'integrations.remove');
		remove.addEventListener('click', () => {
			const deleted = i[refid];
			delete i[refid];
			integrationsDiv.removeChild(div);
			console.debug(logstr, 'deleted integration', refid, deleted, i);
		});
		div.appendChild(remove);

		integrationsDiv.appendChild(div);
	}

	function showWarning(): void {
		warning.hidden = false;
		ui.hidden = true;
	}

	function showUi(): void {
		warning.hidden = true;
		ui.hidden = false;
	}

	function initIntegrations(): void {
		if (initialized) {
			return;
		}
		initialized = true;

		integrationsDiv.textContent = '';

		api.storage.local
			.get({ integrations: {} })
			.then(items => items.integrations as { [id: string]: { name: string; state: number } })
			.then(integrations => {
				console.debug(logstr, 'loaded integrations:', integrations);
				const addButton = document.getElementById('add-button') as HTMLButtonElement;
				const saveButton = document.getElementById('save-button') as HTMLButtonElement;
				const saveStatus = document.getElementById('save-status') as HTMLButtonElement;

				addButton.addEventListener('click', () =>
					add({ id: '', name: '', state: IntegrationStateDisabled }),
				);
				let saveTimeout: number | null = null;
				saveButton.addEventListener('click', () => {
					console.debug(logstr, 'saving integrations:', i);
					if (saveTimeout !== null) {
						clearTimeout(saveTimeout);
					}

					const integrations: { [id: string]: { name: string; state: number } } = {};
					for (const integration of Object.values(i)) {
						const id = integration.id.trim();
						if (!id) continue;
						integrations[id] = {
							name: integration.name.trim(),
							state: integration.state,
						};
					}
					api.storage.local.set({ integrations }).then(() => {
						console.debug(logstr, 'saved integrations:', integrations);
						saveStatus.textContent = t(currentLocale, 'common.savedExclaim');
						saveTimeout = setTimeout(() => (saveStatus.textContent = ''), 1000);
					});
				});

				for (const [extensionId, integration] of Object.entries(integrations)) {
					add({
						id: extensionId,
						name: integration.name,
						state: integration.state,
					});
				}

				if (Object.entries(i).length === 0) {
					add({ id: '', name: '', state: IntegrationStateDisabled });
				}
			});
	}

	consentCheck.addEventListener('change', () => {
		consentAccept.disabled = !consentCheck.checked;
	});

	consentAccept.addEventListener('click', async () => {
		if (!consentCheck.checked) {
			return;
		}
		await api.storage.local.set({ [ConsentKey]: makeIntegrationConsent() });
		showUi();
		initIntegrations();
	});

	consentCancel.addEventListener('click', () => {
		window.close();
		setTimeout(() => {
			if (!window.closed) {
				history.back();
			}
		}, 150);
	});

	revokeButton.addEventListener('click', async () => {
		const stored = (await api.storage.local.get({ integrations: {} })).integrations as {
			[id: string]: { name: string; state: number };
		};
		const disabled: { [id: string]: { name: string; state: number } } = {};
		for (const [id, integration] of Object.entries(stored)) {
			disabled[id] = { name: integration.name, state: IntegrationStateDisabled };
		}
		await api.storage.local.set({
			integrations: disabled,
			[ConsentKey]: null,
		});
		window.location.reload();
	});

	const consent = (await api.storage.local.get({ [ConsentKey]: null }))[ConsentKey];
	if (isCurrentIntegrationConsent(consent)) {
		showUi();
		initIntegrations();
	} else {
		showWarning();
	}
});
