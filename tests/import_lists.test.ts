import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { mergeManualSafelist, serializeListChanges } from '../src/models/safelist.ts';

const hook = registerHooks({
	resolve(specifier, context, nextResolve) {
		return nextResolve(specifier === './mxga' ? './mxga.ts' : specifier, context);
	},
});
const { formatSafelistCsv, parseQueueImport, parseSafelist } = await import('../src/models/import_lists.ts');
hook.deregister();

test('imports numeric IDs from JSON, merges repeat IDs, and rejects a malformed batch', () => {
	assert.deepEqual(parseSafelist(
		'\uFEFF [{"id":42,"name":"alice"},{"user_id":"2058678312587993088"},{"id":"42"}]',
		'accounts.json',
	), [['42', 'alice'], ['2058678312587993088', null]]);
	assert.throws(() => parseSafelist('[{"id":"42"},{"id":"__proto__"}]', 'accounts.json'), /numeric X ID/);
	assert.throws(() => parseSafelist('[{"id":9007199254740993}]', 'accounts.json'), /numeric X ID/);
	assert.throws(() => parseSafelist('[{"id":"00042"}]', 'accounts.json'), /numeric X ID/);
	assert.throws(() => parseSafelist('{"id":"42"}', 'accounts.txt'), /JSON safelist must be an array/);
});

test('imports and round-trips quoted CSV with commas, doubled quotes, and line breaks', () => {
	const csv = '\uFEFFid,name\r\n42,"Alice, ""A""\r\nExample"\r\n43,\r\n44,this user\'s @ is not stored\r\n\r\n';
	const entries = [['42', 'Alice, "A"\r\nExample'], ['43', null], ['44', null]];
	assert.deepEqual(parseSafelist(csv, 'accounts.csv'), entries);
	assert.deepEqual(parseSafelist(formatSafelistCsv(Object.fromEntries(entries)), 'export.csv'), entries);
	assert.throws(() => parseSafelist('id,name\n42,"unfinished', 'accounts.csv'), /Invalid CSV quoting/);
	assert.throws(() => parseSafelist('id,name\n42,one,two', 'accounts.csv'), /wrong number of fields/);
	assert.deepEqual(parseSafelist('id,name\n42,', 'accounts.csv'), [['42', null]]);
	assert.deepEqual(parseSafelist(formatSafelistCsv({ '42': 123 }), 'export.csv'), [['42', null]]);
});

test('validates an entire Queue file and copies only fields accepted by the importer', () => {
	const user = { user_id: '2058678312587993088', user: { name: 'Alice', screen_name: 'alice' }, reason: -1, external_reason: 'MXGA spam' };
	assert.deepEqual(parseQueueImport('\uFEFF' + JSON.stringify([{ ...user, delivery: 'sending', queue: -1 }])), [user]);
	assert.throws(() => parseQueueImport('{}'), /JSON array/);
	assert.throws(() => parseQueueImport('['), SyntaxError);
	assert.throws(() => parseQueueImport(JSON.stringify([user, { ...user, user_id: 'invalid' }])), /numeric X ID/);
	assert.throws(() => parseQueueImport(JSON.stringify([{ ...user, user_id: '00042' }])), /numeric X ID/);
	assert.throws(() => parseQueueImport(JSON.stringify([{ ...user, reason: '1' }])), /invalid name, screen name or reason/);
	assert.throws(() => parseQueueImport(JSON.stringify([{ ...user, external_reason: {} }])), /invalid name, screen name or reason/);
	assert.deepEqual(parseQueueImport(JSON.stringify([{ ...user, user: { ...user.user, extra: 'discard' } }])), [user]);
});

test('overlapping safelist writes retain both additions and a rejected write does not stop the next write', async () => {
	let stored: Record<string, string | null> = { '42': 'alice' };
	const update = serializeListChanges(async (entries: [string, string | null][] | null) => {
		const current = stored;
		await new Promise(resolve => setImmediate(resolve));
		if (entries === null) throw new Error('Storage quota exceeded');
		stored = mergeManualSafelist(current, entries);
	});

	const first = update([['42', null], ['43', 'bob']]);
	const rejected = assert.rejects(update(null), /Storage quota exceeded/);
	const last = update([['44', 'charlie']]);
	await Promise.all([first, rejected, last]);
	assert.deepEqual(stored, { '42': 'alice', '43': 'bob', '44': 'charlie' });
	await update([['42', 'renamed']]);
	assert.equal(stored['42'], 'renamed');
});
