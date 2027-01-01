import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { BlockPacing, DefaultPacing } from '../src/models/pacing.ts';

const hook = registerHooks({
	resolve(specifier, context, nextResolve) {
		return nextResolve(specifier === './pacing' ? './pacing.ts' : specifier, context);
	},
});
const {
	computeTurnOffCooldown,
	isUnsafePacingAuthorized,
	normalizeUnsafePacing,
	parseServerResetDeadline,
	UnsafePacingThreshold,
	UnsafePacingWarningVersion,
} = await import('../src/models/unsafe_pacing.ts');
hook.deregister();

test('normalizeUnsafePacing validates bounded fields strictly and rejects malformed grants', () => {
	assert.deepEqual(
		normalizeUnsafePacing({
			enabled: true,
			action: 'block',
			acknowledgedVersion: 1,
			session: 'session-1',
			revision: 3,
			lastAutoDisabledReason: 'threshold',
		}),
		{
			enabled: true,
			action: 'block',
			acknowledgedVersion: 1,
			session: 'session-1',
			revision: 3,
			lastAutoDisabledReason: 'threshold',
		},
	);
	assert.equal(normalizeUnsafePacing(null), null);
	assert.equal(normalizeUnsafePacing([]), null);
	assert.equal(
		normalizeUnsafePacing({
			enabled: true,
			action: 'invalid',
			acknowledgedVersion: 1,
			session: 's',
			revision: 1,
		}),
		null,
	);
	assert.equal(
		normalizeUnsafePacing({
			enabled: true,
			action: 'mute',
			acknowledgedVersion: 1,
			session: '',
			revision: 1,
		}),
		null,
	);
	assert.equal(
		normalizeUnsafePacing({
			enabled: true,
			action: 'mute',
			acknowledgedVersion: 1,
			session: 's',
			revision: -1,
		}),
		null,
	);
	assert.equal(
		normalizeUnsafePacing({
			enabled: false,
			action: 'mute',
			acknowledgedVersion: 1,
			session: 's',
			revision: 1,
			lastAutoDisabledReason: 'redirect',
		}),
		null,
		'redirect is replaced by transport in lastAutoDisabledReason (B3)',
	);
});

test('isUnsafePacingAuthorized enforces consent, reset, version, session, and monotonic revision fence', () => {
	const grant = {
		enabled: true,
		action: 'mute' as const,
		acknowledgedVersion: UnsafePacingWarningVersion,
		session: 'session-a',
		revision: 5,
	};
	const base = {
		consentValid: true,
		resetPending: false,
		activeSession: 'session-a',
		minAuthorizedRevision: 5,
	};
	assert.equal(isUnsafePacingAuthorized(grant, base), true);
	assert.equal(isUnsafePacingAuthorized(grant, { ...base, minAuthorizedRevision: 4 }), true);
	assert.equal(isUnsafePacingAuthorized(grant, { ...base, minAuthorizedRevision: 6 }), false);
	assert.equal(isUnsafePacingAuthorized(grant, { ...base, consentValid: false }), false);
	assert.equal(isUnsafePacingAuthorized(grant, { ...base, resetPending: true }), false);
	assert.equal(isUnsafePacingAuthorized(grant, { ...base, activeSession: null }), false);
	assert.equal(isUnsafePacingAuthorized(grant, { ...base, activeSession: 'session-b' }), false);
	assert.equal(isUnsafePacingAuthorized({ ...grant, enabled: false }, base), false);
	assert.equal(
		isUnsafePacingAuthorized({ ...grant, acknowledgedVersion: UnsafePacingWarningVersion + 1 }, base),
		false,
	);
	assert.equal(UnsafePacingThreshold, 100);
});

test('computeTurnOffCooldown honours cap debt over standard rest', () => {
	const minPacing = new BlockPacing(DefaultPacing, () => 0);
	const maxPacing = new BlockPacing(DefaultPacing, () => 0.999999);
	const rest = computeTurnOffCooldown(undefined, minPacing);
	assert.equal(rest.reason, 'rest');
	assert.equal(rest.delayMs, DefaultPacing.restMinMs);

	const owedRest = computeTurnOffCooldown('rest', maxPacing);
	assert.equal(owedRest.reason, 'rest');
	assert.ok(owedRest.delayMs >= DefaultPacing.restMinMs && owedRest.delayMs <= DefaultPacing.restMaxMs);

	const owedCap = computeTurnOffCooldown('cap', minPacing);
	assert.equal(owedCap.reason, 'cap');
	assert.equal(owedCap.delayMs, DefaultPacing.capPauseMinMs);
});

test('parseServerResetDeadline reads Retry-After and x-rate-limit-reset within bounded window', () => {
	const now = Date.UTC(2027, 0, 1, 12, 0, 0);
	const headers = new Headers({
		'retry-after': '1800',
		'x-rate-limit-reset': String(Math.floor(now / 1000) + 3600),
	});
	assert.equal(parseServerResetDeadline(headers, now), now + 3_600_000);

	const dateHeaders = new Headers({
		'retry-after': new Date(now + 2400_000).toUTCString(),
	});
	assert.equal(parseServerResetDeadline(dateHeaders, now), now + 2_400_000);

	const pastHeaders = new Headers({ 'x-rate-limit-reset': String(Math.floor(now / 1000) - 10) });
	assert.equal(parseServerResetDeadline(pastHeaders, now), undefined);

	const absurdHeaders = new Headers({ 'retry-after': String(48 * 3600) });
	assert.equal(parseServerResetDeadline(absurdHeaders, now), undefined);
});
