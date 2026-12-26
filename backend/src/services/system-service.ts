import type {CommandResult} from "@opencode-swarm-helper/shared";
import type {AppConfig} from "../config.js";
import type {CommandRunner} from "../lib/command-runner.js";

export interface SystemServiceOptions {
	runner: CommandRunner;
	config: Pick<AppConfig, "systemctlUseSudo" | "opencodeServiceName" | "commandTimeoutMs">;
}

/** Privileged OpenCode host operations. Arguments are fixed, never shell-interpolated. */
export class SystemService {
	private readonly runner: CommandRunner;
	private readonly config: SystemServiceOptions["config"];

	constructor(options: SystemServiceOptions) {
		this.runner = options.runner;
		this.config = options.config;
	}

	restartOpencode(): Promise<CommandResult> {
		if (this.config.systemctlUseSudo) {
			return this.runner.run({
				file: "sudo",
				args: ["-n", "systemctl", "restart", this.config.opencodeServiceName],
				timeoutMs: this.config.commandTimeoutMs,
			});
		}
		return this.runner.run({
			file: "systemctl",
			args: ["restart", this.config.opencodeServiceName],
			timeoutMs: this.config.commandTimeoutMs,
		});
	}
}
