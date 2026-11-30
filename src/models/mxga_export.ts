// Builds an MXGA backup file (format "mxga-backup", version 1) from BB-Plus
// block history. MXGA imports data.hidden as locally hidden accounts.
//
// BB-Plus blocks blue-check accounts, promoters, and similar; it does not
// certify spam. Therefore a record only carries an MXGA verdict when the block
// originally came FROM an imported MXGA blacklist entry. Otherwise the reason
// text is preserved and the verdict is omitted.
//
// MXGA is AGPL-3.0; this is an independent writer for its documented backup
// format and uses no MXGA code.

export type MxgaLabel = 'spam' | 'porn_bot' | 'likely_spam' | 'uncertain' | 'legit';

export interface BlockRecordLike {
	user_id: string;
	user: { name: string; screen_name: string };
	reason: number;
	external_reason?: string;
	time?: Date | number | string;
}

export interface MxgaRecord {
	id: string;
	handle: string;
	displayName?: string;
	verdict?: { label: MxgaLabel; confidence: number; reasons: string[] };
	reason: string;
	source: 'manual' | 'auto' | 'block_all' | 'list_hit' | 'cache_hit';
	ts: number;
}

export interface MxgaBackup {
	format: 'mxga-backup';
	version: 1;
	exportedAt: string;
	extensionVersion: string;
	data: {
		hidden: {
			ids: string[];
			records: MxgaRecord[];
		};
	};
}

export interface BuildOptions {
	extensionVersion: string;
	reasonText: (record: BlockRecordLike) => string;
	now?: Date;
}

const MXGA_LABELS = new Set<MxgaLabel>([
	'spam',
	'porn_bot',
	'likely_spam',
	'uncertain',
	'legit',
]);
const ID_RE = /^\d{1,32}$/;
const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

function parseVerdict(externalReason?: string): MxgaRecord['verdict'] | null {
	if (!externalReason?.startsWith('MXGA ')) {
		return null;
	}
	const match = /^MXGA ([a-z_]+)(?: — confidence ([0-9.]+))?/.exec(externalReason);
	if (!match) {
		return null;
	}
	const label = match[1] as MxgaLabel;
	if (!MXGA_LABELS.has(label)) {
		return null;
	}
	return {
		label,
		confidence: match[2] ? Number(match[2]) : 0,
		reasons: [externalReason.slice(0, 300)],
	};
}

function timestamp(value: BlockRecordLike['time'], fallback: Date): number {
	const parsed =
		value instanceof Date
			? value.valueOf()
			: typeof value === 'number'
				? value
				: typeof value === 'string'
					? Date.parse(value)
					: Number.NaN;
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback.valueOf();
}

export function buildMxgaBackup(records: BlockRecordLike[], options: BuildOptions): MxgaBackup {
	const now = options.now ?? new Date();
	const seen = new Set<string>();
	const output: MxgaRecord[] = [];

	for (const record of records) {
		const id = String(record.user_id ?? '');
		if (!ID_RE.test(id) || seen.has(id)) {
			continue;
		}
		const handle = String(record.user?.screen_name ?? '');
		if (!HANDLE_RE.test(handle)) {
			continue;
		}

		seen.add(id);
		const verdict = parseVerdict(record.external_reason);
		const reason = options.reasonText(record).slice(0, 200);

		output.push({
			id,
			handle,
			...(record.user?.name
				? { displayName: String(record.user.name).slice(0, 80) }
				: {}),
			...(verdict ? { verdict } : {}),
			reason,
			source: record.external_reason?.startsWith('MXGA ') ? 'list_hit' : 'auto',
			ts: timestamp(record.time, now),
		});
	}

	return {
		format: 'mxga-backup',
		version: 1,
		exportedAt: now.toISOString(),
		extensionVersion: options.extensionVersion,
		data: {
			hidden: {
				ids: output.map(record => record.id),
				records: output,
			},
		},
	};
}
