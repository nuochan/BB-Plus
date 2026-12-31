import { api, DefaultOptions } from '../constants';
import { hasStartupConsent, StartupConsentDefaults } from '../models/startup_consent';

// https://github.com/crxjs/vite-plugin/issues/576
// @ts-ignore
import inject from '/src/injected/inject?script&module';

// Do not install page-world interception or process X data until the user has
// accepted BB-Plus's startup consent. This also gates the statically registered
// content script in Chromium, where Firefox's dynamic registration API is absent.
let interception: HTMLScriptElement | undefined;
let startupAllowed = false;
let waitingForRoot = false;
let consentRevision = 0;

// A per-document namespace avoids collisions between installed extensions. This
// is an accidental-collision guard, not a security boundary against page code.
// Only content/index.ts selects the Firefox callback after exporting it.
const nonce = crypto.getRandomValues(new Uint8Array(16));
export const responseBridge = {
	event: 'bbPlusResponse' + Array.from(nonce, byte => byte.toString(16).padStart(2, '0')).join(''),
	transport: 'dom' as 'dom' | 'firefox',
	script: undefined as HTMLScriptElement | undefined,
};

function applyStartupConsent(allowed: boolean) {
	startupAllowed = allowed;
	if (interception) {
		interception.dataset.allowed = String(allowed);
		interception.dataset.active = String(allowed && interception.dataset.hooks !== 'failed');
		if (!allowed) {
			interception.dataset.forwarded = 'false';
			interception.dataset.received = 'false';
		}
		return;
	}
	if (!allowed) return;

	// One DOM-ready attempt is enough; do not poll or repeatedly inject scripts.
	const documentRoot = document.head || document.documentElement;
	if (!documentRoot) {
		if (!waitingForRoot && document.readyState === 'loading') {
			waitingForRoot = true;
			document.addEventListener('DOMContentLoaded', () => {
				waitingForRoot = false;
				applyStartupConsent(startupAllowed);
			}, { once: true });
		} else if (!waitingForRoot) {
			console.error('[BB-Plus] no document root for page hooks; reload X to retry');
		}
		return;
	}

	const script = document.createElement('script');
	script.src = api.runtime.getURL(inject);
	script.id = `bb-plus-injected-${api.runtime.id}`;
	script.type = 'module';
	script.dataset.bbPlusInjection = api.runtime.id;
	script.dataset.responseEvent = responseBridge.event;
	script.dataset.transport = responseBridge.transport;
	script.dataset.allowed = 'true';
	script.dataset.active = 'true';
	script.dataset.load = 'pending';
	script.dataset.hooks = 'pending';
	script.dataset.forwarded = 'false';
	script.dataset.received = 'false';
	const fail = (message: string) => {
		script.dataset.active = 'false';
		script.dataset.hooks = 'failed';
		script.dataset.forwarded = 'false';
		script.dataset.received = 'false';
		console.error('[BB-Plus]', message);
	};
	// Plain DOM events also cross Firefox's page/content boundary without payloads.
	script.addEventListener('bb-plus-hook-installed', () => {
		if (script.dataset.hooks !== 'failed') script.dataset.hooks = 'installed';
	}, { once: true });
	script.addEventListener('load', () => {
		script.dataset.load = 'loaded';
		if (script.dataset.hooks !== 'installed') {
			fail('page hook loaded without installation acknowledgment; reload X to retry');
		}
	}, { once: true });
	script.addEventListener('error', () => {
		script.dataset.load = 'failed';
		fail('page hook failed to load; reload X to retry');
	}, { once: true });
	documentRoot.prepend(script);
	// An insertion exception must not leave a reference to an unattached script.
	interception = script;
	responseBridge.script = script;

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
		consentRevision++;
		applyStartupConsent(hasStartupConsent({ startupConsentVersion: items.startupConsentVersion.newValue }));
	}
});

const initialConsentRevision = consentRevision;
api.storage.local.get(StartupConsentDefaults).then(items => {
	if (consentRevision === initialConsentRevision) applyStartupConsent(hasStartupConsent(items));
}).catch(error => {
	console.error('[BB-Plus] failed to initialize after consent check', error);
});
