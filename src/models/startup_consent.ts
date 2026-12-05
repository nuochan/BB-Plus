// Increment when the startup disclosure changes materially.
export const StartupConsentVersion = 1;
export const StartupConsentDefaults = { startupConsentVersion: 0 };
export const LocalResetPendingKey = 'localResetPending';

export function hasStartupConsent(items: { startupConsentVersion?: unknown }): boolean {
	return items.startupConsentVersion === StartupConsentVersion;
}
