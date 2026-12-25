import assert from 'node:assert/strict';
import test from 'node:test';
import { countdown, queueState, type QueueSnapshot } from '../src/models/queue_status.ts';
import { BlockPacing, DefaultPacing } from '../src/models/pacing.ts';

const sample: QueueSnapshot = { count: 1, pending: true, deadline: 5000 };

test('queue status distinguishes empty, held, claimed and actual action modes', () => {
	assert.equal(queueState({ ...sample, count: 0 }, 0, false), 'empty');
	assert.equal(queueState({ ...sample, pending: false }, 0, true), 'review');
	for (const active of ['claim', 'block', 'mute'] as const) {
		assert.equal(queueState({ ...sample, pending: false, active }, 0, false), active);
	}
});

test('deadline reasons expire without implying an action has started', () => {
	for (const reason of ['gap', 'rest', 'cap', 'rate', 'interrupted'] as const) {
		assert.equal(queueState({ ...sample, reason }, 4999, true), reason);
		assert.equal(queueState({ ...sample, reason }, 5000, false), 'session');
		assert.equal(queueState({ ...sample, reason }, 5000, true), 'ready');
	}
	assert.equal(queueState(sample, 4999, true), 'gap');
});

test('countdown rounds up until expiry and supports long cooldowns', () => {
	assert.equal(countdown(-1), '00:00');
	assert.equal(countdown(1), '00:01');
	assert.equal(countdown(59999), '01:00');
	assert.equal(countdown(7201000), '2:00:01');
});

test('pacing reports actual wait reasons even for overlapping timing ranges', () => {
	const pacing = new BlockPacing({ ...DefaultPacing, burstMin: 2, burstMax: 2, sessionCap: 3 });
	assert.equal(pacing.afterSuccess(undefined, undefined).reason, 'gap');
	assert.equal(pacing.afterSuccess(undefined, undefined).reason, 'rest');
	assert.equal(pacing.afterSuccess(undefined, undefined).reason, 'cap');
});
