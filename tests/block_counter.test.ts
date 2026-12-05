import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { serializeListChanges } from '../src/models/safelist.ts';

const hooks = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === './startup_consent' && context.parentURL?.endsWith('/src/models/block_counter.ts')) {
			return nextResolve(specifier + '.ts', context);
		}
		return nextResolve(specifier, context);
	},
});
const { BlockCounter } = await import('../src/models/block_counter.ts').finally(() => hooks.deregister());

function fixture(t: TestContext) {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const warning = t.mock.method(console, 'warn', () => {});
	const saved = { startupConsentVersion: 1, BlockCounter: 0, BlockCounterApplied: 0 };
	let confirmed = 0;
	let rejectWrite = false;
	const storage = {
		get: async () => ({ ...saved }),
		set: async (items: Partial<typeof saved>) => {
			if (rejectWrite) throw new Error('fixture storage failure');
			Object.assign(saved, items);
		},
	};
	const write = serializeListChanges((operation: () => Promise<void>) => operation());
	const createCounter = () => {
		const counter = new BlockCounter(storage as typeof chrome.storage.local, async () => confirmed, write);
		t.after(() => counter.cancelRefresh());
		return counter;
	};
	const counter = createCounter();
	return {
		saved, counter, createCounter, write, warning,
		addConfirmed(count: number) { confirmed += count; counter.refresh(); },
		setRejectWrite(value: boolean) { rejectWrite = value; },
		async advance(ms: number) {
			t.mock.timers.tick(ms);
			await write(async () => {});
		},
	};
}

test('a rejected counter write keeps the delta and retries automatically', async t => {
	const { saved, addConfirmed, warning, setRejectWrite, advance } = fixture(t);
	setRejectWrite(true);
	addConfirmed(2);
	await advance(100);
	assert.equal(saved.BlockCounter, 0);
	assert.equal(warning.mock.callCount(), 1);
	setRejectWrite(false);
	await advance(999);
	assert.equal(saved.BlockCounter, 0);
	await advance(1);
	assert.equal(saved.BlockCounter, 2);
	await advance(30_000);
	assert.equal(saved.BlockCounter, 2);
});

test('matching History consumes existing counts and leaves later actions for the next update', async t => {
	const { saved, counter, write, addConfirmed, setRejectWrite, advance } = fixture(t);
	setRejectWrite(true);
	addConfirmed(1);
	await advance(100);
	setRejectWrite(false);
	const match = write(() => counter.match(1));
	const next = write(async () => { addConfirmed(1); });
	// The timer fires before the matching operation gets the writer.
	await advance(1_000);
	await match;
	await next;
	assert.equal(saved.BlockCounter, 1);
	assert.equal(saved.BlockCounterApplied, 1);
	await advance(100);
	assert.equal(saved.BlockCounter, 2);
});

test('a pending refresh does not write after consent withdrawal', async t => {
	const { saved, addConfirmed, advance } = fixture(t);
	addConfirmed(1);
	saved.startupConsentVersion = 0;
	await advance(100);
	assert.equal(saved.BlockCounter, 0);
	assert.equal(saved.BlockCounterApplied, 0);
});

test('a new worker restores confirmed counts and keeps the existing toolbar total', async t => {
	const { saved, counter, createCounter, addConfirmed, setRejectWrite, advance } = fixture(t);
	saved.BlockCounter = 7;
	setRejectWrite(true);
	addConfirmed(2);
	await advance(100);
	counter.cancelRefresh();
	setRejectWrite(false);
	const restarted = createCounter();
	restarted.refresh();
	await advance(100);
	assert.equal(saved.BlockCounter, 9);
	assert.equal(saved.BlockCounterApplied, 2);
	createCounter().refresh();
	await advance(100);
	assert.equal(saved.BlockCounter, 9);
});
