// Parser for Make X Great Again's public v1 snapshots.
//
// MXGA is AGPL-3.0. BB-Plus does not bundle its code or data: this module only
// understands the documented JSON schema so a user can import a snapshot they
// downloaded themselves.
//
// blacklist/v1.json: { schema, generatedAt, count, list: [{ handle, x_user_id,
//   verdict_label, confidence, reasons, evidence_text, reporters, published_at }] }
// whitelist/v1.json: { schema, generatedAt, count, list: [{ handle, x_user_id,
//   last_scored }] }

export type MxgaKind = 'blacklist' | 'whitelist';

export interface MxgaEntry {
	handle: string;
	userId: string | null;
	verdict: string | null;
	confidence: number | null;
	reasons: string[];
	reporters: number | null;
	publishedAt: number | null;
}

export interface MxgaList {
	kind: MxgaKind;
	schema: number;
	generatedAt: number | null;
	entries: MxgaEntry[];
	withoutId: number;
}

function isObject(value: unknown): value is Record<string, any> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeHandle(value: unknown): string {
	if (typeof value !== 'string') {
		return '';
	}
	return value.trim().replace(/^@/, '').toLowerCase();
}

export function normalizeXUserId(value: unknown): string | null {
	if (typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value)) {
		return value;
	}
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
		return String(value);
	}
	return null;
}

function detectKind(list: Record<string, any>[]): MxgaKind {
	for (const entry of list) {
		if (typeof entry.verdict_label === 'string' || typeof entry.confidence === 'number') {
			return 'blacklist';
		}
		if (typeof entry.last_scored === 'number') {
			return 'whitelist';
		}
	}
	throw new Error('cannot tell whether this is an MXGA blacklist or whitelist');
}

function normalizeReasons(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.filter((reason): reason is string => typeof reason === 'string');
	}
	if (typeof value === 'string') {
		try {
			const parsed = JSON.parse(value);
			if (Array.isArray(parsed)) {
				return parsed.filter((reason): reason is string => typeof reason === 'string');
			}
		} catch {
			// The API has returned reasons as a JSON string; fall back to raw text.
		}
		return [value];
	}
	return [];
}

function toEntry(raw: Record<string, any>): MxgaEntry {
	return {
		handle: normalizeHandle(raw.handle),
		userId: normalizeXUserId(raw.x_user_id),
		verdict: typeof raw.verdict_label === 'string' ? raw.verdict_label : null,
		confidence: finiteNumber(raw.confidence),
		reasons: normalizeReasons(raw.reasons),
		reporters: finiteNumber(raw.reporters),
		publishedAt: finiteNumber(raw.published_at),
	};
}

export function parseMxgaList(input: unknown): MxgaList {
	if (!isObject(input)) {
		throw new Error('the MXGA snapshot must be a JSON object');
	}
	if (input.schema !== 1) {
		throw new Error(`unsupported MXGA schema: ${String(input.schema)}`);
	}
	if (!Array.isArray(input.list)) {
		throw new Error('the MXGA snapshot is missing its "list" array');
	}

	const rawEntries = input.list.filter(isObject);
	const kind = detectKind(rawEntries);

	const entries: MxgaEntry[] = [];
	let withoutId = 0;
	for (const raw of rawEntries) {
		const entry = toEntry(raw);
		if (!entry.handle) {
			continue;
		}
		if (!entry.userId) {
			withoutId++;
		}
		entries.push(entry);
	}

	return {
		kind,
		schema: 1,
		generatedAt: finiteNumber(input.generatedAt),
		entries,
		withoutId,
	};
}

// The public /v1/list and /v1/whitelist endpoints return a slightly different
// shape from the v1 snapshot: no schema/count, a latestAt timestamp, and
// reasons as a JSON-encoded string.
export function parseMxgaApiList(kind: MxgaKind, input: unknown): MxgaList {
	if (!isObject(input) || !Array.isArray(input.list)) {
		throw new Error('the MXGA API response is missing its "list" array');
	}

	const entries: MxgaEntry[] = [];
	let withoutId = 0;
	for (const raw of input.list.filter(isObject)) {
		const entry = toEntry(raw);
		if (!entry.handle) {
			continue;
		}
		if (!entry.userId) {
			withoutId++;
		}
		entries.push(entry);
	}

	return {
		kind,
		schema: 1,
		generatedAt: finiteNumber(input.latestAt),
		entries,
		withoutId,
	};
}

// Highest-confidence entries first, then most independently reported, then
// most recently published. Only entries with an X numeric ID can be queued,
// because the block endpoint keys on the ID and handles can change.
export function selectBlacklist(
	entries: MxgaEntry[],
	limit: number,
	safelisted: ReadonlySet<string>,
	unavailable: ReadonlySet<string>,
	queued: ReadonlySet<string>,
) {
	const candidates: (MxgaEntry & { userId: string })[] = [];
	const skipped = { duplicates: 0, safelisted: 0, unavailable: 0, queued: 0 };
	const seen = new Set<string>();
	const ranked = entries
		.filter((entry): entry is MxgaEntry & { userId: string } => entry.userId !== null)
		.sort(
			(a, b) =>
				(b.confidence ?? 0) - (a.confidence ?? 0) ||
				(b.reporters ?? 0) - (a.reporters ?? 0) ||
				(b.publishedAt ?? 0) - (a.publishedAt ?? 0),
		);
	for (const entry of ranked) {
		const id = entry.userId;
		if (seen.has(id)) {
			skipped.duplicates++;
			continue;
		}
		seen.add(id);
		if (safelisted.has(id)) {
			skipped.safelisted++;
		} else if (unavailable.has(id)) {
			skipped.unavailable++;
		} else if (queued.has(id)) {
			skipped.queued++;
		} else {
			candidates.push(entry);
		}
	}
	return { candidates: candidates.slice(0, Math.max(0, limit)), eligible: candidates.length, skipped };
}

const UnavailableWindowMs = 7 * 24 * 60 * 60 * 1000;

export function recentUnavailableIds(
	records: { user_id: unknown; time: Date | number | string; state: number }[],
	goneState: number,
	now = Date.now(),
): Set<string> {
	const ids = new Set<string>();
	for (const record of records) {
		if (record.state !== goneState) continue;
		const id = normalizeXUserId(record.user_id);
		const time = new Date(record.time).valueOf();
		if (id !== null && time <= now && time >= now - UnavailableWindowMs) {
			ids.add(id);
		}
	}
	return ids;
}

export function formatMxgaReason(entry: MxgaEntry): string {
	const parts = [entry.verdict ? `MXGA ${entry.verdict}` : 'MXGA listed'];
	if (entry.confidence !== null) {
		parts.push(`confidence ${entry.confidence}`);
	}
	if (entry.reasons.length > 0) {
		parts.push(entry.reasons.slice(0, 4).join('; '));
	}
	return parts.join(' — ').slice(0, 500);
}

export function mergeIds(existing: string[], incoming: string[]): string[] {
	return [...new Set([...existing, ...incoming])].sort();
}
