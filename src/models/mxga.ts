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

export function normalizeHandle(value: unknown): string {
	if (typeof value !== 'string') {
		return '';
	}
	return value.trim().replace(/^@/, '').toLowerCase();
}

export function normalizeXUserId(value: unknown): string | null {
	if (typeof value === 'string' && /^[1-9]\d{0,24}$/.test(value)) {
		return value;
	}
	if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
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

export interface MxgaHandleConflict {
	handle: string;
	userIds: string[];
}

export interface BlacklistSelection {
	candidates: (MxgaEntry & { userId: string })[];
	eligible: number;
	skipped: {
		duplicates: number;
		safelisted: number;
		unavailable: number;
		queued: number;
		alreadyHandled: number;
		conflictingHandles: number;
	};
	conflicts: MxgaHandleConflict[];
}

export function detectHandleConflicts(
	items: ReadonlyArray<{ userId: string; handle: string }>,
	existingHandles: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
	scopeToItems = false,
): { conflictingHandles: Set<string>; conflicts: MxgaHandleConflict[] } {
	const handleToIds = new Map<string, Set<string>>();
	const seenInItems = new Set<string>();
	for (const [handle, ids] of existingHandles) {
		const normalized = normalizeHandle(handle);
		if (!normalized) continue;
		let set = handleToIds.get(normalized);
		if (!set) {
			set = new Set<string>();
			handleToIds.set(normalized, set);
		}
		for (const id of ids) set.add(id);
	}
	for (const item of items) {
		const normalized = normalizeHandle(item.handle);
		if (!normalized) continue;
		seenInItems.add(normalized);
		let set = handleToIds.get(normalized);
		if (!set) {
			set = new Set<string>();
			handleToIds.set(normalized, set);
		}
		set.add(item.userId);
	}
	const conflictingHandles = new Set<string>();
	const conflicts: MxgaHandleConflict[] = [];
	for (const [handle, ids] of handleToIds) {
		if (ids.size > 1 && (!scopeToItems || seenInItems.has(handle))) {
			conflictingHandles.add(handle);
			conflicts.push({ handle, userIds: [...ids].sort() });
		}
	}
	conflicts.sort((a, b) => a.handle.localeCompare(b.handle));
	return { conflictingHandles, conflicts };
}

export function rankMxgaEntries(entries: MxgaEntry[]): (MxgaEntry & { userId: string })[] {
	return entries
		.filter((entry): entry is MxgaEntry & { userId: string } => entry.userId !== null)
		.sort(
			(a, b) =>
				(b.confidence ?? 0) - (a.confidence ?? 0) ||
				(b.reporters ?? 0) - (a.reporters ?? 0) ||
				(b.publishedAt ?? 0) - (a.publishedAt ?? 0),
		);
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
	alreadyHandled: ReadonlySet<string> = new Set(),
	queuedHandles: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): BlacklistSelection {
	const candidates: (MxgaEntry & { userId: string })[] = [];
	const skipped = {
		duplicates: 0,
		safelisted: 0,
		unavailable: 0,
		queued: 0,
		alreadyHandled: 0,
		conflictingHandles: 0,
	};
	const seen = new Set<string>();
	const ranked = rankMxgaEntries(entries);
	const { conflictingHandles, conflicts } = detectHandleConflicts(ranked, queuedHandles, true);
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
		} else if (alreadyHandled.has(id)) {
			skipped.alreadyHandled++;
		} else if (queued.has(id)) {
			skipped.queued++;
		} else if (conflictingHandles.has(entry.handle)) {
			skipped.conflictingHandles++;
		} else {
			candidates.push(entry);
		}
	}
	return {
		candidates: candidates.slice(0, Math.max(0, limit)),
		eligible: candidates.length,
		skipped,
		conflicts,
	};
}

export function alreadyHandledIds(
	records: ReadonlyArray<{ user_id: unknown; time: Date | number | string; state: number; action?: HistoryAction }>,
	targetAction: HistoryAction,
	blockedState: number,
	unblockedState: number,
): Set<string> {
	const latest = new Map<string, { time: number; state: number; action?: HistoryAction }>();
	for (const record of records) {
		const id = normalizeXUserId(record.user_id);
		if (id === null) continue;
		const time = new Date(record.time).valueOf();
		const validTime = Number.isFinite(time) ? time : -Infinity;
		const prior = latest.get(id);
		if (
			!prior ||
			validTime > prior.time ||
			(validTime === prior.time && record.state === unblockedState && prior.state !== unblockedState)
		) {
			latest.set(id, { time: validTime, state: record.state, action: record.action });
		}
	}
	const ids = new Set<string>();
	for (const [id, entry] of latest) {
		if (entry.state === blockedState && entry.action === targetAction) {
			ids.add(id);
		}
	}
	return ids;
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
