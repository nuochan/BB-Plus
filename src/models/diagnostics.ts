// Only bounded categories and a validated package version may cross this boundary.
const states = [
	'empty',
	'claim',
	'mute',
	'block',
	'review',
	'session',
	'account',
	'ready',
	'gap',
	'rest',
	'cap',
	'rate',
	'interrupted',
];

export function diagnosticReport(
	version: string,
	browser: string,
	state: string,
	count: number,
	settings: {
		mute?: unknown;
		effectiveAction?: unknown;
		suspendedBlockCollection?: unknown;
		actionPacing?: { mode?: unknown };
	},
) {
	const mode = settings.actionPacing?.mode;
	const action =
		settings.effectiveAction === 'mute' || settings.effectiveAction === 'block'
			? settings.effectiveAction
			: settings.mute === true
			? 'mute'
			: settings.mute === false
			? 'block'
			: 'unknown';
	return JSON.stringify(
		{
			schema: 'bb-plus/1',
			version: /^\d{1,5}(\.\d{1,5}){0,3}$/.test(version) ? version : 'unknown',
			browserFamily:
				browser === 'chrome'
					? 'chromium'
					: ['firefox', 'safari'].includes(browser)
					? browser
					: 'unknown',
			processor: states.includes(state) ? state : 'unavailable',
			queueSize:
				!Number.isSafeInteger(count) || count < 0
					? 'unknown'
					: count === 0
					? 'empty'
					: count <= 10
					? '1-10'
					: count <= 100
					? '11-100'
					: '101+',
			action,
			collection:
				settings.suspendedBlockCollection === true
					? 'paused'
					: settings.suspendedBlockCollection === false
					? 'enabled'
					: 'unknown',
			pacing:
				mode === 'fixed' || mode === 'randomized' || mode === 'unpaced'
					? mode
					: 'unknown',
		},
		null,
		2,
	);
}
