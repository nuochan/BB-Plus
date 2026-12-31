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
const bridgeEvent = 'bbPlusResponse00112233445566778899aabbccddeeff';
const timelineUrl = 'https://x.com/i/api/graphql/fixture/HomeTimeline';
const headers = { authorization: 'Bearer fixture', 'x-csrf-token': 'fixture' };

function fixture({ active = true, matched = true, current = false, deferred = false,
	unmarked = false, transport = 'dom', eventName = bridgeEvent, callback = undefined as any } = {}) {
	class Element extends EventTarget {
		id = '';
		src = '';
		dataset: Record<string, string> = {};
	}
	const owner = Object.assign(new Element(), {
		id: 'bb-plus-injected-fixture', src: moduleUrl,
		dataset: { bbPlusInjection: 'fixture', active: String(active), transport,
			responseEvent: eventName, forwarded: 'false', received: 'false' },
	});
	// A competing extension has the old shared ID and can appear first in the DOM.
	const competitor = Object.assign(new Element(), {
		id: 'injected-blue-block-xhr', src: 'chrome-extension://other/assets/inject.js',
		dataset: { bbPlusInjection: 'other', active: 'false' },
	});
	// An exact URL alone is insufficient: this unmarked element is never ours.
	const unmarkedScript = Object.assign(new Element(), {
		src: moduleUrl, dataset: { active: 'false' },
	});
	const scripts = [competitor, ...(unmarked ? [unmarkedScript] : []), ...(matched ? [owner] : [])];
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
	const window: any = { fetch: nativeFetch };
	if (callback !== undefined) window[eventName] = callback;
	const document = Object.assign(new EventTarget(), {
		currentScript: current ? competitor : null,
		getElementById: () => competitor,
		querySelectorAll: (selector: string) => {
			assert.equal(selector, 'script[data-bb-plus-injection]', 'the mock must enforce the production marker selector');
			return scripts.filter(script => 'bbPlusInjection' in script.dataset);
		},
	});
	document.addEventListener(bridgeEvent, (event: any) => events.push(event.detail));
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
		owner, competitor, unmarkedScript, document, window, events, response, responsePromise, nativeFetch, XHR, debug,
		get acknowledged() { return acknowledged; },
		get clones() { return clones; },
		resolve: () => resolveResponse(response),
		fetch: (url = timelineUrl, init = { headers }) => (window.fetch as typeof fetch)(url, init),
	};
}

test('module URL selects its own script when currentScript is null and the legacy ID collides', async () => {
	const f = fixture();
	assert.equal(f.acknowledged, 1);
	assert.equal(f.owner.dataset.forwarded, 'false');
	assert.equal(f.fetch(), f.responsePromise, 'the page must receive its original fetch promise');
	await setImmediate();
	assert.equal(f.events.length, 1);
	assert.equal(f.owner.dataset.forwarded, 'true');
	assert.equal(f.owner.dataset.received, 'false', 'only the content handler may acknowledge receipt');
	assert.equal(f.competitor.dataset.forwarded, undefined);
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
	const f = fixture({ matched: false, current: true, unmarked: true });
	assert.equal(f.unmarkedScript.src, moduleUrl, 'an unmarked exact URL must not identify our hook');
	assert.equal(f.window.fetch, f.nativeFetch);
	assert.equal(f.acknowledged, 0);
});

test('an unmarked exact module URL before the owner cannot supply the activation flag', async () => {
	const f = fixture({ unmarked: true });
	await f.fetch(); await setImmediate();
	assert.equal(f.events.length, 1);
	assert.equal(f.owner.dataset.forwarded, 'true');
	assert.equal(f.unmarkedScript.dataset.active, 'false');
});

test('DOM transport never consults foreign or namespaced page callbacks', async () => {
	const f = fixture();
	for (const name of ['blueBlockerRequest', bridgeEvent]) {
		Object.defineProperty(f.window, name, { get() { assert.fail('DOM transport read a page callback'); } });
	}
	let legacy = 0;
	f.document.addEventListener('blue-blocker-event', () => legacy++);
	await f.fetch(); await setImmediate();
	assert.equal(f.events.length, 1); assert.equal(legacy, 0);
	assert.equal(f.owner.dataset.forwarded, 'true'); assert.equal(f.debug.length, 0);
});

test('Firefox transport calls only its alphanumeric namespaced callback', async () => {
	const received: any[] = [];
	const f = fixture({ transport: 'firefox', callback: (event: any) => received.push(event.detail) });
	Object.defineProperty(f.window, 'blueBlockerRequest', { get() { assert.fail('legacy callback was consulted'); } });
	await f.fetch(); await setImmediate();
	assert.equal(received.length, 1); assert.equal(f.events.length, 0);
	assert.equal(f.owner.dataset.forwarded, 'true'); assert.equal(f.owner.dataset.received, 'false');
});

test('missing, non-callable or throwing Firefox callback never falls back to a shared event', async () => {
	for (const callback of [undefined, true, {}, () => { throw new Error('fixture receiver failure'); }]) {
		const f = fixture({ transport: 'firefox', callback });
		f.window.blueBlockerRequest = () => assert.fail('foreign callback was called');
		await f.fetch(); await setImmediate();
		assert.equal(f.events.length, 0); assert.equal(f.owner.dataset.forwarded, 'false');
		assert.equal(f.owner.dataset.received, 'false');
	}
});

test('invalid bridge identifiers or transport markers cannot install hooks', () => {
	for (const eventName of ['bb-plus@nuochen.xyz', '__proto__', 'blueBlockerRequest']) {
		const f = fixture({ eventName });
		assert.equal(f.acknowledged, 0); assert.equal(f.window.fetch, f.nativeFetch);
	}
	const f = fixture({ transport: 'unknown' });
	assert.equal(f.acknowledged, 0); assert.equal(f.window.fetch, f.nativeFetch);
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
	assert.equal(f.owner.dataset.forwarded, 'false');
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
	assert.equal(f.owner.dataset.forwarded, 'false');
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
	assert.equal(f.owner.dataset.forwarded, 'true');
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
	assert.equal(f.owner.dataset.forwarded, 'false');
});

test('a saved pre-hook fetch reference remains a separately reproducible compatibility limitation', async () => {
	const f = fixture();
	await f.nativeFetch();
	await setImmediate();
	assert.equal(f.events.length, 0);
	assert.equal(f.owner.dataset.forwarded, 'false');
	await f.fetch();
	await setImmediate();
	assert.equal(f.events.length, 1);
});
