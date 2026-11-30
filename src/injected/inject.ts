// Injected into the page's main world. It observes the API traffic that
// twitter.com/x.com already makes, and forwards matching responses to the
// content script. It must never consume or alter the page's own response.

import { collectHeaders, matchEndpoint } from './match';

(function () {
	function dispatch(
		parsedUrl: RegExpExecArray,
		url: string,
		body: any,
		headers: { [k: string]: string },
		status: number,
	) {
		try {
			const event = new CustomEvent('blue-blocker-event', {
				detail: {
					parsedUrl,
					url,
					body,
					request: { headers },
					status,
				},
			});
			if ((window as any).blueBlockerRequest) {
				(window as any).blueBlockerRequest(event);
			} else {
				document.dispatchEvent(event);
			}
		} catch (e) {
			console.debug('[Blue Blocker] could not dispatch an intercepted response', e);
		}
	}

	const originalFetch = window.fetch;
	if (originalFetch) {
		window.fetch = function (this: Window, input: RequestInfo | URL, init?: RequestInit) {
			const responsePromise = originalFetch.apply(this, arguments as any);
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
						if (!response || !response.ok) {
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

	XHR.open = function (method: string, url: string | URL) {
		(this as any)._method = method;
		(this as any)._url = url.toString();
		(this as any)._requestHeaders = {};
		(this as any)._startTime = new Date().toISOString();
		return open.apply(this, arguments as any);
	};

	XHR.setRequestHeader = function (header: string, value: string) {
		(this as any)._requestHeaders[header.toLowerCase()] = value;
		return setRequestHeader.apply(this, arguments as any);
	};

	XHR.send = function () {
		this.addEventListener('load', () => {
			const url = (this as any)._url as string;
			const parsedUrl = matchEndpoint(url);
			if (!url || !parsedUrl) {
				return;
			}
			dispatch(
				parsedUrl,
				url,
				this.response,
				(this as any)._requestHeaders || {},
				this.status,
			);
		});
		return send.apply(this, arguments as any);
	};
})();
