import {spawn} from "node:child_process";
import {performance} from "node:perf_hooks";
import type {CommandResult} from "@opencode-swarm-helper/shared";

export interface CommandSpec {
	file: string;
	args: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	timeoutMs: number;
}

export interface CommandRunner {
	run(spec: CommandSpec): Promise<CommandResult>;
}

export interface ProcessCommandRunnerOptions {
	now?: () => Date;
	maxOutputChars?: number;
	/** Grace period between SIGTERM and SIGKILL after a timeout. */
	killGraceMs?: number;
}

const DEFAULT_MAX_OUTPUT_CHARS = 200_000;

/**
 * Human-readable command rendering for logs and UI only. Execution always
 * uses spawn(file, args) with shell disabled.
 */
export function formatCommand(file: string, args: readonly string[]): string {
	const quote = (part: string): string => (/^[\w./:@%+=,-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`);
	return [file, ...args].map(quote).join(" ");
}

export class ProcessCommandRunner implements CommandRunner {
	private readonly now: () => Date;
	private readonly maxOutputChars: number;
	private readonly killGraceMs: number;

	constructor(options: ProcessCommandRunnerOptions = {}) {
		this.now = options.now ?? (() => new Date());
		this.maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
		this.killGraceMs = options.killGraceMs ?? 2_000;
	}

	run(spec: CommandSpec): Promise<CommandResult> {
		const startedAt = this.now().toISOString();
		const started = performance.now();
		const display = formatCommand(spec.file, spec.args);

		return new Promise<CommandResult>((resolve) => {
			let stdout = "";
			let stderr = "";
			let stdoutTruncated = false;
			let stderrTruncated = false;
			let timedOut = false;
			let settled = false;
			let spawnError: string | undefined;
			let timeoutTimer: NodeJS.Timeout | undefined;
			let killTimer: NodeJS.Timeout | undefined;
			let child: ReturnType<typeof spawn>;

			const append = (current: string, chunk: string, truncated: boolean): [string, boolean] => {
				if (truncated) {
					return [current, true];
				}
				if (current.length + chunk.length <= this.maxOutputChars) {
					return [current + chunk, false];
				}
				return [current + chunk.slice(0, Math.max(0, this.maxOutputChars - current.length)), true];
			};

			const finish = (exitCode: number | null): void => {
				if (settled) {
					return;
				}
				settled = true;
				if (timeoutTimer) {
					clearTimeout(timeoutTimer);
				}
				if (killTimer) {
					clearTimeout(killTimer);
				}

				const error = spawnError ?? (timedOut ? `Command timed out after ${spec.timeoutMs}ms` : undefined);
				const finalStdout = stdoutTruncated ? `${stdout}\n[output truncated]` : stdout;
				const finalStderr = stderrTruncated ? `${stderr}\n[output truncated]` : stderr;

				resolve({
					command: spec.file,
					args: [...spec.args],
					display,
					ok: spawnError === undefined && !timedOut && exitCode === 0,
					exitCode,
					stdout: finalStdout,
					stderr: finalStderr,
					timedOut,
					durationMs: Math.round(performance.now() - started),
					startedAt,
					finishedAt: this.now().toISOString(),
					...(error !== undefined ? {error} : {}),
				});
			};

			try {
				child = spawn(spec.file, spec.args, {
					cwd: spec.cwd,
					env: spec.env ?? process.env,
					shell: false,
					windowsHide: true,
					stdio: ["ignore", "pipe", "pipe"],
				});
			} catch (error) {
				spawnError = error instanceof Error ? error.message : String(error);
				finish(null);
				return;
			}

			child.stdout?.setEncoding("utf8");
			child.stderr?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
				[stdout, stdoutTruncated] = append(stdout, chunk, stdoutTruncated);
			});
			child.stderr?.on("data", (chunk: string) => {
				[stderr, stderrTruncated] = append(stderr, chunk, stderrTruncated);
			});
			child.on("error", (error: Error) => {
				spawnError = error.message;
				finish(null);
			});
			child.on("close", (code: number | null) => {
				finish(code);
			});

			timeoutTimer = setTimeout(() => {
				timedOut = true;
				child.kill("SIGTERM");
				killTimer = setTimeout(() => {
					if (!settled) {
						child.kill("SIGKILL");
					}
				}, this.killGraceMs);
				killTimer.unref?.();
			}, spec.timeoutMs);
			timeoutTimer.unref?.();
		});
	}
}
