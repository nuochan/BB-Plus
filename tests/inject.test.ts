import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { collectHeaders, matchEndpoint } from '../src/injected/match.ts';

const moduleUrl = 'chrome-extension://fixture/assets/inject.js';
const source = stripTypeScriptTypes(
	readFileSync(new URL('../src/injected/inject.ts', import.meta.url), 'utf8')
		.replace(/^import .*;$/gm, '')
		.replaceAll('import.meta.url', JSON.stringify(moduleUrl)),
);
const timelineUrl = 'https://x.com/i/api/graphql/fixture/HomeTimeline';
const headers = { authorization: 'Bearer fixture', 'x-csrf-token': 'fixture' };

function fixture({ active = true, matched = true, current = false, deferred = false } = {}) {
	class Element extends EventTarget {
		id = '';
		src = '';
		dataset: Record<string, string> = {};
	}
	const owner = Object.assign(new Element(), {
		id: 'bb-plus-injected-fixture', src: moduleUrl,
		dataset: { bbPlusInjection: 'fixture', active: String(active), observing: 'false' },
	});
	// A competing extension has the old shared ID and can appear first in the DOM.
	const competitor = Object.assign(new Element(), {
		id: 'injected-blue-block-xhr', src: 'chrome-extension://other/assets/inject.js',
		dataset: { bbPlusInjection: 'other', active: 'false' },
	});
	const events: any[] = [];
	const debug: unknown[][] = [];
	let acknowledged = 0;
	let clones = 0;
	let resolveResponse: (value: Response) => void;
	const response = Response.json({ data: {} });
	const clone = response.clone.bind(response);
	response.clone = () => { clones++; return clone(); };
	const responsePromise = deferred
		? new Promise<Response>(resolve => { resolveResponse = resolve; })
		: Promise.resolve(response);
	const nativeFetch = () => responsePromise;
	const window = { fetch: nativeFetch };
	const document = Object.assign(new EventTarget(), {
		currentScript: current ? competitor : null,
		getElementById: () => competitor,
		querySelectorAll: () => matched ? [competitor, owner] : [competitor],
	});
	document.addEventListener('blue-blocker-event', (event: any) => events.push(event.detail));
	owner.addEventListener('bb-plus-hook-installed', () => acknowledged++);
	class XHR extends EventTarget {
		status = 200;
		response = JSON.stringify({ data: {} });
		open() {}
		setRequestHeader() {}
		send() { this.dispatchEvent(new Event('load')); }
	}
	const context = createContext({
		document, window, HTMLElement: Element, XMLHttpRequest: XHR,
		CustomEvent, Event, Request, Headers, URL, collectHeaders, matchEndpoint,
		console: { debug: (...args: unknown[]) => debug.push(args) },
	});
	runInContext(source, context);
	return {
		owner, competitor, window, events, response, responsePromise, nativeFetch, XHR, debug,
		get acknowledged() { return acknowledged; },
		get clones() { return clones; },
		resolve: () => resolveResponse(response),
		fetch: (url = timelineUrl, init = { headers }) => (window.fetch as typeof fetch)(url, init),
	};
}

test('module URL selects its own script when currentScript is null and the legacy ID collides', async () => {
	const f = fixture();
	assert.equal(f.acknowledged, 1);
	assert.equal(f.owner.dataset.observing, 'false');
	assert.equal(f.fetch(), f.responsePromise, 'the page must receive its original fetch promise');
	await setImmediate();
	assert.equal(f.events.length, 1);
	assert.equal(f.owner.dataset.observing, 'true');
	assert.equal(f.competitor.dataset.observing, undefined);
	assert.equal(f.clones, 1);
	assert.deepEqual(await f.response.json(), { data: {} }, 'interception must not consume the page response');
});

test('an unrelated currentScript is never used as the activation gate', async () => {
	const f = fixture({ current: true });
	await f.fetch();
	await setImmediate();
	assert.equal(f.events.length, 1);
	assert.equal(f.acknowledged, 1);
	assert.equal(f.competitor.dataset.active, 'false');
});

test('without an exact marked module URL, no hooks or acknowledgments are installed', () => {
	const f = fixture({ matched: false, current: true });
	assert.equal(f.window.fetch, f.nativeFetch);
	assert.equal(f.acknowledged, 0);
});

test('installation does not imply observation and inactive hooks do not clone responses', async () => {
	const f = fixture({ active: false });
	assert.equal(f.acknowledged, 1);
	await f.fetch();
	await setImmediate();
	const xhr = new f.XHR();
	(xhr.open as any)('GET', timelineUrl);
	xhr.send();
	assert.equal(f.events.length, 0);
	assert.equal(f.clones, 0);
	assert.equal(f.owner.dataset.observing, 'false');
	f.owner.dataset.active = 'true';
	await f.fetch();
	await setImmediate();
	assert.equal(f.events.length, 1);
});

test('consent revocation prevents an in-flight response from being forwarded', async () => {
	const f = fixture({ deferred: true });
	const pending = f.fetch();
	f.owner.dataset.active = 'false';
	f.resolve();
	await pending;
	await setImmediate();
	assert.equal(f.events.length, 0);
	assert.equal(f.clones, 0);
	assert.equal(f.owner.dataset.observing, 'false');
});

test('XHR observation uses private metadata even when another wrapper overwrites public fields', () => {
	const f = fixture({ current: true });
	const xhr = new f.XHR();
	(xhr.open as any)('GET', timelineUrl);
	(xhr.setRequestHeader as any)('authorization', 'Bearer fixture');
	Object.assign(xhr, { _url: 'https://other.invalid/', _requestHeaders: {} });
	xhr.send();
	assert.equal(f.events.length, 1);
	assert.equal(f.events[0].parsedUrl[1], 'HomeTimeline');
	assert.equal(f.events[0].request.headers.authorization, 'Bearer fixture');
	assert.equal(f.owner.dataset.observing, 'true');
});

test('unmatched requests remain unobserved without broadening endpoint coverage', async () => {
	const f = fixture();
	for (const url of [
		'https://api.x.com/graphql/fixture/HomeTimeline',
		'https://x.com/i/api/graphql/fixture/Recommendations',
		'https://x.com/i/api/graphql/fixture/DeleteTweet',
	]) {
		assert.equal(matchEndpoint(url), null);
		await f.fetch(url);
	}
	await setImmediate();
	assert.equal(f.clones, 0);
	assert.equal(f.events.length, 0);
	assert.equal(f.owner.dataset.observing, 'false');
});

test('a saved pre-hook fetch reference remains a separately reproducible compatibility limitation', async () => {
	const f = fixture();
	await f.nativeFetch();
	await setImmediate();
	assert.equal(f.events.length, 0);
	assert.equal(f.owner.dataset.observing, 'false');
	await f.fetch();
	await setImmediate();
	assert.equal(f.events.length, 1);
});
