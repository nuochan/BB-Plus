import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveExtensionApi } from '../src/api.ts';

const runtime = { getManifest: () => ({}) };
const storage = { sync: {}, local: {} };
const action = { setIcon: () => undefined };
const browserAction = { setIcon: () => undefined };

test('Chromium: a partial browser global must not hide chrome.action', () => {
	// Chromium 146+ exposes browser.runtime but not browser.browserAction and
	// not getBrowserInfo. The old code picked this namespace and lost `action`.
	const chromeRuntime = { getManifest: () => ({ chrome: true }) };
	const partialBrowserRuntime = { getManifest: () => ({ partial: true }) };
	const api = resolveExtensionApi({
		chrome: { runtime: chromeRuntime, storage, action },
		browser: { runtime: partialBrowserRuntime },
	});

	assert.equal(api.runtime, chromeRuntime, 'must select the chrome namespace');
	assert.equal(api.action, action);
	assert.equal(api.storage, storage);
});

test('Firefox MV2: use the promise-based namespace and browserAction', () => {
	const firefoxRuntime = { getManifest: () => ({}), getBrowserInfo: () => ({}) };
	const api = resolveExtensionApi({
		browser: { runtime: firefoxRuntime, storage, browserAction },
		chrome: { runtime, storage, action },
	});

	assert.equal(api.runtime, firefoxRuntime);
	assert.equal(api.action, browserAction);
	assert.equal(api.storage, storage);
});

test('Firefox MV3: action is read from the browser namespace', () => {
	const firefoxRuntime = { getManifest: () => ({}), getBrowserInfo: () => ({}) };
	const firefoxAction = { setIcon: () => undefined };
	const api = resolveExtensionApi({
		browser: { runtime: firefoxRuntime, storage, action: firefoxAction },
		chrome: { runtime, storage, action },
	});

	assert.equal(api.action, firefoxAction);
});

test('falls back to chrome.action when the primary namespace lacks action', () => {
	const api = resolveExtensionApi({
		chrome: { runtime, storage, action },
	});
	assert.equal(api.action, action);
});

test('Safari: prefer the promise-based browser namespace over chrome', () => {
	const safariRuntime = { getManifest: () => ({}) };
	const safariAction = { setIcon: () => undefined };
	const api = resolveExtensionApi({
		navigator: { vendor: 'Apple Computer, Inc.', userAgent: 'Safari/605.1.15' },
		browser: { runtime: safariRuntime, storage, action: safariAction },
		chrome: { runtime, storage, action },
	});

	assert.equal(api.runtime, safariRuntime, 'must select the browser namespace');
	assert.equal(api.action, safariAction);
});

test('throws when no extension namespace is present', () => {
	assert.throws(() => resolveExtensionApi({}), /WebExtension API namespace/);
	assert.throws(() => resolveExtensionApi({ browser: {} }), /WebExtension API namespace/);
});
