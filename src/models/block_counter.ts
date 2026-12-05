import { hasStartupConsent, StartupConsentDefaults } from './startup_consent';

const flushDelay = 100;
const initialRetryDelay = 1_000;
const maxRetryDelay = 30_000;

// The background writer serializes projection and manual matching with Queue and History writes.
export class BlockCounter {
	private readonly storage: typeof chrome.storage.local | typeof browser.storage.local;
	private readonly readConfirmedCount: () => Promise<number>;
	private readonly writeLocalData: (operation: () => Promise<void>) => Promise<void>;
	private timeout: number | null = null;
	private retryDelay = flushDelay;

	constructor(
		storage: typeof chrome.storage.local | typeof browser.storage.local,
		readConfirmedCount: () => Promise<number>,
		writeLocalData: (operation: () => Promise<void>) => Promise<void>,
	) {
		this.storage = storage;
		this.readConfirmedCount = readConfirmedCount;
		this.writeLocalData = writeLocalData;
	}

	async match(historyCount: number) {
		const applied = await this.readConfirmedCount();
		await this.storage.set({ BlockCounter: historyCount, BlockCounterApplied: applied });
		this.cancelRefresh();
	}

	cancelRefresh() {
		if (this.timeout !== null) clearTimeout(this.timeout);
		this.timeout = null;
		this.retryDelay = flushDelay;
	}

	refresh() {
		if (this.timeout !== null) return;
		const timeout = setTimeout(() => {
			void this.writeLocalData(async () => {
				// A reset can supersede this callback while it waits for the writer.
				if (this.timeout !== timeout) return;
				this.timeout = null;
				try {
					const stored = await this.storage.get({ BlockCounter: 0, BlockCounterApplied: 0, ...StartupConsentDefaults });
					if (hasStartupConsent(stored)) {
						const confirmed = await this.readConfirmedCount();
						const pending = confirmed - stored.BlockCounterApplied;
						if (pending > 0) {
							await this.storage.set({ BlockCounter: stored.BlockCounter + pending, BlockCounterApplied: confirmed });
						}
					}
					this.retryDelay = flushDelay;
				} catch (error) {
					console.warn('[BB-Plus] Could not update the toolbar counter.', error);
					this.retryDelay = Math.min(Math.max(initialRetryDelay, this.retryDelay * 2), maxRetryDelay);
					this.refresh();
				}
			});
		}, this.retryDelay);
		this.timeout = timeout;
	}
}
