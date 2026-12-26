import {randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export async function pathExists(target: string): Promise<boolean> {
	try {
		await fs.access(target);
		return true;
	} catch {
		return false;
	}
}

/**
 * Write a file atomically by writing to a sibling temp file and renaming it.
 * On POSIX the rename replaces the old file atomically; on Windows libuv uses
 * MoveFileEx with MOVEFILE_REPLACE_EXISTING.
 */
export async function atomicWriteFile(target: string, content: string): Promise<void> {
	const dir = path.dirname(target);
	await fs.mkdir(dir, {recursive: true});
	const temp = path.join(dir, `.${path.basename(target)}.${process.pid}.${randomUUID()}.tmp`);
	try {
		await fs.writeFile(temp, content, "utf8");
		await fs.rename(temp, target);
	} catch (error) {
		await fs.rm(temp, {force: true}).catch(() => undefined);
		throw error;
	}
}
