import type { SafelistEntry } from './import_lists.js';

export type SafelistChange =
	| { kind: 'manual-add'; entries: SafelistEntry[] }
	| { kind: 'manual-clear' }
	| { kind: 'mxga-add'; ids: string[] }
	| { kind: 'mxga-clear' };

export function mergeManualSafelist(
	existing: Record<string, string | null>,
	entries: SafelistEntry[],
): Record<string, string | null> {
	const updated = { ...existing };
	for (const [id, name] of entries) {
		updated[id] = name ?? updated[id] ?? null;
	}
	return updated;
}

export function serializeListChanges<T, R>(write: (change: T) => Promise<R>) {
	let pending: Promise<unknown> = Promise.resolve();
	return (change: T): Promise<R> => {
		const result = pending.then(() => write(change));
		pending = result.catch(() => undefined);
		return result;
	};
}
