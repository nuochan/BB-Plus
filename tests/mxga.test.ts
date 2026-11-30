import test from 'node:test';
import assert from 'node:assert/strict';

import {
	formatMxgaReason,
	mergeIds,
	parseMxgaApiList,
	parseMxgaList,
	prioritizeBlacklist,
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
	const selected = prioritizeBlacklist(parsed.entries, 10);

	assert.deepEqual(
		selected.map(entry => entry.handle),
		['hardway14309', 'lowerconfidence'],
	);
});

test('respects the import limit', () => {
	const parsed = parseMxgaList(blacklist);
	assert.equal(prioritizeBlacklist(parsed.entries, 1).length, 1);
	assert.equal(prioritizeBlacklist(parsed.entries, 0).length, 0);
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
