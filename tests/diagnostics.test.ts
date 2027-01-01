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
