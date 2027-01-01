// Bounded action pacing, with randomised waits by default.
//
// The ordinary gap can be fixed or drawn log-uniformly. The first claim is immediate.
// Rests between bursts and rate-limit cooldowns keep their own bounds.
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

export interface PaceState {
	blocksUntilRest: number;
	blocksThisSession: number;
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
			this.started = true;
			return 0;
		}

		if (this.restDue) {
			this.restDue = false;
			this.blocksUntilRest = randInt(this.bounds.burstMin, this.bounds.burstMax, this.rng);
			return randLog(this.bounds.restMinMs, this.bounds.restMaxMs, this.rng);
		}

		return this.ordinaryGap(preference);
	}

	ordinaryGap(preference?: unknown): number {
		const actionPacing = normalizeActionPacing(preference);
		if (actionPacing.mode === 'fixed') {
			return actionPacing.intervalSeconds * 1000;
		}
		return randLog(this.bounds.perBlockMinMs, this.bounds.perBlockMaxMs, this.rng);
	}

	// Advance once inside the same transaction that records the successful action.
	// The next tab inherits both the deadline and the remaining burst budget.
	afterSuccess(previous: PaceState | undefined, preference: unknown) {
		this.started = true;
		if (previous) {
			this.blocksUntilRest = previous.blocksUntilRest;
			this.blocksThisSession = previous.blocksThisSession;
		}
		const capped = this.recordBlock() === 'session-cap';
		const reason: 'cap' | 'rest' | 'gap' = capped ? 'cap' : this.restDue ? 'rest' : 'gap';
		const delay = capped
			? this.capPauseDelay() : this.nextDelay(preference);
		const state: PaceState = {
			blocksUntilRest: this.blocksUntilRest,
			blocksThisSession: this.blocksThisSession,
		};
		return { delay, state, reason };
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

	restDelay(): number {
		return randLog(this.bounds.restMinMs, this.bounds.restMaxMs, this.rng);
	}

	capPauseDelay(): number {
		return randLog(this.bounds.capPauseMinMs, this.bounds.capPauseMaxMs, this.rng);
	}
}
