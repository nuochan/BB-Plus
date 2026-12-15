import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

const user = { user_id: '9007199254740999', user: { name: 'Test account', screen_name: 'test_account' }, reason: 7 };
let consume: () => Promise<boolean>;
let claim: QueueClaim | Error;
let onStorageChange: (changes: Record<string, { newValue: unknown }>) => void;
let beforeClaimReply: () => void;
let beforeFinalConsentRead: () => void;
let stopped: number;
let started: number;
let deadline: number | null;
let reply: Response | Error | ((signal: RequestInit['signal']) => Promise<Response>);
let mute: boolean;
let showBlockPopups = false;
let allowed: boolean;
let safelist: string[];
const messages: RuntimeMessage[] = [];
const requestPaths: string[] = [];
const pauses: number[] = [];
const storageWrites: object[] = [];
let cookie = '';
let setHeaders: typeof import('../src/shared.ts').SetHeaders;
let clearActionHeaders: typeof import('../src/shared.ts').clearActionHeaders;

Object.assign(globalThis, {
	window: { location: { href: 'https://x.com/home' } },
	document: { get cookie() { return cookie; } },
	setQueueCycle: (cycle: () => Promise<boolean>) => { consume = cycle; },
	pauseFixture: (time: number) => { pauses.push(time); },
	stopQueueFixture: () => { stopped++; },
	startQueueFixture: () => { started++; },
	chrome: {
		storage: {
			local: {
				onChanged: { addListener(listener: typeof onStorageChange) { onStorageChange = listener; } },
				get: async (defaults: object) => {
					if (messages.at(-1)?.action === 'begin_queued_action') beforeFinalConsentRead();
					return { ...defaults, startupConsentVersion: allowed ? 1 : 0, mxgaWhitelist: safelist };
				},
				set: async (items: object) => { storageWrites.push(items); },
			},
			sync: { get: async (defaults: object) => ({ ...defaults, mute, showBlockPopups }) },
		},
		runtime: {
			sendMessage: async (message: RuntimeMessage) => {
				messages.push(message);
				switch (message.action) {
					case 'claim_user_from_queue':
						if (claim instanceof Error) throw claim;
						const currentClaim = claim;
						beforeClaimReply();
						return { status: 'SUCCESS', result: currentClaim };
					case 'begin_queued_action':
						return { status: 'SUCCESS', result: deadline };
					case 'finish_queued_action':
						return { status: 'SUCCESS', result: true };
					case 'change_safelist':
					case 'remove_user_from_history':
						return { status: 'SUCCESS' };
					default:
						return assert.fail('Unexpected message ' + message.action);
				}
			},
		},
	},
	fetch: async (url: string, options: RequestInit) => {
		requestPaths.push(new URL(url).pathname);
		assert.equal(options.method, 'POST');
		assert.equal(new URLSearchParams(options.body as URLSearchParams).get('user_id'), user.user_id);
		if (url.endsWith('/create.json')) assert.equal(options.redirect, 'error');
		if (reply instanceof Error) throw reply;
		if (typeof reply === 'function') return reply(options.signal);
		return reply;
	},
});

const mocks: Record<string, string> = {
	'./models/queue_consumer': `
		export class QueueConsumer {
			constructor(storage, cycle) { globalThis.setQueueCycle(cycle); }
			start() { globalThis.startQueueFixture(); }
			stop() { globalThis.stopQueueFixture(); }
			deferUntil(time) { globalThis.pauseFixture(time); }
			cooldownUntil() { return Date.now() + 120000; }
		}`,
};
const hooks = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (mocks[specifier] && context.parentURL?.endsWith('/src/shared.ts')) {
			return { url: 'data:text/javascript,' + encodeURIComponent(mocks[specifier]), shortCircuit: true };
		}
		if (specifier.startsWith('.') && !specifier.endsWith('.ts')) {
			return nextResolve(specifier + '.ts', context);
		}
		return nextResolve(specifier, context);
	},
});
const originalInterval = globalThis.setInterval;
const cacheIntervals: ReturnType<typeof setInterval>[] = [];
globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
	const timer = originalInterval(...args);
	cacheIntervals.push(timer);
	return timer;
}) as typeof setInterval;
try {
	({ SetHeaders: setHeaders, clearActionHeaders } = await import('../src/shared.ts'));
} finally {
	globalThis.setInterval = originalInterval;
	cacheIntervals.forEach(timer => clearInterval(timer));
	hooks.deregister();
}

test.beforeEach(async () => {
	claim = { status: 'claimed', token: 'fixture-token', user };
	beforeClaimReply = () => {};
	beforeFinalConsentRead = () => {};
	stopped = 0;
	deadline = Date.now() + 5_000;
	reply = Response.json({ id_str: user.user_id });
	mute = true;
	allowed = true;
	safelist = [];
	messages.length = 0;
	requestPaths.length = 0;
	pauses.length = 0;
	storageWrites.length = 0;
	cookie = 'ct0=fixture';
	clearActionHeaders();
	await setHeaders({ Authorization: 'Bearer fixture', 'X-Csrf-Token': 'fixture' });
	await setImmediate();
	started = 0;
	stopped = 0;
});

function lastOutcome(): QueueOutcome {
	const finish = messages.findLast(message => message.action === 'finish_queued_action');
	assert.ok(finish, 'the reservation must be settled');
	assert.equal(finish.data.token, 'fixture-token');
	return finish.data.outcome as QueueOutcome;
}

test('an expired send grant releases the reservation without posting', async () => {
	deadline = Date.now() - 1;
	assert.equal(await consume(), false);
	assert.deepEqual(requestPaths, []);
	assert.deepEqual(lastOutcome(), { kind: 'release' });
});

test('credentials remain in the tab and a changed session releases the row', async () => {
	assert.deepEqual(storageWrites, []);
	beforeClaimReply = () => { cookie = 'ct0=changed'; };
	assert.equal(await consume(), false);
	assert.deepEqual(requestPaths, []);
	assert.deepEqual(lastOutcome(), { kind: 'release' });
	await setHeaders({ authorization: 'Bearer other', 'x-csrf-token': 'changed' });
	assert.equal(await consume(), true);
	assert.deepEqual(storageWrites, [], 'a completed action must not persist its toast or credentials');
});

test('a tab without current headers does not start a queue consumer on wake', async () => {
	clearActionHeaders();
	onStorageChange({ MultiTabEvent: { newValue: { type: 'QueueReadyEvent' } } });
	await setImmediate();
	assert.equal(started, 0);
	assert.equal(await consume(), false);
	assert.deepEqual(messages, []);
	await setHeaders({ authorization: 'Bearer fixture', 'x-csrf-token': 'fixture' });
	await setImmediate();
	assert.equal(started, 1);
});

test('an expired grant during the final consent check releases the reservation', async () => {
	const realNow = Date.now;
	let now = realNow();
	deadline = now + 100;
	Date.now = () => now;
	try {
		beforeFinalConsentRead = () => { now += 101; };
		assert.equal(await consume(), false);
		assert.deepEqual(requestPaths, []);
		assert.deepEqual(lastOutcome(), { kind: 'release' });
		assert.equal(messages.at(-1)?.data.userId, user.user_id, 'a late release must identify the reserved row');
	} finally {
		Date.now = realNow;
	}
});

test('a failed final consent read releases the reservation without posting', async () => {
	beforeFinalConsentRead = () => { throw new Error('fixture storage read failed'); };
	assert.equal(await consume(), false);
	assert.deepEqual(requestPaths, []);
	assert.deepEqual(lastOutcome(), { kind: 'release' });
});

test('a new safelist entry discards the waiting row before dispatch', async () => {
	safelist = [user.user_id];
	assert.equal(await consume(), false);
	assert.deepEqual(messages.map(message => message.action), ['claim_user_from_queue', 'finish_queued_action']);
	assert.deepEqual(lastOutcome(), { kind: 'discard' });
	assert.deepEqual(requestPaths, []);
});

test('a transient claim error allows the next cycle to succeed', async () => {
	const recovered = claim;
	claim = new Error('worker temporarily unavailable');
	assert.equal(await consume(), false);
	assert.deepEqual(requestPaths, []);
	claim = recovered;
	assert.equal(await consume(), true);
});

test('an idle queue stops after an empty claim with no new entries', async () => {
	claim = { status: 'empty' };
	assert.equal(await consume(), false);
	assert.equal(stopped, 1);
});

test('an import notification received before an empty claim reply keeps the queue running', async () => {
	const imported = claim;
	claim = { status: 'empty' };
	beforeClaimReply = () => {
		claim = imported;
		onStorageChange({ MultiTabEvent: { newValue: { type: 'QueueReadyEvent' } } });
	};
	assert.equal(await consume(), false);
	assert.equal(stopped, 0);
	beforeClaimReply = () => {};
	assert.equal(await consume(), true);
});

for (const isMute of [true, false]) {
	test('a confirmed ' + (isMute ? 'mute' : 'block') + ' records the successful outcome in History', async () => {
		mute = isMute;
		assert.equal(await consume(), true);
		assert.deepEqual(requestPaths, [isMute ? '/i/api/1.1/mutes/users/create.json' : '/i/api/1.1/blocks/create.json']);
		assert.deepEqual(lastOutcome(), { kind: 'record', state: 0, action: isMute ? 'mute' : 'block' });
	});
}

for (const result of [{ errors: [{ message: 'fixture rejected' }] }, { id_str: 'other' }, {}]) {
	test('an unconfirmed 200 response retains the action for review', async () => {
		reply = Response.json(result);
		assert.equal(await consume(), false);
		assert.equal(requestPaths.length, 1);
		assert.deepEqual(lastOutcome(), { kind: 'hold' });
	});
}

for (const stage of ['before headers', 'while reading the body']) {
	test(`a connection loss ${stage} holds the row and schedules the rest of the queue`, async () => {
		const error = new TypeError('fixture connection was lost');
		reply = stage === 'before headers' ? error : new Response(new ReadableStream({
			start(controller) { controller.error(error); },
		}));
		const earliestRetry = Date.now() + 240_000;
		assert.equal(await consume(), false);
		assert.equal(requestPaths.length, 1);
		const outcome = lastOutcome();
		assert.equal(outcome.kind, 'hold');
		assert.ok(outcome.retryAt !== undefined && outcome.retryAt >= earliestRetry);
		assert.deepEqual(pauses, [outcome.retryAt]);
		assert.equal(stopped, 0);
	});
}

test('a request that never responds aborts and holds the row at the timeout', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let aborted = false;
	reply = signal => new Promise((_resolve, reject) => {
		assert.ok(signal);
		signal.addEventListener('abort', () => {
			aborted = true;
			reject(signal.reason);
		}, { once: true });
	});
	const pending = consume();
	await setImmediate();
	assert.equal(requestPaths.length, 1);
	t.mock.timers.tick(29_999);
	assert.equal(aborted, false);
	t.mock.timers.tick(1);
	assert.equal(aborted, true);
	assert.equal(await pending, false);
	const outcome = lastOutcome();
	assert.equal(outcome.kind, 'hold');
	assert.ok(outcome.retryAt);
	assert.deepEqual(pauses, [outcome.retryAt]);
});

for (const [name, originalMute, response] of [
	['Undo uses the original mute and a toast error cannot repeat the request', true, null],
	['Undo uses the original block and a toast error cannot repeat the request', false, null],
	['an X application error leaves History unchanged after Undo', true, { errors: [{ message: 'fixture error' }] }],
	['an Undo response for a different account leaves History unchanged', false, { id_str: 'another account' }],
] as const) test(name, async t => {
	const elements: Array<{ onclick?: () => void; remove: () => void }> = [];
	const container = { appendChild() {} };
	const getElementById = t.mock.method(Object.assign(document, { getElementById: () => container }), 'getElementById');
	Object.assign(document, { createElement: () => {
		const element = { append() {}, appendChild() {}, remove() {} };
		elements.push(element);
		return element;
	} });
	mute = originalMute;
	showBlockPopups = true;
	t.after(() => { showBlockPopups = false; });
	assert.equal(await consume(), true);
	const [undo, , , , close] = elements;
	assert.ok(undo.onclick && close.onclick);
	close.onclick();
	mute = !originalMute;
	reply = Response.json(response ?? { id_str: user.user_id });
	getElementById.mock.mockImplementation(() => { throw new Error('fixture toast rendering failed'); });
	undo.onclick();
	await setImmediate();
	const endpoint = originalMute ? '/i/api/1.1/mutes/users' : '/i/api/1.1/blocks';
	assert.deepEqual(requestPaths, [endpoint + '/create.json', endpoint + '/destroy.json']);
	assert.deepEqual(messages.filter(message => message.action === 'remove_user_from_history'), response ? [] : [
		{ action: 'remove_user_from_history', data: { user_id: user.user_id, action: originalMute ? 'mute' : 'block' } },
	]);
});

test('a 429 returns the row and defers the consumer until the persisted deadline', async () => {
	reply = new Response(null, { status: 429 });
	assert.equal(await consume(), false);
	const outcome = lastOutcome();
	assert.equal(outcome.kind, 'release');
	assert.deepEqual(pauses, [(outcome as { retryAt: number }).retryAt]);
});

for (const status of [401, 403]) {
	test(`HTTP ${status} clears tab headers, notifies other tabs, releases the row, and halts the consumer`, async () => {
		reply = new Response(null, { status });
		assert.equal(await consume(), false);
		assert.equal(requestPaths.length, 1);
		assert.deepEqual(lastOutcome(), { kind: 'release' });
		assert.ok(
			storageWrites.some(write => (write as { MultiTabEvent?: { type?: string } }).MultiTabEvent?.type === 'UserLogoutEvent'),
			'auth failure must broadcast UserLogoutEvent',
		);
		assert.ok(stopped >= 1, 'auth failure must stop the queue consumer');

		// Subsequent cycles must stay idle until fresh session headers arrive.
		messages.length = 0;
		assert.equal(await consume(), false);
		assert.deepEqual(messages, []);
		assert.equal(requestPaths.length, 1);
	});
}

test('a UserLogoutEvent from another tab clears local headers and prevents dispatch', async () => {
	onStorageChange({ MultiTabEvent: { newValue: { type: 'UserLogoutEvent' } } });
	await setImmediate();
	assert.equal(stopped, 1);
	assert.equal(await consume(), false);
	assert.deepEqual(messages, []);
	assert.deepEqual(requestPaths, []);
});

for (const status of [500, 503]) {
	test(`HTTP ${status} holds the row for review, reports an error, and stops the consumer`, async () => {
		reply = new Response('upstream failure', { status });
		assert.equal(await consume(), false);
		assert.equal(requestPaths.length, 1);
		assert.deepEqual(lastOutcome(), { kind: 'hold' });
		assert.ok(
			storageWrites.some(write => (write as { MultiTabEvent?: { type?: string } }).MultiTabEvent?.type === 'ErrorEvent'),
			'unexpected HTTP error must publish ErrorEvent',
		);
		assert.equal(stopped, 1);
	});
}

test('HTTP 404 records the account as gone without stopping the consumer', async () => {
	reply = new Response(null, { status: 404 });
	assert.equal(await consume(), false);
	assert.equal(requestPaths.length, 1);
	assert.deepEqual(lastOutcome(), { kind: 'record', state: 2 });
	assert.equal(stopped, 0);
});

test('consent withdrawal allows an in-flight request to finish while blocking new dispatch and post-reset writes', async () => {
	let resolveFetch!: (response: Response) => void;
	let requestSignal: RequestInit['signal'];
	reply = signal => new Promise<Response>(resolve => {
		requestSignal = signal;
		resolveFetch = resolve;
	});

	const pending = consume();
	await setImmediate();
	assert.equal(requestPaths.length, 1, 'request must already be in flight before withdrawal');
	assert.equal(requestSignal?.aborted, false);

	// Withdraw startup consent while the POST is still awaiting a response.
	allowed = false;
	onStorageChange({ startupConsentVersion: { newValue: 0 } });
	assert.equal(requestSignal?.aborted, false, 'withdrawal must allow an already-sent request to finish');
	assert.ok(stopped >= 1, 'withdrawal must stop the consumer');

	// No new dispatch may start while withdrawn.
	await assert.rejects(consume(), /startup consent required/);
	assert.equal(requestPaths.length, 1);

	// Even if consent is immediately re-accepted, the pre-withdrawal response must not write into the new session.
	allowed = true;
	onStorageChange({ startupConsentVersion: { newValue: 1 } });
	resolveFetch(Response.json({ id_str: user.user_id }));
	assert.equal(await pending, false);
	assert.deepEqual(
		messages.filter(message => message.action === 'finish_queued_action'),
		[],
		'a response from before withdrawal must not settle or repopulate History',
	);
});

test('a network failure on an in-flight request after consent withdrawal does not hold or schedule cooldown', async () => {
	let rejectFetch!: (error: Error) => void;
	reply = () => new Promise<Response>((_resolve, reject) => {
		rejectFetch = reject;
	});

	const pending = consume();
	await setImmediate();
	assert.equal(requestPaths.length, 1);

	allowed = false;
	onStorageChange({ startupConsentVersion: { newValue: 0 } });
	rejectFetch(new TypeError('connection dropped after withdrawal'));
	assert.equal(await pending, false);
	assert.deepEqual(
		messages.filter(message => message.action === 'finish_queued_action'),
		[],
		'a post-withdrawal network failure must not write a held row',
	);
	assert.deepEqual(pauses, []);
});
