export interface CacheGetOptions {
	/** Ignore a fresh cached value and reload. Concurrent callers still share one load. */
	force?: boolean;
}

interface CacheEntry<T> {
	value: T;
	expiresAt: number;
}

/**
 * Small in-memory TTL cache with single-flight loading. A failed load clears
 * the in-flight promise so the next caller can retry immediately.
 */
export class SingleFlightCache<T> {
	private entry: CacheEntry<T> | undefined;
	private inflight: Promise<T> | undefined;

	constructor(
		private readonly ttlMs: number,
		private readonly now: () => number = Date.now,
	) {
	}

	async get(loader: () => Promise<T>, options: CacheGetOptions = {}): Promise<T> {
		if (!options.force && this.entry !== undefined && this.now() < this.entry.expiresAt) {
			return this.entry.value;
		}
		if (this.inflight) {
			return this.inflight;
		}

		this.inflight = (async () => {
			const value = await loader();
			this.entry = {value, expiresAt: this.now() + this.ttlMs};
			return value;
		})();
		try {
			return await this.inflight;
		} finally {
			// Cleared after resolution so a failed load is retried by the next caller.
			this.inflight = undefined;
		}
	}

	peek(): T | undefined {
		return this.entry?.value;
	}

	clear(): void {
		this.entry = undefined;
	}
}
