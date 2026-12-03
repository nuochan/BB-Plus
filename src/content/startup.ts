import { api, DefaultOptions } from '../constants';
import { hasStartupConsent, StartupConsentDefaults } from '../models/startup_consent';

// https://github.com/crxjs/vite-plugin/issues/576
// @ts-ignore
import inject from '/src/injected/inject?script&module';

// Do not install page-world interception or process X data until the user has
// accepted BB-Plus's startup consent. This also gates the statically registered
// content script in Chromium, where Firefox's dynamic registration API is absent.
let interception: HTMLScriptElement | undefined;
function applyStartupConsent(allowed: boolean) {
	if (interception) {
		interception.dataset.active = String(allowed);
		return;
	}
	if (!allowed) return;

	// The content script now runs at document_start, so <head> and <body> may not
	// exist yet. Use the document element as the injection host, then wait for the
	// body before creating the toast container.
	const documentRoot = document.head || document.documentElement;
	const script = document.createElement('script');
	script.src = api.runtime.getURL(inject);
	script.id = 'injected-blue-block-xhr';
	script.type = 'module';
	script.dataset.active = 'true';
	interception = script;
	documentRoot.prepend(script);

	const link = document.createElement('link');
	link.href = api.runtime.getURL('src/injected/style.css');
	link.rel = 'stylesheet';
	documentRoot.appendChild(link);

	let toasts: HTMLDivElement | null = null;

	function applyToastsLocation(location: string) {
		if (!toasts) {
			return;
		}
		toasts.classList.value = '';
		toasts.classList.add(location);
	}

	function ensureToasts() {
		if (toasts && document.body?.contains(toasts)) {
			return;
		}
		if (!document.body) {
			return;
		}

		toasts = document.createElement('div');
		toasts.id = 'injected-blue-block-toasts';
		document.body.appendChild(toasts);

		api.storage.sync.get(DefaultOptions).then(_config => {
			const config = _config as Config;
			applyToastsLocation(config.toastsLocation);
		});
	}

	if (document.body) {
		ensureToasts();
	} else {
		document.addEventListener('DOMContentLoaded', ensureToasts, { once: true });
	}

	api.storage.sync.onChanged.addListener(items => {
		if (items.hasOwnProperty('toastsLocation')) {
			applyToastsLocation(items.toastsLocation.newValue as string);
		}
	});
}

api.storage.local.onChanged.addListener(items => {
	if (items.startupConsentVersion) {
		applyStartupConsent(hasStartupConsent({ startupConsentVersion: items.startupConsentVersion.newValue }));
	}
});

api.storage.local.get(StartupConsentDefaults).then(items => {
	applyStartupConsent(hasStartupConsent(items));
}).catch(error => {
	console.error('[BB-Plus] failed to initialize after consent check', error);
});
