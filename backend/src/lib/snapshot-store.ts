import fs from "node:fs/promises";
import path from "node:path";
import type {ConfigSnapshotInfo, SnapshotDetail} from "@opencode-swarm-helper/shared";
import {AppError} from "../errors.js";

const SNAPSHOT_NAME_PATTERN = /^opencode-swarm-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/;

export function snapshotFileName(date: Date): string {
	// 2026-12-26T10:15:30.123Z -> opencode-swarm-2026-12-26T10-15-30-123Z.json
	const stamp = date.toISOString().replace(/[:.]/g, "-");
	return `opencode-swarm-${stamp}.json`;
}

export function isSnapshotName(name: string): boolean {
	return SNAPSHOT_NAME_PATTERN.test(name);
}

/** Milliseconds encoded in a snapshot name, or NaN when the name is not canonical. */
export function snapshotTimestampMs(name: string): number {
	const match = /^opencode-swarm-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/.exec(name);
	if (!match) {
		return Number.NaN;
	}
	return Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`);
}

export interface SnapshotStoreOptions {
	dir: string;
	maxSnapshots: number;
	now?: () => Date;
}

/**
 * Timestamped config snapshots stored next to the OpenCode config directory.
 * Names are fixed-width ISO timestamps so lexicographic order is chronological.
 */
export class SnapshotStore {
	readonly dir: string;
	readonly maxSnapshots: number;
	private readonly now: () => Date;

	constructor(options: SnapshotStoreOptions) {
		this.dir = options.dir;
		this.maxSnapshots = options.maxSnapshots;
		this.now = options.now ?? (() => new Date());
	}

	/** Copy sourcePath into the snapshot directory if it exists; prune old snapshots. */
	async createFromFile(sourcePath: string): Promise<ConfigSnapshotInfo | null> {
		let content: Buffer;
		try {
			content = await fs.readFile(sourcePath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				return null;
			}
			throw error;
		}

		await fs.mkdir(this.dir, {recursive: true});

		// Never reuse a timestamp that is already present or older than the newest
		// snapshot. Besides collision safety, this keeps names chronological even
		// when the clock is fixed or moves backwards.
		const existing = await this.list();
		let candidateMs = this.now().getTime();
		if (existing.length > 0) {
			const newestMs = snapshotTimestampMs(existing[0]!.name);
			if (Number.isFinite(newestMs) && candidateMs <= newestMs) {
				candidateMs = newestMs + 1;
			}
		}
		let name = "";
		for (let attempt = 0; attempt < 10_000; attempt += 1) {
			name = snapshotFileName(new Date(candidateMs));
			try {
				await fs.writeFile(path.join(this.dir, name), content, {encoding: "utf8", flag: "wx"});
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt === 9_999) {
					throw error;
				}
				candidateMs += 1;
			}
		}

		await this.prune();
		const stat = await fs.stat(path.join(this.dir, name));
		return {name, size: stat.size, modifiedAt: stat.mtime.toISOString()};
	}

	/** Newest first. Missing snapshot directory means no snapshots. */
	async list(): Promise<ConfigSnapshotInfo[]> {
		let entries: string[];
		try {
			entries = await fs.readdir(this.dir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				return [];
			}
			throw error;
		}

		const names = entries.filter(isSnapshotName).sort((a, b) => b.localeCompare(a));
		const snapshots: ConfigSnapshotInfo[] = [];
		for (const name of names) {
			try {
				const stat = await fs.stat(path.join(this.dir, name));
				snapshots.push({name, size: stat.size, modifiedAt: stat.mtime.toISOString()});
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
					throw error;
				}
			}
		}
		return snapshots;
	}

	async prune(): Promise<void> {
		const snapshots = await this.list();
		const excess = snapshots.slice(this.maxSnapshots);
		for (const snapshot of excess) {
			await fs.rm(path.join(this.dir, snapshot.name), {force: true});
		}
	}

	async read(name: string): Promise<SnapshotDetail> {
		if (!isSnapshotName(name)) {
			throw new AppError(400, "INVALID_SNAPSHOT_NAME", "Snapshot names must look like opencode-swarm-<timestamp>.json.");
		}
		const target = path.join(this.dir, name);
		try {
			const [content, stat] = await Promise.all([fs.readFile(target, "utf8"), fs.stat(target)]);
			return {
				info: {name, size: stat.size, modifiedAt: stat.mtime.toISOString()},
				content,
			};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				throw new AppError(404, "SNAPSHOT_NOT_FOUND", `Snapshot "${name}" was not found.`);
			}
			throw error;
		}
	}
}
