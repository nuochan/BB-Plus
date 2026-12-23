// Bounded action pacing, with randomised waits by default.
//
// The ordinary gap can be fixed or drawn log-uniformly. Startup waits,
// rests between bursts, and rate-limit cooldowns keep their own bounds.
//
// The numbers are deliberately conservative. They are not tuned per account.
// Idea adapted from cancerdoc389's feat/humanise-block-pacing branch.

export interface PacingBounds {
	perBlockMinMs: number;
	perBlockMaxMs: number;
	burstMin: number;
	burstMax: number;
	restMinMs: number;
	restMaxMs: number;
	startupMinMs: number;
	startupMaxMs: number;
	cooldownMinMs: number;
	cooldownMaxMs: number;
	sessionCap: number;
	capPauseMinMs: number;
	capPauseMaxMs: number;
}

export const DefaultPacing: PacingBounds = {
	perBlockMinMs: 45_000, // gap between blocks inside a burst (45s)
	perBlockMaxMs: 4 * 60_000, // ceiling gap inside a burst (4m)
	burstMin: 4, // blocks before a long rest
	burstMax: 12,
	restMinMs: 8 * 60_000, // rest between bursts (8m)
	restMaxMs: 40 * 60_000, // rest between bursts (40m)
	startupMinMs: 60_000, // delay before the first block of a session (1m)
	startupMaxMs: 3 * 60_000, // delay before the first block of a session (3m)
	cooldownMinMs: 30 * 60_000, // back-off after x.com rate-limits us (30m)
	cooldownMaxMs: 120 * 60_000, // back-off after x.com rate-limits us (2h)
	sessionCap: 300, // blocks before an enforced long pause
	capPauseMinMs: 2 * 3_600_000, // pause after hitting the cap (2h)
	capPauseMaxMs: 4 * 3_600_000, // pause after hitting the cap (4h)
};

export interface ActionPacing {
	mode: 'randomized' | 'fixed';
	intervalSeconds: number;
}

export const DefaultActionPacing: ActionPacing = { mode: 'randomized', intervalSeconds: 120 };
export const FixedIntervalSeconds = {
	min: DefaultPacing.perBlockMinMs / 1000,
	max: DefaultPacing.perBlockMaxMs / 1000,
};

export function normalizeActionPacing(value: unknown): ActionPacing {
	if (typeof value === 'object' && value !== null) {
		const { mode, intervalSeconds } = value as Partial<ActionPacing>;
		if (
			(mode === 'randomized' || mode === 'fixed') &&
			typeof intervalSeconds === 'number' &&
			Number.isInteger(intervalSeconds) &&
			intervalSeconds >= FixedIntervalSeconds.min &&
			intervalSeconds <= FixedIntervalSeconds.max
		) {
			return { mode, intervalSeconds };
		}
	}
	return DefaultActionPacing;
}

export function randLog(min: number, max: number, rng: () => number = Math.random): number {
	return min * Math.pow(max / min, rng());
}

export function randInt(min: number, max: number, rng: () => number = Math.random): number {
	return Math.floor(min + rng() * (max - min + 1));
}

// Draws the next wait and tracks burst/session state.
export class BlockPacing {
	private started = false;
	private blocksUntilRest: number;
	private restDue = false;
	private blocksThisSession = 0;
	private readonly bounds: PacingBounds;
	private readonly rng: () => number;

	constructor(bounds: PacingBounds = DefaultPacing, rng: () => number = Math.random) {
		this.bounds = bounds;
		this.rng = rng;
		this.blocksUntilRest = randInt(bounds.burstMin, bounds.burstMax, rng);
	}

	nextDelay(preference?: unknown): number {
		if (!this.started) {
			// Do not fire the instant the page loads; wait a randomised start.
			this.started = true;
			return randLog(
				this.bounds.startupMinMs,
				this.bounds.startupMaxMs,
				this.rng,
			);
		}

		if (this.restDue) {
			this.restDue = false;
			this.blocksUntilRest = randInt(this.bounds.burstMin, this.bounds.burstMax, this.rng);
			return randLog(this.bounds.restMinMs, this.bounds.restMaxMs, this.rng);
		}

		const actionPacing = normalizeActionPacing(preference);
		if (actionPacing.mode === 'fixed') {
			return actionPacing.intervalSeconds * 1000;
		}
		return randLog(this.bounds.perBlockMinMs, this.bounds.perBlockMaxMs, this.rng);
	}

	recordBlock(): 'continue' | 'session-cap' {
		this.blocksThisSession += 1;
		if (this.blocksThisSession >= this.bounds.sessionCap) {
			this.blocksThisSession = 0;
			this.restDue = false;
			this.blocksUntilRest = randInt(this.bounds.burstMin, this.bounds.burstMax, this.rng);
			return 'session-cap';
		}
		this.blocksUntilRest -= 1;
		if (this.blocksUntilRest <= 0) {
			this.restDue = true;
		}
		return 'continue';
	}

	cooldownDelay(): number {
		return randLog(this.bounds.cooldownMinMs, this.bounds.cooldownMaxMs, this.rng);
	}

	capPauseDelay(): number {
		return randLog(this.bounds.capPauseMinMs, this.bounds.capPauseMaxMs, this.rng);
	}
}
