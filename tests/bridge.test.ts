import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createContext, runInContext } from 'node:vm';
import { collectHeaders, matchEndpoint } from '../src/injected/match.ts';

// Execute production injection and content routing; replace only browser APIs
// and parser/session effects. Startup's nonce/marker lifecycle has separate tests.
const moduleUrl = 'chrome-extension://fixture/assets/inject.js';
const eventName = 'bbPlusResponse00112233445566778899aabbccddeeff';
const otherEvent = 'bbPlusResponseffeeddccbbaa99887766554433221100';
const injection = stripTypeScriptTypes(readFileSync(new URL('../src/injected/inject.ts', import.meta.url), 'utf8')
	.replace(/^import .*;$/gm, '').replaceAll('import.meta.url', JSON.stringify(moduleUrl)));
const content = stripTypeScriptTypes(readFileSync(new URL('../src/content/index.ts', import.meta.url), 'utf8')
	.replace(/^import .*;$/gm, ''));
const timelineUrl = 'https://x.com/i/api/graphql/fixture/HomeTimeline';

function fixture({ deferredConsent = false } = {}) {
	const script = Object.assign(new EventTarget(), { src: moduleUrl, dataset: {
		bbPlusInjection: 'fixture', active: 'true', responseEvent: eventName, transport: 'dom',
		forwarded: 'false', received: 'false',
	} });
	const document = Object.assign(new EventTarget(), {
		querySelectorAll: (selector: string) => {
			assert.equal(selector, 'script[data-bb-plus-injection]');
			return [script];
		},
	});
	const nativeFetch = async () => Response.json({ data: {} });
	const window: any = Object.assign(new EventTarget(), { fetch: nativeFetch, location: { origin: 'https://x.com' } });
	const bridge: any = { event: eventName, transport: 'dom', script };
	const debug: unknown[][] = [];
	let consent = 1;
	let holdNextRead = deferredConsent;
	let resolveRead: (value: any) => void;
	class XHR extends EventTarget { open() {} send() {} setRequestHeader() {} }
	const common = { document, window, CustomEvent, Event, Request, Headers, URL, XMLHttpRequest: XHR,
		console: { debug: (...args: unknown[]) => debug.push(args), error: (...args: unknown[]) => debug.push(args) } };
	function loadContent(firefox = false, responseBridge = bridge) {
		const result = { headers: 0, parsed: 0 };
		const api = { runtime: { id: firefox ? 'bb-plus@nuochen.xyz' : 'fixture',
			...(firefox ? { getBrowserInfo() {} } : {}), onMessage: { addListener() {} } },
			storage: { local: { get: async () => {
				if (holdNextRead) {
					holdNextRead = false;
					return new Promise(resolve => { resolveRead = resolve; });
				}
				return { startupConsentVersion: consent };
			}, set: async () => {} }, sync: { get: async () => ({ disallowedWords: [] }) } } };
		runInContext(content, createContext({ ...common, api, responseBridge, logstr: '[fixture]', DefaultOptions: {},
			emojiRegExp: /x/, ErrorEvent: 'error', EventKey: 'event', StartupConsentDefaults: {},
			hasStartupConsent: (items: any) => items.startupConsentVersion === 1,
			SetHeaders: async () => { result.headers++; return true; }, clearActionHeaders() {}, hasCurrentSession: () => false,
			escapeRegExp: (s: string) => s, matchEndpoint,
			HandleInstructionsResponse: () => { result.parsed++; return 1; }, HandleGenericResponse() {},
			HandleForYou() {}, HandleTypeahead() {}, HandleUnblock() {}, HandleRecommendations() {}, HandleUserByScreenName() {},
			exportFunction: (fn: Function, target: any, options: any) => {
				assert.match(options.defineAs, /^bbPlusResponse[0-9a-f]{32}$/);
				target[options.defineAs] = fn;
			},
		}));
		return result;
	}
	function install() {
		script.dataset.transport = bridge.transport;
		runInContext(injection, createContext({ ...common, collectHeaders, matchEndpoint }));
	}
	async function flush() { await setImmediate(); await setImmediate(); }
	async function request() {
		const response = await window.fetch(timelineUrl, { headers: { authorization: 'Bearer fixture', 'x-csrf-token': 'fixture' } });
		assert.equal(await response.text(), '{"data":{}}', 'leave the page response intact');
		await flush();
	}
	return { script, bridge, window, document, debug, loadContent, install, request, flush,
		releaseConsent: (allowed: boolean) => { consent = allowed ? 1 : 0; resolveRead({ startupConsentVersion: consent }); } };
}

test('Chromium ignores a foreign callback and delivers only its namespaced DOM event', async () => {
	const f = fixture(); const own = f.loadContent(); let foreign = 0; let legacy = 0;
	f.window.blueBlockerRequest = () => foreign++;
	f.document.addEventListener('blue-blocker-event', () => legacy++);
	f.install(); await f.request();
	assert.deepEqual(own, { headers: 1, parsed: 1 });
	assert.equal(foreign, 0); assert.equal(legacy, 0);
	assert.equal(f.script.dataset.forwarded, 'true'); assert.equal(f.script.dataset.received, 'true');
});

test('different content namespaces do not receive each others responses', async () => {
	const f = fixture(); const own = f.loadContent();
	const other = f.loadContent(false, { event: otherEvent, transport: 'dom' });
	f.install(); await f.request();
	assert.deepEqual(own, { headers: 1, parsed: 1 }); assert.deepEqual(other, { headers: 0, parsed: 0 });
});

test('forwarding precedes consent-gated content receipt', async () => {
	const f = fixture({ deferredConsent: true }); const own = f.loadContent();
	f.install(); await f.request();
	assert.equal(f.script.dataset.forwarded, 'true'); assert.equal(f.script.dataset.received, 'false');
	assert.deepEqual(own, { headers: 0, parsed: 0 });
	f.releaseConsent(true); await f.flush();
	assert.equal(f.script.dataset.received, 'true'); assert.deepEqual(own, { headers: 1, parsed: 1 });
});

test('a deferred consent denial does not mark receipt or read headers', async () => {
	const f = fixture({ deferredConsent: true }); const own = f.loadContent();
	f.install(); await f.request();
	f.script.dataset.active = 'false';
	f.releaseConsent(false); await f.flush();
	assert.equal(f.script.dataset.received, 'false'); assert.deepEqual(own, { headers: 0, parsed: 0 });
});

test('Firefox exports a safe namespace and explicitly selects only the callback transport', async () => {
	const f = fixture(); const own = f.loadContent(true);
	const other = f.loadContent(true, { event: otherEvent, transport: 'dom' });
	let dom = 0;
	f.document.addEventListener(eventName, () => dom++);
	f.window.blueBlockerRequest = () => assert.fail('foreign callback used');
	assert.equal(f.bridge.transport, 'firefox');
	f.install(); await f.request();
	assert.deepEqual(own, { headers: 1, parsed: 1 }); assert.deepEqual(other, { headers: 0, parsed: 0 });
	assert.equal(dom, 0); assert.equal(f.script.dataset.forwarded, 'true'); assert.equal(f.script.dataset.received, 'true');
});

test('legacy DOM events cannot enter the namespaced content handler', async () => {
	const f = fixture(); const own = f.loadContent();
	f.document.dispatchEvent(new CustomEvent('blue-blocker-event', {
		detail: { parsedUrl: ['', 'HomeTimeline'], status: 200, body: { data: {} }, request: { headers: {} } },
	}));
	await f.flush(); assert.deepEqual(own, { headers: 0, parsed: 0 });
	assert.equal(f.script.dataset.received, 'false');
});

test('OldTwitter message processing remains independent of page-hook receipt', async () => {
	const f = fixture(); const own = f.loadContent();
	f.window.dispatchEvent(Object.assign(new Event('message'), { source: f.window, origin: 'https://x.com',
		data: { type: 'OLDTWITTER_REQUEST_LOAD', url: timelineUrl, body: { data: {} }, headers: {} } }));
	await f.flush(); assert.deepEqual(own, { headers: 1, parsed: 1 });
	assert.equal(f.script.dataset.forwarded, 'false'); assert.equal(f.script.dataset.received, 'false');
});
