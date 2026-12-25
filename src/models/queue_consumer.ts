import { api, logstr } from '../constants';
import { RefId } from '../utilities';
import { BlockPacing, DefaultActionPacing } from './pacing';

const criticalPointKey = 'QueueConsumerCriticalPoint';
const CP_BASE_MS = 1000; // polling cadence while another tab holds the lock
// The lock is renewed by heartbeat rather than held for the whole wait, so a
// tab that is closed or orphaned frees it within LEASE_MS.
const LEASE_MS = 3 * 60_000;
const HEARTBEAT_MS = 30_000;

// One consumer per browser profile: the storage lock elects one tab, and every
// wait between blocks is drawn by BlockPacing.
export class QueueConsumer {
	storage: typeof chrome.storage.local | typeof browser.storage.local;
	func: () => Promise<boolean>;
	canRun: () => boolean;
	private _timeout: number | null;
	private _funcTimeout: number | null;
	private _heartbeat: number | null;
	private _running: boolean;
	private _waiting: boolean;
	private _refId: number;
	private pacing: BlockPacing;
	/**
		storage: the storage type used to sync tabs. likely chrome.storage.local
		func: async function used to consume from the queue. reject stops consumer, resolve queues next run
		canRun: optional gate checked before each block; when it returns false the consumer idles
		pacing: injectable model so the timing can be tested deterministically
	*/
	constructor(
		storage: typeof chrome.storage.local | typeof browser.storage.local,
		func: () => Promise<boolean>,
		canRun: () => boolean = () => true,
		pacing: BlockPacing = new BlockPacing(),
	) {
		this.storage = storage;
		this.func = func;
		this.canRun = canRun;
		this.pacing = pacing;
		this._timeout = null;
		this._funcTimeout = null;
		this._heartbeat = null;
		this._running = false;
		this._waiting = false;
		this._refId = RefId(); // consumer is assigned to a tab, so keep it in the class
	}

	async getCriticalPoint(): Promise<boolean> {
		let cpRefId = null;
		do {
			const cp = (await this.storage.get({ [criticalPointKey]: null }))[criticalPointKey];
			if (!this._running) return false;
			// cp === null: the lock is up for grabs
			// cp.refId === this._refId: we hold the lock; renew the lease
			// cp.refId !== this._refId && cp.time > now: another tab is active
			// cp.refId !== this._refId && cp.time <= now: an inactive tab's lease expired
			if (!cp || cp.refId === this._refId || cp.time <= new Date().valueOf()) {
				await this.storage.set({
					[criticalPointKey]: {
						refId: this._refId,
						time: new Date().valueOf() + LEASE_MS,
					},
				});
				await new Promise(r => setTimeout(r, 10)); // let any competing set settle
				cpRefId = (await this.storage.get({ [criticalPointKey]: null }))[criticalPointKey]
					?.refId;
			} else {
				return false;
			}
		} while (cpRefId !== this._refId);
		return true;
	}

	async releaseCriticalPoint() {
		const cp = (await this.storage.get({ [criticalPointKey]: null }))[criticalPointKey];
		if (cp?.refId === this._refId && cp.time > new Date().valueOf()) {
			await this.storage.set({ [criticalPointKey]: null });
		}
	}

	// Extend our lease. Returns false if another tab has taken the lock in the
	// meantime (possible if this tab was throttled long enough to lapse).
	private async renewLease(): Promise<boolean> {
		const cp = (await this.storage.get({ [criticalPointKey]: null }))[criticalPointKey];
		if (!this._running || (cp && cp.refId !== this._refId && cp.time > Date.now())) {
			return false;
		}
		await this.storage.set({
			[criticalPointKey]: { refId: this._refId, time: new Date().valueOf() + LEASE_MS },
		});
		return true;
	}

	private stopHeartbeat() {
		if (this._heartbeat) {
			clearInterval(this._heartbeat);
			this._heartbeat = null;
		}
	}

	async sync(retry = false) {
		if (!this._running) {
			return;
		}

		const acquired = await this.getCriticalPoint();
		if (!this._running) {
			return;
		}

		if (!acquired || !this.canRun()) {
			if (!this._waiting) {
				this._waiting = true;
				console.log(logstr, 'another tab is blocking; this tab will wait its turn');
			}
			this._timeout = setTimeout(() => {
				this._timeout = null;
				this.sync();
			}, CP_BASE_MS);
			return;
		}

		if (this._waiting) {
			this._waiting = false;
			console.log(logstr, 'this tab now holds the block lock');
		}

		if (this._heartbeat === null) {
			this._heartbeat = setInterval(async () => {
				if (await this.renewLease()) {
					return;
				}
				console.log(logstr, 'lost the block lock to another tab');
				this.stopHeartbeat();
				if (this._funcTimeout) {
					clearTimeout(this._funcTimeout);
					this._funcTimeout = null;
				}
				this.sync();
			}, HEARTBEAT_MS);
		}

		const { actionPacing } = retry ? await api.storage.sync
			.get({ actionPacing: DefaultActionPacing })
			.catch(error => {
				console.error(logstr, 'could not load action pacing, using randomized pacing', error);
				return { actionPacing: DefaultActionPacing };
			}) : { actionPacing: DefaultActionPacing };
		if (!this._running || this._funcTimeout !== null) {
			return;
		}
		// Confirmed actions already have an IndexedDB deadline. Only failed
		// attempts need a local retry delay. Never charge a second startup wait.
		const delay = retry ? this.pacing.ordinaryGap(actionPacing) : 0;
		console.log(logstr, `next queue check in ${Math.round(delay / 1000)}s`);
		this._funcTimeout = setTimeout(() => {
			this._funcTimeout = null;
			if (!this.canRun()) {
				this.sync();
				return;
			}
			this.func()
				.then(succeeded => {
					if (this._running) {
						this.sync(!succeeded);
					}
				})
				.catch(() => this.stop()); // func rejects when the queue is empty
		}, delay);
	}

	private pause(ms: number, label: string) {
		this.stop();
		console.log(logstr, `${label}; next attempt in ${Math.round(ms / 60_000)}m`);
		this._timeout = setTimeout(() => {
			this._timeout = null;
			this.start();
		}, ms);
	}

	cooldownUntil(): number {
		return Date.now() + this.pacing.cooldownDelay();
	}

	deferUntil(retryAt: number) {
		this.pause(Math.max(0, retryAt - Date.now()), 'waiting for queue availability');
	}

	start() {
		if (this._running || this._timeout) {
			// already running, or cooling down
			return;
		}
		this._running = true;
		console.log(logstr, 'queue consumer started');
		this.sync();
	}

	stop() {
		this._running = false;
		this._waiting = false;
		this.stopHeartbeat();
		if (this._timeout) {
			clearTimeout(this._timeout);
			this._timeout = null;
		}
		if (this._funcTimeout) {
			clearTimeout(this._funcTimeout);
			this._funcTimeout = null;
		}
		this.releaseCriticalPoint();
		console.debug(logstr, 'queue consumer stopped');
	}
}
