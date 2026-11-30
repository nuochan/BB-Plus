import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMxgaBackup } from '../src/models/mxga_export.ts';
import type { BlockRecordLike } from '../src/models/mxga_export.ts';

const now = new Date('2026-11-30T12:00:00Z');
const reasonText = (record: BlockRecordLike) =>
	record.external_reason ?? `BB-Plus reason ${record.reason}`;

test('builds an MXGA backup with hidden ids and records', () => {
	const backup = buildMxgaBackup(
		[
			{
				user_id: '12345',
				user: { name: 'Blue Person', screen_name: 'blueperson' },
				reason: 0,
				time: new Date('2026-11-01T10:00:00Z'),
			},
			{
				user_id: '67890',
				user: { name: 'MXGA Spam', screen_name: 'mxgaspam' },
				reason: -1,
				external_reason: 'MXGA porn_bot — confidence 0.97 — bulk replies',
				time: new Date('2026-11-02T10:00:00Z'),
			},
		],
		{ extensionVersion: '0.1.0', reasonText, now },
	);

	assert.equal(backup.format, 'mxga-backup');
	assert.equal(backup.version, 1);
	assert.equal(backup.exportedAt, now.toISOString());
	assert.equal(backup.extensionVersion, '0.1.0');
	assert.deepEqual(backup.data.hidden.ids, ['12345', '67890']);

	const [blue, spam] = backup.data.hidden.records;
	assert.equal(blue.id, '12345');
	assert.equal(blue.handle, 'blueperson');
	assert.equal(blue.verdict, undefined);
	assert.equal(blue.reason, 'BB-Plus reason 0');
	assert.equal(blue.source, 'auto');
	assert.equal(blue.ts, new Date('2026-11-01T10:00:00Z').valueOf());

	assert.equal(spam.id, '67890');
	assert.equal(spam.source, 'list_hit');
	assert.deepEqual(spam.verdict, {
		label: 'porn_bot',
		confidence: 0.97,
		reasons: ['MXGA porn_bot — confidence 0.97 — bulk replies'],
	});
});

test('skips records without a usable numeric id or handle', () => {
	const backup = buildMxgaBackup(
		[
			{
				user_id: 'not-an-id',
				user: { name: 'A', screen_name: 'validhandle' },
				reason: 0,
			},
			{
				user_id: '111',
				user: { name: 'B', screen_name: 'bad handle!' },
				reason: 0,
			},
			{
				user_id: '222',
				user: { name: 'C', screen_name: 'ok' },
				reason: 0,
			},
		],
		{ extensionVersion: '0.1.0', reasonText, now },
	);

	assert.deepEqual(backup.data.hidden.ids, ['222']);
});

test('deduplicates by id', () => {
	const backup = buildMxgaBackup(
		[
			{ user_id: '1', user: { name: 'A', screen_name: 'a' }, reason: 0 },
			{ user_id: '1', user: { name: 'B', screen_name: 'b' }, reason: 0 },
		],
		{ extensionVersion: '0.1.0', reasonText, now },
	);

	assert.equal(backup.data.hidden.records.length, 1);
	assert.equal(backup.data.hidden.records[0].handle, 'a');
});

test('falls back to the export time when a record has no usable time', () => {
	const backup = buildMxgaBackup(
		[{ user_id: '1', user: { name: 'A', screen_name: 'a' }, reason: 0 }],
		{ extensionVersion: '0.1.0', reasonText, now },
	);

	assert.equal(backup.data.hidden.records[0].ts, now.valueOf());
});

test('does not invent a verdict for a non-MXGA block', () => {
	const backup = buildMxgaBackup(
		[
			{
				user_id: '1',
				user: { name: 'A', screen_name: 'a' },
				reason: 5,
				external_reason: 'some external integration',
			},
		],
		{ extensionVersion: '0.1.0', reasonText, now },
	);

	assert.equal(backup.data.hidden.records[0].verdict, undefined);
	assert.equal(backup.data.hidden.records[0].source, 'auto');
});
