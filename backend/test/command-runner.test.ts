import {describe, expect, it} from "vitest";
import {formatCommand, ProcessCommandRunner} from "../src/lib/command-runner.js";

const now = () => new Date("2026-12-26T00:00:00.000Z");

describe("formatCommand", () => {
	it("quotes only arguments that need it", () => {
		expect(formatCommand("opencode", ["plugin", "update", "opencode-swarm"])).toBe("opencode plugin update opencode-swarm");
		expect(formatCommand("sudo", ["-n", "systemctl", "restart", "opencode"])).toBe("sudo -n systemctl restart opencode");
		expect(formatCommand("echo", ["hello world"])).toBe("echo 'hello world'");
		expect(formatCommand("echo", ["it's"])).toBe("echo 'it'\\''s'");
		expect(formatCommand("echo", [""])).toBe("echo ''");
	});
});

describe("ProcessCommandRunner", () => {
	const runner = new ProcessCommandRunner({now});

	it("captures stdout, stderr, exit code, and timestamps", async () => {
		const result = await runner.run({
			file: process.execPath,
			args: ["-e", "process.stdout.write(\"hello\"); process.stderr.write(\"warning\")"],
			timeoutMs: 10_000,
		});
		expect(result).toMatchObject({
			ok: true,
			exitCode: 0,
			stdout: "hello",
			stderr: "warning",
			timedOut: false,
			command: process.execPath,
			args: ["-e", "process.stdout.write(\"hello\"); process.stderr.write(\"warning\")"],
			startedAt: "2026-12-26T00:00:00.000Z",
			finishedAt: "2026-12-26T00:00:00.000Z",
		});
		expect(result.durationMs).toBeGreaterThanOrEqual(0);
		expect(result.display).toContain(process.execPath);
		expect(result.display).toContain("'process.stdout.write(\"hello\"); process.stderr.write(\"warning\")'");
	});

	it("reports non-zero exits without throwing", async () => {
		const result = await runner.run({
			file: process.execPath,
			args: ["-e", "process.stderr.write(\"boom\"); process.exit(7)"],
			timeoutMs: 10_000,
		});
		expect(result.ok).toBe(false);
		expect(result.exitCode).toBe(7);
		expect(result.stderr).toBe("boom");
		expect(result.timedOut).toBe(false);
	});

	it("reports a missing executable as a spawn error", async () => {
		const result = await runner.run({
			file: "osh-definitely-missing-binary-xyz",
			args: ["--version"],
			timeoutMs: 5_000,
		});
		expect(result.ok).toBe(false);
		expect(result.exitCode).toBeNull();
		expect(result.error).toMatch(/ENOENT|not found/i);
	});

	it("kills commands that exceed the timeout", async () => {
		const started = Date.now();
		const result = await runner.run({
			file: process.execPath,
			args: ["-e", "setInterval(() => {}, 1000)"],
			timeoutMs: 150,
		});
		expect(result.ok).toBe(false);
		expect(result.timedOut).toBe(true);
		expect(result.exitCode).toBeNull();
		expect(result.error).toBe("Command timed out after 150ms");
		expect(Date.now() - started).toBeLessThan(5_000);
	});

	it("truncates very large output", async () => {
		const small = new ProcessCommandRunner({maxOutputChars: 10});
		const result = await small.run({
			file: process.execPath,
			args: ["-e", "process.stdout.write(\"abcdefghijklmnopqrstuvwxyz\"); process.stderr.write(\"0123456789ABCDEF\")"],
			timeoutMs: 10_000,
		});
		expect(result.ok).toBe(true);
		expect(result.stdout).toBe("abcdefghij\n[output truncated]");
		expect(result.stderr).toBe("0123456789\n[output truncated]");
	});
});
