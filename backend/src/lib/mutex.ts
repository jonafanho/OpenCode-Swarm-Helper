import {AppError} from "../errors.js";

/** Serializes async critical sections. */
export class Mutex {
	private tail: Promise<void> = Promise.resolve();
	private pending = 0;

	async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
		const previous = this.tail;
		let release!: () => void;
		this.tail = new Promise<void>((resolve) => {
			release = resolve;
		});
		this.pending += 1;
		await previous;
		try {
			return await fn();
		} finally {
			this.pending -= 1;
			release();
		}
	}

	/** Run fn immediately, or throw a 409 AppError if another caller holds or awaits the lock. */
	async tryRunExclusive<T>(fn: () => Promise<T>, busyCode = "OPERATION_IN_PROGRESS"): Promise<T> {
		if (this.pending > 0) {
			throw new AppError(409, busyCode, "Another operation is already in progress. Please wait and try again.");
		}
		return this.runExclusive(fn);
	}
}
