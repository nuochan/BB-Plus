// Resolve the browser's WebExtension namespace.
//
// Chromium 146+ exposes a PARTIAL `browser` global that has `runtime` but not
// `browserAction`. The previous try/catch detection (`try { browser... } catch
// { chrome }`) therefore selected that partial namespace in Chromium and left
// `api.action` undefined, which crashed the service worker on
// setIcon/setBadgeBackgroundColor (issue #427).
//
// Exported separately from constants so the resolution can be unit-tested.

export interface ExtensionApi {
	action: typeof chrome.action | typeof browser.browserAction;
	runtime: typeof chrome.runtime;
	storage: typeof chrome.storage | typeof browser.storage;
	tabs: typeof chrome.tabs | typeof browser.tabs;
	management: typeof chrome.management | typeof browser.management;
	alarms?: typeof chrome.alarms;
	i18n?: typeof chrome.i18n | typeof browser.i18n;
	contentScripts?: typeof browser.contentScripts;
}

export function resolveExtensionApi(scope: any = globalThis): ExtensionApi {
	const browserNs = scope?.browser;
	const chromeNs = scope?.chrome;

	// `browser.runtime.getBrowserInfo` is Firefox-only and distinguishes a real
	// WebExtension namespace from the partial `browser` alias in Chromium.
	// Safari also exposes `browser`, but not getBrowserInfo; its `chrome` alias
	// is callback-based, so the promise namespace must win there too.
	const isSafari = /Apple/i.test(scope?.navigator?.vendor ?? '');
	const prefersBrowserNamespace =
		typeof browserNs?.runtime?.getBrowserInfo === 'function' ||
		(isSafari && typeof browserNs?.runtime !== 'undefined');
	const base = prefersBrowserNamespace ? browserNs : chromeNs?.runtime ? chromeNs : browserNs;

	if (!base?.runtime) {
		throw new Error('could not find a WebExtension API namespace');
	}

	return {
		// Firefox MV2 names the toolbar API `browserAction`; MV3 and Chromium
		// name it `action`. Fall back across both namespaces.
		action:
			base.action ??
			base.browserAction ??
			browserNs?.browserAction ??
			chromeNs?.action ??
			browserNs?.action,
		runtime: base.runtime,
		storage: base.storage ?? chromeNs?.storage ?? browserNs?.storage,
		tabs: base.tabs ?? browserNs?.tabs ?? chromeNs?.tabs,
		management: base.management ?? browserNs?.management ?? chromeNs?.management,
		alarms: base.alarms ?? browserNs?.alarms ?? chromeNs?.alarms,
		i18n: base.i18n ?? browserNs?.i18n ?? chromeNs?.i18n,
		contentScripts:
			base.contentScripts ?? browserNs?.contentScripts ?? chromeNs?.contentScripts,
	};
}
