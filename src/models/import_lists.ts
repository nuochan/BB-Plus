import { normalizeXUserId } from './mxga';

export type SafelistEntry = [id: string, name: string | null];

function asObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('Expected an account object.');
	}
	return value as Record<string, unknown>;
}

function readId(value: unknown): string {
	const id = normalizeXUserId(typeof value === 'string' ? value.trim() : value);
	if (id === null) throw new Error('Each account must have a valid numeric X ID.');
	return id;
}

function readCsvRows(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	// Match one complete field and its separator. The sticky flag makes malformed
	// quotes or garbage after a closing quote an error instead of skipping text.
	const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))([,\r\n]|$)/y;
	while (field.lastIndex < text.length) {
		const match = field.exec(text);
		if (!match) throw new Error('Invalid CSV quoting.');
		row.push(match[1]?.replace(/""/g, '"') ?? match[2]);
		if (match[3] === ',') {
			if (field.lastIndex === text.length) row.push('');
			continue;
		}
		if (match[3] === '\r' && text[field.lastIndex] === '\n') field.lastIndex++;
		if (row.some(value => value.trim() !== '')) rows.push(row);
		row = [];
	}
	if (row.some(value => value.trim() !== '')) rows.push(row);
	return rows;
}

export function parseSafelist(text: string, filename: string): SafelistEntry[] {
	const payload = text.trimStart();
	let accounts: unknown[];
	const json = /\.json$/i.test(filename) || /^[\[{]/.test(payload);
	if (json) {
		const input: unknown = JSON.parse(payload);
		if (!Array.isArray(input)) throw new Error('The JSON safelist must be an array.');
		accounts = input;
	} else {
		const [header = [], ...rows] = readCsvRows(payload);
		const headers = header.map(value => value.trim());
		if (!headers.includes('user_id') && !headers.includes('id')) {
			throw new Error('The CSV safelist needs a user_id or id column.');
		}
		accounts = rows.map(row => {
			if (row.length !== headers.length) throw new Error('A CSV row has the wrong number of fields.');
			return Object.fromEntries(headers.map((key, index) => [key, row[index].trim()]));
		});
	}

	const entries = new Map<string, string | null>();
	for (const account of accounts) {
		const row = asObject(account);
		const id = readId(row.user_id === '' ? row.id : row.user_id ?? row.id);
		const name = row.screen_name ?? row.name ?? null;
		if (name !== null && typeof name !== 'string') throw new Error('An account name must be text.');
		const cleaned = name?.trim();
		const missing = !cleaned || (!json && cleaned === "this user's @ is not stored");
		entries.set(id, missing ? entries.get(id) ?? null : cleaned);
	}
	return [...entries];
}

export function formatSafelistCsv(entries: Record<string, unknown>): string {
	const rows = Object.entries(entries).map(([id, name]) => {
		const value = typeof name === 'string' ? name : '';
		return `${id},"${value.replace(/"/g, '""')}"`;
	});
	return ['user_id,screen_name', ...rows].join('\n');
}

export function parseQueueImport(text: string): BlockUser[] {
	return validateQueueAccounts(JSON.parse(text.trimStart()));
}

export function validateQueueAccounts(input: unknown): BlockUser[] {
	if (!Array.isArray(input)) throw new Error('The Queue file must be a JSON array.');
	return input.map(value => {
		const row = asObject(value);
		const user_id = readId(row.user_id);
		const { name, screen_name } = asObject(row.user);
		const { reason, external_reason } = row;
		if (typeof name !== 'string' || typeof screen_name !== 'string' ||
			typeof reason !== 'number' || !Number.isSafeInteger(reason) ||
			(external_reason !== undefined && typeof external_reason !== 'string')) {
			throw new Error('A Queue account has an invalid name, screen name or reason.');
		}
		return { user_id, user: { name, screen_name }, reason, external_reason };
	});
}

export interface QueueImportResult {
	added: number;
	safelisted: number;
	unavailable: number;
	duplicates: number;
	queued: number;
	alreadyHandled: number;
	conflictingHandles: number;
	conflicts: Array<{ handle: string; userIds: string[] }>;
}
