import test from 'node:test';
import assert from 'node:assert/strict';

import { BlockPacing, DefaultPacing, randInt, randLog } from '../src/models/pacing.ts';

const low = () => 0;
const high = () => 0.999999;

test('randLog stays inside its bounds', () => {
	for (const rng of [low, high, Math.random]) {
		const value = randLog(10, 1000, rng);
		assert.ok(value >= 10 && value <= 1000, `value ${value} outside bounds`);
	}
});

test('randLog is log-uniform, not uniform', () => {
	// The median in log space is the geometric mean, far above the arithmetic
	// midpoint. A uniform draw would put the median at 55.
	const values = Array.from({ length: 2001 }, (_, i) => randLog(10, 100, () => i / 2000));
	const median = values[1000];
	assert.ok(median > 25 && median < 45, `median ${median} is not near the geometric mean`);
});

test('randInt returns inclusive integer bounds', () => {
	assert.equal(randInt(4, 12, low), 4);
	assert.equal(randInt(4, 12, high), 12);
	for (let i = 0; i < 100; i++) {
		const value = randInt(4, 12);
		assert.ok(Number.isInteger(value) && value >= 4 && value <= 12);
	}
});

test('pacing draws a startup delay first, then burst gaps and a rest', () => {
	const pacing = new BlockPacing(DefaultPacing, low);

	assert.equal(pacing.nextDelay(), DefaultPacing.startupMinMs);
	pacing.recordBlock();

	// The constructor drew burstMin (4), so three gaps precede the rest after 4 blocks.
	assert.equal(pacing.nextDelay(), DefaultPacing.perBlockMinMs);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay(), DefaultPacing.perBlockMinMs);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay(), DefaultPacing.perBlockMinMs);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay(), DefaultPacing.restMinMs);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay(), DefaultPacing.perBlockMinMs);
});

test('a fixed interval replaces only the ordinary gaps and can switch back to randomized', () => {
	const pacing = new BlockPacing(DefaultPacing, low);
	const fixed = { mode: 'fixed', intervalSeconds: 120 };

	assert.equal(pacing.nextDelay(fixed), 60_000);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay(fixed), 120_000);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay({ mode: 'fixed', intervalSeconds: 240 }), 240_000);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay({ mode: 'randomized', intervalSeconds: 120 }), 45_000);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay(fixed), 480_000);
	pacing.recordBlock();
	assert.equal(pacing.nextDelay({ mode: 'fixed', intervalSeconds: 45 }), 45_000);
	assert.equal(pacing.cooldownDelay(), 1_800_000);
});

test('missing, invalid, and out-of-range preferences use the randomized schedule', () => {
	for (const preference of [
		undefined,
		null,
		{ mode: 'unknown', intervalSeconds: 120 },
		{ mode: 'fixed', intervalSeconds: '120' },
		{ mode: 'fixed', intervalSeconds: 44 },
		{ mode: 'fixed', intervalSeconds: 241 },
		{ mode: 'fixed', intervalSeconds: 90.5 },
	]) {
		const pacing = new BlockPacing(DefaultPacing, low);
		pacing.nextDelay();
		assert.equal(pacing.nextDelay(preference), 45_000);
	}
});

test('the burst length is drawn at construction', () => {
	const pacing = new BlockPacing(DefaultPacing, high);
	const startup = pacing.nextDelay();
	assert.ok(
		startup >= DefaultPacing.startupMinMs && startup <= DefaultPacing.startupMaxMs,
		`startup ${startup} outside bounds`,
	);
	pacing.recordBlock();

	// 12 blocks in the burst means 11 ordinary gaps before the rest.
	for (let i = 0; i < 11; i++) {
		const gap = pacing.nextDelay();
		assert.ok(
			gap >= DefaultPacing.perBlockMinMs && gap <= DefaultPacing.perBlockMaxMs,
			`gap ${gap} outside bounds`,
		);
		pacing.recordBlock();
	}
	const rest = pacing.nextDelay();
	assert.ok(
		rest >= DefaultPacing.restMinMs && rest <= DefaultPacing.restMaxMs,
		`rest ${rest} outside bounds`,
	);
});

test('non-block ticks do not consume the burst rest budget', () => {
	const pacing = new BlockPacing(DefaultPacing, low);
	assert.equal(pacing.nextDelay(), DefaultPacing.startupMinMs);

	// Repeated non-block ticks never trigger a burst rest.
	for (let i = 0; i < DefaultPacing.burstMax + 5; i++) {
		assert.equal(pacing.nextDelay(), DefaultPacing.perBlockMinMs);
	}

	// Recording burstMin blocks then schedules the burst rest on the next delay.
	for (let i = 0; i < DefaultPacing.burstMin; i++) {
		assert.equal(pacing.recordBlock(), 'continue');
	}
	assert.equal(pacing.nextDelay(), DefaultPacing.restMinMs);
});

test('session cap resets pending burst rest so pauses do not stack', () => {
	const pacing = new BlockPacing({ ...DefaultPacing, burstMin: 2, burstMax: 2, sessionCap: 2 }, low);
	assert.equal(pacing.nextDelay(), DefaultPacing.startupMinMs);
	assert.equal(pacing.recordBlock(), 'continue');
	assert.equal(pacing.nextDelay(), DefaultPacing.perBlockMinMs);
	assert.equal(pacing.recordBlock(), 'session-cap');
	assert.equal(pacing.nextDelay(), DefaultPacing.perBlockMinMs);
});

test('the session cap reports exactly once per cycle', () => {
	const pacing = new BlockPacing({ ...DefaultPacing, sessionCap: 2 }, low);
	assert.equal(pacing.recordBlock(), 'continue');
	assert.equal(pacing.recordBlock(), 'session-cap');
	assert.equal(pacing.recordBlock(), 'continue');
});

test('cooldown and cap pauses stay within their bounds', () => {
	const pacing = new BlockPacing(DefaultPacing, low);
	assert.equal(pacing.cooldownDelay(), DefaultPacing.cooldownMinMs);
	assert.equal(pacing.capPauseDelay(), DefaultPacing.capPauseMinMs);

	const highPacing = new BlockPacing(DefaultPacing, high);
	const cooldown = highPacing.cooldownDelay();
	const capPause = highPacing.capPauseDelay();
	assert.ok(
		cooldown >= DefaultPacing.cooldownMinMs && cooldown <= DefaultPacing.cooldownMaxMs,
		`cooldown ${cooldown} outside bounds`,
	);
	assert.ok(
		capPause >= DefaultPacing.capPauseMinMs && capPause <= DefaultPacing.capPauseMaxMs,
		`cap pause ${capPause} outside bounds`,
	);
});
