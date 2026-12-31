// Injected into the page's main world. It observes the API traffic that
// twitter.com/x.com already makes, and forwards matching responses to the
// content script. It must never consume or alter the page's own response.

import { collectHeaders, matchEndpoint } from './match';

(function () {
	// currentScript is null for modules; a shared ID can belong to Blue Blocker
	// or another installed copy. Bind only to our marked, exact module URL.
	const injection = Array.from(document.querySelectorAll<HTMLScriptElement>('script[data-bb-plus-injection]'))
		.find(candidate => candidate.src === import.meta.url);
	if (!injection) return;
	const script = injection;
	const eventName = script.dataset.responseEvent;
	const transport = script.dataset.transport;
	// Never use an arbitrary page-provided property name or implicitly choose a
	// callback just because another extension exposed one.
	if (!/^bbPlusResponse[0-9a-f]{32}$/.test(eventName ?? '') ||
		(transport !== 'dom' && transport !== 'firefox')) return;
	const responseEvent = eventName!;
	const isActive = () => script.dataset.active === 'true';

	function dispatch(
		parsedUrl: RegExpExecArray,
		url: string,
		body: any,
		headers: { [k: string]: string },
		status: number,
	) {
		if (!isActive()) return;
		try {
			const event = new CustomEvent(responseEvent, {
				detail: {
					parsedUrl,
					url,
					body,
					request: { headers },
					status,
				},
			});
			if (transport === 'firefox') {
				const receiver = (window as any)[responseEvent];
				if (typeof receiver !== 'function') return;
				receiver(event);
			} else {
				// Chromium/Safari never consult page callbacks, even if a foreign
				// extension has installed a truthy blueBlockerRequest value.
				document.dispatchEvent(event);
			}
			if (isActive()) script.dataset.forwarded = 'true';
		} catch (e) {
			console.debug('[BB-Plus] could not dispatch an intercepted response', e);
		}
	}

	const originalFetch = window.fetch;
	if (originalFetch) {
		window.fetch = function (this: Window, input: RequestInfo | URL, init?: RequestInit) {
			const responsePromise = originalFetch.apply(this, arguments as any);
			if (!isActive()) return responsePromise;
			const url =
				typeof input === 'string'
					? input
					: input instanceof Request
					? input.url
					: String(input);
			const parsedUrl = matchEndpoint(url);
			// Snapshot the headers at call time; the page may reuse or mutate
			// the init object after fetch has been invoked.
			const requestHeaders = parsedUrl ? collectHeaders(input, init) : null;

			if (parsedUrl && requestHeaders) {
				responsePromise
					.then(response => {
						if (!isActive() || !response) return;
						if (response.status === 401 || response.status === 403) {
							dispatch(parsedUrl, url, null, {}, response.status);
							return;
						}
						if (!response.ok) {
							return;
						}
						try {
							// clone() leaves the page's body untouched.
							response
								.clone()
								.text()
								.then(body => dispatch(parsedUrl, url, body, requestHeaders, response.status))
								.catch(() => {
									// A body that cannot be read is not our failure.
								});
						} catch {
							// A body that cannot be cloned is not our failure either.
						}
					})
					.catch(() => {
						// Never surface our bookkeeping as a page error.
					});
			}

			return responsePromise;
		} as typeof window.fetch;
	}

	// Some surfaces (tweetdeck, OldTwitter, older clients) still use XHR.
	const XHR = XMLHttpRequest.prototype;
	const open = XHR.open;
	const send = XHR.send;
	const setRequestHeader = XHR.setRequestHeader;

	// Keep metadata private. Sites and other XHR wrappers can reuse _url
	// and _requestHeaders on the same request object.
	const requests = new WeakMap<XMLHttpRequest, {
		url: string;
		parsedUrl: RegExpExecArray;
		headers: Record<string, string>;
	}>();

	XHR.open = function (method: string, url: string | URL) {
		requests.delete(this);
		if (isActive()) {
			const raw = url.toString();
			const parsedUrl = matchEndpoint(raw);
			if (parsedUrl) requests.set(this, { url: raw, parsedUrl, headers: {} });
		}
		return open.apply(this, arguments as any);
	};

	XHR.setRequestHeader = function (header: string, value: string) {
		const request = requests.get(this);
		if (request && isActive()) request.headers[header.toLowerCase()] = value;
		return setRequestHeader.apply(this, arguments as any);
	};

	XHR.send = function () {
		const request = requests.get(this);
		if (!request || !isActive()) return send.apply(this, arguments as any);
		this.addEventListener('load', () => {
			if (!isActive() || requests.get(this) !== request) return;
			const { parsedUrl, url, headers } = request;
			if (this.status === 401 || this.status === 403) {
				dispatch(parsedUrl, url, null, {}, this.status);
				return;
			}
			dispatch(parsedUrl, url, this.response, headers, this.status);
		}, { once: true });
		return send.apply(this, arguments as any);
	};

	// Installation is distinct from consent and from seeing a matched response.
	script.dispatchEvent(new Event('bb-plus-hook-installed'));
})();
