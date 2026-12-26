import fs from "node:fs/promises";
import path from "node:path";
import {describe, expect, it} from "vitest";
import {AppError} from "../src/errors.js";
import {isSnapshotName, snapshotFileName, SnapshotStore} from "../src/lib/snapshot-store.js";
import {makeTempDir} from "./helpers.js";

async function rejectsWithAppError(promise: Promise<unknown>): Promise<AppError> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(AppError);
		return error as AppError;
	}
	throw new Error("Expected promise to reject with AppError");
}

describe("SnapshotStore", () => {
	it("names snapshots chronologically with a timestamp", () => {
		const date = new Date("2026-12-26T10:15:30.123Z");
		expect(snapshotFileName(date)).toBe("opencode-swarm-2026-12-26T10-15-30-123Z.json");
		expect(isSnapshotName("opencode-swarm-2026-12-26T10-15-30-123Z.json")).toBe(true);
		expect(isSnapshotName("../opencode-swarm.json")).toBe(false);
		expect(isSnapshotName("notes.txt")).toBe(false);
	});

	it("returns null when there is no current config to snapshot", async () => {
		const dir = await makeTempDir();
		const store = new SnapshotStore({dir: path.join(dir, "snapshots"), maxSnapshots: 3});
		expect(await store.createFromFile(path.join(dir, "missing.json"))).toBeNull();
		expect(await store.list()).toEqual([]);
	});

	it("copies the current config and returns newest-first metadata", async () => {
		const dir = await makeTempDir();
		const source = path.join(dir, "opencode-swarm.json");
		const snapshotDir = path.join(dir, "snapshots");
		const fixed = new Date("2026-12-26T10:15:30.123Z");
		const store = new SnapshotStore({dir: snapshotDir, maxSnapshots: 3, now: () => fixed});

		await fs.writeFile(source, "{\"first\":true}", "utf8");
		const first = await store.createFromFile(source);
		expect(first).toEqual({
			name: "opencode-swarm-2026-12-26T10-15-30-123Z.json",
			size: 14,
			modifiedAt: expect.any(String),
		});
		expect(await fs.readFile(path.join(snapshotDir, first!.name), "utf8")).toBe("{\"first\":true}");

		// Same millisecond: the store advances the timestamp to keep names unique.
		await fs.writeFile(source, "{\"second\":true}", "utf8");
		const second = await store.createFromFile(source);
		expect(second!.name).toBe("opencode-swarm-2026-12-26T10-15-30-124Z.json");

		const listed = await store.list();
		expect(listed.map((entry) => entry.name)).toEqual([second!.name, first!.name]);

		const detail = await store.read(first!.name);
		expect(detail.content).toBe("{\"first\":true}");
		expect(detail.info).toEqual(first);
	});

	it("keeps only the newest snapshots and ignores unrelated files", async () => {
		const dir = await makeTempDir();
		const source = path.join(dir, "opencode-swarm.json");
		const snapshotDir = path.join(dir, "snapshots");
		const fixed = new Date("2026-12-26T10:15:30.123Z");
		const store = new SnapshotStore({dir: snapshotDir, maxSnapshots: 3, now: () => fixed});

		await fs.mkdir(snapshotDir, {recursive: true});
		await fs.writeFile(path.join(snapshotDir, "random.txt"), "ignore me", "utf8");
		await fs.writeFile(path.join(snapshotDir, "opencode-swarm-evil.json"), "ignore me too", "utf8");

		const names: string[] = [];
		for (let index = 1; index <= 5; index += 1) {
			await fs.writeFile(source, `{"version":${index}}`, "utf8");
			names.push((await store.createFromFile(source))!.name);
		}

		const listed = await store.list();
		expect(listed.map((entry) => entry.name)).toEqual([names[4], names[3], names[2]]);
		expect((await fs.readdir(snapshotDir)).sort()).toEqual(
			["opencode-swarm-2026-12-26T10-15-30-125Z.json", "opencode-swarm-2026-12-26T10-15-30-126Z.json", "opencode-swarm-2026-12-26T10-15-30-127Z.json", "opencode-swarm-evil.json", "random.txt"].sort(),
		);
		expect((await store.read(names[2]!)).content).toBe("{\"version\":3}");
		expect((await rejectsWithAppError(store.read(names[0]!))).statusCode).toBe(404);
	});

	it("rejects invalid snapshot names before touching the filesystem", async () => {
		const dir = await makeTempDir();
		const store = new SnapshotStore({dir, maxSnapshots: 3});
		const error = await rejectsWithAppError(store.read("../opencode-swarm.json"));
		expect(error.statusCode).toBe(400);
		expect(error.code).toBe("INVALID_SNAPSHOT_NAME");

		const missing = await rejectsWithAppError(store.read("opencode-swarm-2026-01-01T00-00-00-000Z.json"));
		expect(missing.statusCode).toBe(404);
		expect(missing.code).toBe("SNAPSHOT_NOT_FOUND");
	});
});
