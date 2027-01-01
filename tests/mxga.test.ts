import test from 'node:test';
import assert from 'node:assert/strict';

import {
	alreadyHandledIds,
	detectHandleConflicts,
	formatMxgaReason,
	mergeIds,
	normalizeHandle,
	normalizeXUserId,
	parseMxgaApiList,
	parseMxgaList,
	recentUnavailableIds,
	selectBlacklist,
} from '../src/models/mxga.ts';

const blacklist = {
	schema: 1,
	generatedAt: 1779687500000,
	count: 3,
	list: [
		{
			handle: 'Hardway14309',
			x_user_id: '2058678312587993088',
			verdict_label: 'porn_bot',
			confidence: 0.97,
			reasons: ['short reply template', 'no original posts'],
			evidence_text: 'real meet nearby',
			reporters: 4,
			published_at: 1779681234000,
		},
		{
			handle: '@lowerconfidence',
			x_user_id: '100',
			verdict_label: 'spam',
			confidence: 0.51,
			reasons: [],
			evidence_text: null,
			reporters: 0,
			published_at: 1779681235000,
		},
		{
			handle: 'noid',
			x_user_id: null,
			verdict_label: 'spam',
			confidence: 0.8,
			reasons: ['bulk replies'],
			evidence_text: null,
			reporters: 1,
			published_at: 1779681236000,
		},
	],
};

const whitelist = {
	schema: 1,
	generatedAt: 1779687500000,
	count: 2,
	list: [
		{ handle: 'hylarucoder', x_user_id: '1725593465', last_scored: 1779677512030 },
		{ handle: 'someone', x_user_id: null, last_scored: 1779677512031 },
	],
};

test('parses an MXGA blacklist snapshot', () => {
	const parsed = parseMxgaList(blacklist);

	assert.equal(parsed.kind, 'blacklist');
	assert.equal(parsed.schema, 1);
	assert.equal(parsed.generatedAt, 1779687500000);
	assert.equal(parsed.entries.length, 3);
	assert.equal(parsed.withoutId, 1);

	const first = parsed.entries[0];
	assert.equal(first.handle, 'hardway14309');
	assert.equal(first.userId, '2058678312587993088');
	assert.equal(first.verdict, 'porn_bot');
	assert.equal(first.confidence, 0.97);
	assert.deepEqual(first.reasons, ['short reply template', 'no original posts']);
	assert.equal(first.reporters, 4);
});

test('parses an MXGA whitelist snapshot', () => {
	const parsed = parseMxgaList(whitelist);

	assert.equal(parsed.kind, 'whitelist');
	assert.equal(parsed.entries.length, 2);
	assert.equal(parsed.entries[0].userId, '1725593465');
	assert.equal(parsed.entries[1].userId, null);
	assert.equal(parsed.withoutId, 1);
});

test('rejects unknown schemas and malformed snapshots', () => {
	assert.throws(() => parseMxgaList({ schema: 2, list: [] }), /unsupported MXGA schema/);
	assert.throws(() => parseMxgaList({ schema: 1 }), /missing its "list"/);
	assert.throws(() => parseMxgaList([]), /must be a JSON object/);
	assert.throws(() => parseMxgaList({ schema: 1, list: [] }), /cannot tell/);
});

test('prioritises by confidence, reporters, then recency and drops missing ids', () => {
	const parsed = parseMxgaList(blacklist);
	const { candidates: selected } = selectBlacklist(parsed.entries, 10, new Set(), new Set(), new Set());

	assert.deepEqual(
		selected.map(entry => entry.handle),
		['hardway14309', 'lowerconfidence'],
	);
});

test('respects the import limit', () => {
	const parsed = parseMxgaList(blacklist);
	assert.equal(selectBlacklist(parsed.entries, 1, new Set(), new Set(), new Set()).candidates.length, 1);
	assert.equal(selectBlacklist(parsed.entries, 0, new Set(), new Set(), new Set()).candidates.length, 0);
});

test('fetched lists and snapshots fill the limit after excluding protected and duplicate IDs', () => {
	const list = [
		{ handle: 'manual', x_user_id: '1', confidence: 1 },
		{ handle: 'imported', x_user_id: '2', confidence: 0.99 },
		{ handle: 'gone', x_user_id: '3', confidence: 0.98 },
		{ handle: 'duplicate', x_user_id: '4', confidence: 0.3 },
		{ handle: 'first', x_user_id: '4', confidence: 0.95 },
		{ handle: 'queued', x_user_id: '6', confidence: 0.96 },
		{ handle: 'noid', x_user_id: null, confidence: 0.94 },
		{ handle: 'padded', x_user_id: '0001', confidence: 0.93 },
		{ handle: 'second', x_user_id: '5', confidence: 0.9 },
	];
	for (const source of [parseMxgaApiList('blacklist', { list }), parseMxgaList({ schema: 1, list })]) {
		const queued = new Set(['6']);
		const selection = selectBlacklist(source.entries, 2, new Set(['1', '2']), new Set(['3']), queued);
		assert.deepEqual(selection.candidates.map(entry => entry.handle), ['first', 'second']);
		assert.equal(selection.eligible, 2);
		assert.equal(selectBlacklist(source.entries, 1, new Set(['1', '2']), new Set(['3']), queued).eligible, 2);
		assert.deepEqual(selection.skipped, {
			duplicates: 1,
			safelisted: 2,
			unavailable: 1,
			queued: 1,
			alreadyHandled: 0,
			conflictingHandles: 0,
		});
		assert.deepEqual(selection.conflicts, []);
		assert.equal(source.withoutId, 2);
	}
});

test('recognises recent unavailable results across legacy IDs and timestamp formats', () => {
	const now = Date.UTC(2026, 11, 3);
	const deadline = now - 7 * 86400000;
	const gone = 2;
	const ids = recentUnavailableIds([
		{ user_id: 1, time: deadline, state: gone },
		{ user_id: '2058678312587993088', time: new Date(now), state: gone },
		{ user_id: '3', time: new Date(now - 1).toISOString(), state: gone },
		{ user_id: '4', time: deadline - 1, state: gone },
		{ user_id: '5', time: now, state: 0 },
		{ user_id: '6', time: 'invalid', state: gone },
		{ user_id: '7', time: now + 1, state: gone },
		{ user_id: Number.MAX_SAFE_INTEGER + 1, time: now, state: gone },
	], gone, now);
	assert.deepEqual([...ids], ['1', '2058678312587993088', '3']);
});

test('formats a reason line without losing the verdict', () => {
	const parsed = parseMxgaList(blacklist);
	const reason = formatMxgaReason(parsed.entries[0]);
	assert.match(reason, /MXGA porn_bot/);
	assert.match(reason, /confidence 0\.97/);
	assert.match(reason, /short reply template/);
});

test('merges and sorts safelist ids without duplicates', () => {
	assert.deepEqual(mergeIds(['3', '1'], ['2', '1']), ['1', '2', '3']);
	assert.deepEqual(mergeIds([], []), []);
});

const apiBlacklist = {
	list: [
		{
			x_user_id: '827658296458833920',
			handle: 'ApiSpam',
			display_name: 'Binance',
			verdict_label: 'spam',
			confidence: 1,
			category: 'crypto',
			reasons: '["matched keyword rule \\"返佣\\" on display_name"]',
			evidence_text: 'evidence',
			published_at: 1796028644032,
			reporters: 0,
		},
	],
	nextBefore: 1796028644032,
	latestAt: 1796028644032,
};

test('parses the live MXGA blacklist API shape', () => {
	const parsed = parseMxgaApiList('blacklist', apiBlacklist);

	assert.equal(parsed.kind, 'blacklist');
	assert.equal(parsed.generatedAt, 1796028644032);
	assert.equal(parsed.entries.length, 1);
	assert.equal(parsed.entries[0].handle, 'apispam');
	assert.equal(parsed.entries[0].userId, '827658296458833920');
	assert.equal(parsed.entries[0].verdict, 'spam');
	assert.equal(parsed.entries[0].confidence, 1);
	assert.deepEqual(parsed.entries[0].reasons, ['matched keyword rule "返佣" on display_name']);
});

test('parses the live MXGA whitelist API shape', () => {
	const parsed = parseMxgaApiList('whitelist', {
		list: [{ x_user_id: '2', handle: 'SafeHandle', last_scored: 1779713805181 }],
		latestAt: 1779713805181,
		count: 1,
	});

	assert.equal(parsed.kind, 'whitelist');
	assert.equal(parsed.generatedAt, 1779713805181);
	assert.equal(parsed.entries[0].handle, 'safehandle');
	assert.equal(parsed.entries[0].userId, '2');
});

test('rejects a malformed API response', () => {
	assert.throws(() => parseMxgaApiList('blacklist', {}), /missing its "list"/);
	assert.throws(() => parseMxgaApiList('whitelist', []), /missing its "list"/);
});

test('normalizeXUserId enforces canonical positive numeric IDs without leading zeros', () => {
	assert.equal(normalizeXUserId('1'), '1');
	assert.equal(normalizeXUserId('2058678312587993088'), '2058678312587993088');
	assert.equal(normalizeXUserId(42), '42');
	assert.equal(normalizeXUserId('0'), null);
	assert.equal(normalizeXUserId(0), null);
	assert.equal(normalizeXUserId('00042'), null);
	assert.equal(normalizeXUserId(-1), null);
	assert.equal(normalizeXUserId('1'.repeat(26)), null);
	assert.equal(normalizeXUserId('1'.repeat(25)), '1'.repeat(25));
	assert.equal(normalizeHandle(' @MixedCase '), 'mixedcase');
});

test('selectBlacklist deduplicates same ID across handle capitalization and excludes distinct IDs sharing a handle', () => {
	const parsed = parseMxgaList({
		schema: 1,
		list: [
			{ handle: 'SameIdUpper', x_user_id: '10', confidence: 0.99 },
			{ handle: '@sameidupper', x_user_id: '10', confidence: 0.5 },
			{ handle: 'ConflictHandle', x_user_id: '20', confidence: 0.95 },
			{ handle: '@conflicthandle', x_user_id: '21', confidence: 0.94 },
			{ handle: 'QueueCollision', x_user_id: '31', confidence: 0.93 },
			{ handle: 'AlreadyMuted', x_user_id: '40', confidence: 0.92 },
			{ handle: 'CleanCandidate', x_user_id: '50', confidence: 0.91 },
		],
	});
	const queuedHandles = new Map<string, ReadonlySet<string>>([
		['queuecollision', new Set(['30'])],
		['unrelatedqueued', new Set(['90', '91'])],
	]);
	const selection = selectBlacklist(
		parsed.entries,
		10,
		new Set(),
		new Set(),
		new Set(['30']),
		new Set(['40']),
		queuedHandles,
	);
	assert.deepEqual(selection.candidates.map(entry => entry.userId), ['10', '50']);
	assert.equal(selection.eligible, 2);
	assert.deepEqual(selection.skipped, {
		duplicates: 1,
		safelisted: 0,
		unavailable: 0,
		queued: 0,
		alreadyHandled: 1,
		conflictingHandles: 3,
	});
	assert.deepEqual(selection.conflicts, [
		{ handle: 'conflicthandle', userIds: ['20', '21'] },
		{ handle: 'queuecollision', userIds: ['30', '31'] },
	]);
});

test('alreadyHandledIds matches only latest same-action blocked rows and preserves legacy, other-action, and undone rows', () => {
	const blocked = 0;
	const unblocked = 1;
	const gone = 2;
	const records = [
		{ user_id: '100', state: blocked, action: 'mute' as const, time: 1000 },
		{ user_id: '101', state: blocked, action: 'block' as const, time: 1000 },
		{ user_id: '102', state: blocked, time: 1000 },
		{ user_id: '103', state: unblocked, action: 'mute' as const, time: 2000 },
		{ user_id: 104, state: blocked, action: 'mute' as const, time: 1000 },
		{ user_id: '104', state: unblocked, action: 'mute' as const, time: 1000 },
		{ user_id: 105, state: blocked, action: 'mute' as const, time: 1000 },
		{ user_id: '105', state: blocked, action: 'mute' as const, time: 2000 },
		{ user_id: '106', state: gone, time: 2000 },
	];
	assert.deepEqual([...alreadyHandledIds(records, 'mute', blocked, unblocked)].sort(), ['100', '105']);
	assert.deepEqual([...alreadyHandledIds(records, 'block', blocked, unblocked)].sort(), ['101']);
});

test('detectHandleConflicts never merges distinct numeric IDs', () => {
	const { conflictingHandles, conflicts } = detectHandleConflicts([
		{ userId: '1', handle: 'Alpha' },
		{ userId: '2', handle: '@alpha' },
		{ userId: '3', handle: 'beta' },
		{ userId: '3', handle: 'BETA' },
	]);
	assert.deepEqual([...conflictingHandles], ['alpha']);
	assert.deepEqual(conflicts, [{ handle: 'alpha', userIds: ['1', '2'] }]);
});
