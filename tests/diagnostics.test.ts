import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnosticReport } from '../src/models/diagnostics.ts';

test('report only includes approved fields and bounded values', () => {
	const secret = 'https://x.com/private?token=confidential';
	const settings = {
		mute: true,
		suspendedBlockCollection: false,
		actionPacing: { mode: 'fixed', intervalSeconds: 111 },
		unblocked: { secret },
		disallowedWords: [secret],
		account: secret,
	};
	assert.deepEqual(JSON.parse(diagnosticReport('1.2.0', 'chrome', 'rate', 38, settings)), {
		schema: 'bb-plus/1',
		version: '1.2.0',
		browserFamily: 'chromium',
		processor: 'rate',
		queueSize: '11-100',
		action: 'mute',
		collection: 'enabled',
		pacing: 'fixed',
	});
	const invalid = diagnosticReport(secret, secret, secret, NaN, {
		mute: secret,
		suspendedBlockCollection: secret,
		actionPacing: { mode: secret },
	});
	assert.ok(!invalid.includes(secret));
	assert.equal(JSON.parse(invalid).processor, 'unavailable');
});

test('diagnostics distinguish empty, unavailable and approximate backlog', () => {
	const sizes = [-1, 0, 1, 10, 11, 100, 101].map(
		n => JSON.parse(diagnosticReport('1', 'firefox', 'session', n, {})).queueSize,
	);
	assert.deepEqual(sizes, ['unknown', 'empty', '1-10', '1-10', '11-100', '11-100', '101+']);
	const unapproved = JSON.parse(diagnosticReport('1.3.0', 'chrome', 'account', -1, {}));
	assert.equal(unapproved.processor, 'account');
	assert.equal(unapproved.queueSize, 'unknown');
});

test('diagnostics project bounded unpaced pacing and effective action without leaking grant secrets', () => {
	const secretSession = 'secret-session-token-xyz';
	const settings = {
		mute: true,
		effectiveAction: 'block',
		suspendedBlockCollection: false,
		actionPacing: { mode: 'unpaced', intervalSeconds: 90 },
		unsafePacing: {
			enabled: true,
			action: 'block',
			session: secretSession,
			revision: 42,
			acknowledgedVersion: 1,
		},
	};
	const raw = diagnosticReport('1.4.0', 'chrome', 'ready', 120, settings);
	assert.ok(!raw.includes(secretSession), 'session identifier must never appear in diagnostics');
	assert.ok(!raw.includes('acknowledgedVersion'), 'warning version must not appear in diagnostics');
	assert.ok(!raw.includes('revision'), 'revision must not appear in diagnostics');
	assert.deepEqual(JSON.parse(raw), {
		schema: 'bb-plus/1',
		version: '1.4.0',
		browserFamily: 'chromium',
		processor: 'ready',
		queueSize: '101+',
		action: 'block',
		collection: 'enabled',
		pacing: 'unpaced',
	});
});
