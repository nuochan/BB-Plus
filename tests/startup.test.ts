import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

// Execute the real startup entry with only browser/DOM dependencies replaced.
const source = stripTypeScriptTypes(
	readFileSync(new URL('../src/content/startup.ts', import.meta.url), 'utf8')
		.replace(/^import .*;$/gm, '').replace(/^export /gm, ''),
);

function fixture({ allowed = true, root = true, deferred = false, insertionFails = false } = {}) {
	const nodes: any[] = [];
	const errors: unknown[][] = [];
	let changed: (items: any) => void;
	let resolveConsent: (items: any) => void;
	let domReadyListeners = 0;
	let throwInsertion = insertionFails;
	class Element extends EventTarget {
		dataset: Record<string, string> = {};
		classList = { value: '', add() {} };
	}
	const host = {
		prepend(node: any) {
			if (throwInsertion) throw new Error('fixture insertion failed');
			nodes.push(node);
		},
		appendChild(node: any) { nodes.push(node); },
	};
	const document = Object.assign(new EventTarget(), {
		head: root ? host : null,
		documentElement: root ? host : null,
		readyState: 'loading',
		body: { appendChild(node: any) { nodes.push(node); }, contains: (node: any) => nodes.includes(node) },
		createElement: (tag: string) => Object.assign(new Element(), { tagName: tag }),
	});
	const addListener = document.addEventListener.bind(document);
	document.addEventListener = (...args: Parameters<EventTarget['addEventListener']>) => {
		if (args[0] === 'DOMContentLoaded') domReadyListeners++;
		return addListener(...args);
	};
	const context = createContext({
		document,
		crypto: { getRandomValues: (bytes: Uint8Array) => {
			bytes.set([0, 17, 34, 51, 68, 85, 102, 119, 136, 153, 170, 187, 204, 221, 238, 255]);
			return bytes;
		} },
		api: {
			runtime: { id: 'bb-plus@example', getURL: (path: string) => 'chrome-extension://fixture/' + path },
			storage: {
				local: {
					onChanged: { addListener: (listener: typeof changed) => { changed = listener; } },
					get: () => deferred
						? new Promise(resolve => { resolveConsent = resolve; })
						: Promise.resolve({ startupConsentVersion: allowed ? 1 : 0 }),
				},
				sync: { get: async (defaults: object) => defaults, onChanged: { addListener() {} } },
			},
		},
		DefaultOptions: { toastsLocation: 'bottom-left' },
		StartupConsentDefaults: { startupConsentVersion: 0 },
		hasStartupConsent: (items: any) => items.startupConsentVersion === 1,
		inject: 'assets/inject.js',
		console: { error: (...args: unknown[]) => errors.push(args) },
	});
	runInContext(source, context);
	return {
		nodes, document, host, errors,
		bridge: runInContext('responseBridge', context),
		get script() { return nodes.find(node => node.dataset.bbPlusInjection); },
		get domReadyListeners() { return domReadyListeners; },
		consent: (value: boolean) => changed({ startupConsentVersion: { newValue: value ? 1 : 0 } }),
		resolve: (value: boolean) => resolveConsent({ startupConsentVersion: value ? 1 : 0 }),
		allowInsertion: () => { throwInsertion = false; },
	};
}

test('startup distinguishes permission, module load, installation and observation', async () => {
	const f = fixture();
	await setImmediate();
	const script = f.script;
	assert.equal(script.id, 'bb-plus-injected-bb-plus@example');
	assert.equal(script.dataset.allowed, 'true');
	assert.equal(script.dataset.active, 'true');
	assert.equal(script.dataset.load, 'pending');
	assert.equal(script.dataset.hooks, 'pending');
	assert.equal(script.dataset.forwarded, 'false');
	assert.equal(script.dataset.received, 'false');
	assert.equal(script.dataset.transport, 'dom');
	assert.match(script.dataset.responseEvent, /^bbPlusResponse[0-9a-f]{32}$/);
	assert.ok(!script.dataset.responseEvent.includes('@'));
	assert.equal(f.bridge.script, script);
	script.dispatchEvent(new Event('bb-plus-hook-installed'));
	script.dispatchEvent(new Event('load'));
	assert.equal(script.dataset.load, 'loaded');
	assert.equal(script.dataset.hooks, 'installed');
	assert.equal(script.dataset.forwarded, 'false');
	assert.equal(f.errors.length, 0);
	script.dataset.forwarded = 'true';
	script.dataset.received = 'true';
	f.consent(false);
	assert.equal(script.dataset.active, 'false');
	assert.equal(script.dataset.forwarded, 'false');
	assert.equal(script.dataset.received, 'false');
	f.consent(true);
	assert.equal(script.dataset.active, 'true');
	assert.equal(f.nodes.filter(node => node.dataset.bbPlusInjection).length, 1);
});

test('startup selects callback transport only when the content entry explicitly enables Firefox', async () => {
	const f = fixture();
	f.bridge.transport = 'firefox';
	await setImmediate();
	assert.equal(f.script.dataset.transport, 'firefox');
	assert.equal(f.script.dataset.responseEvent, f.bridge.event);
	assert.match(f.bridge.event, /^bbPlusResponse[0-9a-f]{32}$/);
});

test('a module load error disables interception and does not retry on consent toggles', async () => {
	const f = fixture();
	await setImmediate();
	f.script.dispatchEvent(new Event('error'));
	assert.equal(f.script.dataset.load, 'failed');
	assert.equal(f.script.dataset.allowed, 'true');
	assert.equal(f.script.dataset.hooks, 'failed');
	assert.equal(f.script.dataset.active, 'false');
	assert.equal(f.errors.length, 1);
	f.consent(false);
	f.consent(true);
	f.script.dispatchEvent(new Event('bb-plus-hook-installed'));
	assert.equal(f.script.dataset.active, 'false');
	assert.equal(f.script.dataset.hooks, 'failed');
	assert.equal(f.nodes.filter(node => node.dataset.bbPlusInjection).length, 1);
});

test('load without hook acknowledgment reports a distinct failure', async () => {
	const f = fixture();
	await setImmediate();
	f.script.dispatchEvent(new Event('load'));
	assert.equal(f.script.dataset.load, 'loaded');
	assert.equal(f.script.dataset.hooks, 'failed');
	assert.equal(f.script.dataset.active, 'false');
	assert.match(String(f.errors[0]), /without installation acknowledgment/);
});

test('missing root gets one DOM-ready attempt, not polling or repeated listeners', async () => {
	const f = fixture({ root: false });
	await setImmediate();
	f.consent(true);
	f.consent(true);
	assert.equal(f.domReadyListeners, 1);
	assert.equal(f.script, undefined);
	f.document.head = f.host;
	f.document.documentElement = f.host;
	f.document.readyState = 'complete';
	f.document.dispatchEvent(new Event('DOMContentLoaded'));
	assert.ok(f.script);
	assert.equal(f.domReadyListeners, 1);
});

test('revoked consent prevents a pending DOM-ready installation', async () => {
	const f = fixture({ root: false });
	await setImmediate();
	f.consent(false);
	f.document.head = f.host;
	f.document.documentElement = f.host;
	f.document.dispatchEvent(new Event('DOMContentLoaded'));
	assert.equal(f.script, undefined);
});

test('a root still missing at DOM ready is reported without a retry loop', async () => {
	const f = fixture({ root: false });
	await setImmediate();
	f.document.readyState = 'complete';
	f.document.dispatchEvent(new Event('DOMContentLoaded'));
	assert.equal(f.domReadyListeners, 1);
	assert.equal(f.errors.length, 1);
	assert.equal(f.script, undefined);
});

test('an insertion exception does not poison later initialization', async () => {
	const f = fixture({ insertionFails: true });
	await setImmediate();
	assert.equal(f.script, undefined);
	assert.equal(f.errors.length, 1);
	f.allowInsertion();
	f.consent(true);
	assert.ok(f.script);
});

test('an older consent snapshot cannot override a newer revocation', async () => {
	const f = fixture({ deferred: true });
	f.consent(false);
	f.resolve(true);
	await setImmediate();
	assert.equal(f.script, undefined);
});

test('an older consent snapshot cannot override a newer grant', async () => {
	const f = fixture({ deferred: true });
	f.consent(true);
	f.resolve(false);
	await setImmediate();
	assert.equal(f.script.dataset.active, 'true');
});

test('no script or stylesheet is inserted before consent', async () => {
	const f = fixture({ allowed: false });
	await setImmediate();
	assert.equal(f.nodes.length, 0);
});
