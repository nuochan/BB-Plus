import { api, DefaultOptions } from '../constants';

// https://github.com/crxjs/chrome-extension-tools/issues/576#issuecomment-1312838225
// @ts-ignore
import inject from '/src/injected/inject?script&module';

// The content script now runs at document_start, so <head> and <body> may not
// exist yet. Use the document element as the injection host, then wait for the
// body before creating the toast container.
const documentRoot = document.head || document.documentElement;
const script = document.createElement('script');
script.src = api.runtime.getURL(inject);
script.id = 'injected-blue-block-xhr';
script.type = 'text/javascript';
documentRoot.prepend(script);

let l = document.createElement('link');
l.href = api.runtime.getURL('src/injected/style.css'); // MUST BE ABSOLUTE PATH
l.rel = 'stylesheet';
documentRoot.appendChild(l);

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
