// Versioned consent for sending account data to another extension.
//
// The integrations page shows a blocking warning until the user accepts the
// current version. The content script checks the same record before it sends
// anything, so an old configuration cannot transmit data after an update.

export const IntegrationWarningVersion = 2;

export function integrationAccount(userId: string, handle: string) {
	return { rest_id: userId, legacy: { screen_name: handle } };
}

export interface IntegrationConsent {
	version: number;
	acceptedAt: number;
}

export function makeIntegrationConsent(now: number = Date.now()): IntegrationConsent {
	return { version: IntegrationWarningVersion, acceptedAt: now };
}

export function isCurrentIntegrationConsent(value: unknown): boolean {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const consent = value as Record<string, unknown>;
	return (
		consent.version === IntegrationWarningVersion &&
		typeof consent.acceptedAt === 'number' &&
		Number.isFinite(consent.acceptedAt)
	);
}
