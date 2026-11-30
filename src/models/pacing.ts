// Bounded, randomised block pacing.
//
// A fixed interval is a metronome: it is the easiest automation signal to spot
// from the server side. This model draws every wait log-uniformly between hard
// bounds, so most gaps sit near the geometric middle with a long tail of longer
// pauses, and it groups blocks into bursts separated by rests. The bounds are
// hard, so it can never produce a burst of requests or an unbounded gap.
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
	private blocksThisSession = 0;
	private readonly bounds: PacingBounds;
	private readonly rng: () => number;

	constructor(bounds: PacingBounds = DefaultPacing, rng: () => number = Math.random) {
		this.bounds = bounds;
		this.rng = rng;
		this.blocksUntilRest = randInt(bounds.burstMin, bounds.burstMax, rng);
	}

	nextDelay(): number {
		if (!this.started) {
			// Do not fire the instant the page loads; wait a randomised start.
			this.started = true;
			return randLog(
				this.bounds.startupMinMs,
				this.bounds.startupMaxMs,
				this.rng,
			);
		}

		this.blocksUntilRest -= 1;
		if (this.blocksUntilRest <= 0) {
			this.blocksUntilRest = randInt(this.bounds.burstMin, this.bounds.burstMax, this.rng);
			return randLog(this.bounds.restMinMs, this.bounds.restMaxMs, this.rng);
		}

		return randLog(this.bounds.perBlockMinMs, this.bounds.perBlockMaxMs, this.rng);
	}

	recordBlock(): 'continue' | 'session-cap' {
		this.blocksThisSession += 1;
		if (this.blocksThisSession >= this.bounds.sessionCap) {
			this.blocksThisSession = 0;
			return 'session-cap';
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
