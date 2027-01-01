import { BlockPacing, DefaultPacing } from './pacing';

export const UnsafePacingKey = 'unsafePacing';
export const UnsafePacingWarningVersion = 1;
export const UnsafePacingThreshold = 100;

export type UnsafeDisableReason =
	| 'threshold'
	| 'rate'
	| 'auth'
	| 'transport'
	| 'manual'
	| 'error';

const ValidDisableReasons = new Set<UnsafeDisableReason>([
	'threshold',
	'rate',
	'auth',
	'transport',
	'manual',
	'error',
]);

export interface UnsafePacingState {
	enabled: boolean;
	action: HistoryAction;
	acknowledgedVersion: number;
	session: string;
	revision: number;
	lastAutoDisabledReason?: UnsafeDisableReason;
}

export interface UnsafePacingContext {
	consentValid: boolean;
	resetPending: boolean;
	activeSession: string | null;
	minAuthorizedRevision: number;
}

export function normalizeUnsafePacing(value: unknown): UnsafePacingState | null {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return null;
	}
	const raw = value as Record<string, unknown>;
	if (
		typeof raw.enabled !== 'boolean' ||
		(raw.action !== 'mute' && raw.action !== 'block') ||
		typeof raw.acknowledgedVersion !== 'number' ||
		!Number.isSafeInteger(raw.acknowledgedVersion) ||
		raw.acknowledgedVersion < 0 ||
		typeof raw.session !== 'string' ||
		!raw.session ||
		typeof raw.revision !== 'number' ||
		!Number.isSafeInteger(raw.revision) ||
		raw.revision < 0
	) {
		return null;
	}
	const reason = raw.lastAutoDisabledReason;
	if (
		reason !== undefined &&
		(typeof reason !== 'string' || !ValidDisableReasons.has(reason as UnsafeDisableReason))
	) {
		return null;
	}
	return {
		enabled: raw.enabled,
		action: raw.action,
		acknowledgedVersion: raw.acknowledgedVersion,
		session: raw.session,
		revision: raw.revision,
		...(reason !== undefined ? { lastAutoDisabledReason: reason as UnsafeDisableReason } : {}),
	};
}

export function isUnsafePacingAuthorized(
	value: unknown,
	context: UnsafePacingContext,
): value is UnsafePacingState & { enabled: true } {
	if (!context.consentValid || context.resetPending || !context.activeSession) {
		return false;
	}
	if (!Number.isSafeInteger(context.minAuthorizedRevision) || context.minAuthorizedRevision < 0) {
		return false;
	}
	const grant = normalizeUnsafePacing(value);
	if (!grant || !grant.enabled) {
		return false;
	}
	return (
		grant.acknowledgedVersion === UnsafePacingWarningVersion &&
		grant.session === context.activeSession &&
		grant.revision >= context.minAuthorizedRevision
	);
}

export function computeTurnOffCooldown(
	owedPause: 'rest' | 'cap' | undefined,
	pacing: BlockPacing = new BlockPacing(DefaultPacing),
): { delayMs: number; reason: 'rest' | 'cap' } {
	if (owedPause === 'cap') {
		return { delayMs: pacing.capPauseDelay(), reason: 'cap' };
	}
	return { delayMs: pacing.restDelay(), reason: 'rest' };
}

const MaxServerResetMs = 24 * 3_600_000;

export function parseServerResetDeadline(
	headers: Pick<Headers, 'get'> | null | undefined,
	now = Date.now(),
): number | undefined {
	if (!headers) return undefined;
	let best: number | undefined;
	const consider = (candidate: number) => {
		if (Number.isFinite(candidate) && candidate > now && candidate <= now + MaxServerResetMs) {
			if (best === undefined || candidate > best) best = candidate;
		}
	};

	const retryAfter = headers.get('retry-after')?.trim();
	if (retryAfter) {
		if (/^\d+$/.test(retryAfter)) {
			consider(now + Number(retryAfter) * 1000);
		} else {
			const parsed = Date.parse(retryAfter);
			if (Number.isFinite(parsed)) consider(parsed);
		}
	}

	const rateReset = headers.get('x-rate-limit-reset')?.trim();
	if (rateReset && /^\d+$/.test(rateReset)) {
		consider(Number(rateReset) * 1000);
	}

	return best;
}
