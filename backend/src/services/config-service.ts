import fs from "node:fs/promises";
import type {
	ConfigContentResponse,
	ConfigResetResponse,
	ConfigSaveResponse,
	ConfigSnapshotInfo,
	ConfigValidationResult,
	SnapshotDetail,
} from "@opencode-swarm-helper/shared";
import type {AppConfig} from "../config.js";
import {AppError, errorMessage} from "../errors.js";
import type {CommandRunner} from "../lib/command-runner.js";
import {atomicWriteFile} from "../lib/fs-utils.js";
import {Mutex} from "../lib/mutex.js";
import type {SnapshotStore} from "../lib/snapshot-store.js";
import type {ConfigValidationService} from "./config-validation-service.js";
import type {SystemService} from "./system-service.js";

export interface LoggerLike {
	info(obj: unknown, msg?: string): void;

	warn(obj: unknown, msg?: string): void;

	error(obj: unknown, msg?: string): void;
}

export interface ConfigServiceOptions {
	config: AppConfig;
	snapshots: SnapshotStore;
	validator: ConfigValidationService;
	system: SystemService;
	runner: CommandRunner;
	logger?: LoggerLike;
	mutex?: Mutex;
}

interface RawConfig {
	exists: boolean;
	content: string | null;
	modifiedAt: string | null;
}

function normalizeContent(content: string): string {
	return content.endsWith("\n") ? content : `${content}\n`;
}

export class ConfigService {
	private readonly config: AppConfig;
	private readonly snapshots: SnapshotStore;
	private readonly validator: ConfigValidationService;
	private readonly system: SystemService;
	private readonly runner: CommandRunner;
	private readonly logger?: LoggerLike;
	private readonly mutex: Mutex;

	constructor(options: ConfigServiceOptions) {
		this.config = options.config;
		this.snapshots = options.snapshots;
		this.validator = options.validator;
		this.system = options.system;
		this.runner = options.runner;
		this.logger = options.logger;
		this.mutex = options.mutex ?? new Mutex();
	}

	private async readRaw(): Promise<RawConfig> {
		try {
			const [content, stat] = await Promise.all([fs.readFile(this.config.configFile, "utf8"), fs.stat(this.config.configFile)]);
			return {exists: true, content, modifiedAt: stat.mtime.toISOString()};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				return {exists: false, content: null, modifiedAt: null};
			}
			throw error;
		}
	}

	/** Content + best-effort validation + snapshot list for the editor page. */
	async getContent(): Promise<ConfigContentResponse> {
		const [raw, snapshots] = await Promise.all([this.readRaw(), this.snapshots.list()]);
		const validation = raw.exists && raw.content !== null ? await this.validator.validate(raw.content) : null;
		return {
			exists: raw.exists,
			path: this.config.configFile,
			content: raw.content,
			modifiedAt: raw.modifiedAt,
			validation,
			snapshots,
		};
	}

	validate(content: string): Promise<ConfigValidationResult> {
		return this.validator.validate(content);
	}

	/**
	 * Validate, snapshot the current file, write the new content atomically, and
	 * restart OpenCode. Validation happens before taking the lock so a slow
	 * upstream never blocks unrelated reads.
	 */
	async save(content: string): Promise<ConfigSaveResponse> {
		const validation = await this.validator.validate(content);
		if (!validation.valid) {
			throw new AppError(422, "CONFIG_VALIDATION_FAILED", "Config failed validation and was not saved.", {validation});
		}

		return this.mutex.runExclusive(async () => {
			const snapshot = await this.snapshots.createFromFile(this.config.configFile);
			const normalized = normalizeContent(content);
			await atomicWriteFile(this.config.configFile, normalized);
			const stat = await fs.stat(this.config.configFile);
			const restart = await this.system.restartOpencode();
			if (!restart.ok) {
				this.logger?.warn(
					{command: restart.display, exitCode: restart.exitCode, timedOut: restart.timedOut},
					"Config saved, but restarting OpenCode failed",
				);
			}
			return {
				saved: true,
				path: this.config.configFile,
				content: normalized,
				modifiedAt: stat.mtime.toISOString(),
				validation,
				snapshot,
				restart,
			};
		});
	}

	/**
	 * Snapshot the current config, delete it, run `bunx opencode-swarm install`
	 * to generate the default config, then restart OpenCode. The restart result
	 * is returned even when it fails, matching config saves.
	 */
	async reset(): Promise<ConfigResetResponse> {
		return this.mutex.runExclusive(async () => {
			const snapshot = await this.snapshots.createFromFile(this.config.configFile);
			await fs.rm(this.config.configFile, {force: true});

			const install = await this.runner.run({
				file: this.config.bunxBin,
				args: [this.config.pluginName, "install"],
				cwd: this.config.homeDir,
				timeoutMs: this.config.installTimeoutMs,
			});

			if (!install.ok) {
				const restore = await this.restoreFromSnapshot(snapshot);
				throw new AppError(500, "RESET_INSTALL_FAILED", "opencode-swarm install failed after the config was removed.", {
					snapshot,
					install,
					restored: restore.restored,
					...(restore.error !== undefined ? {restoreError: restore.error} : {}),
				});
			}

			const config = await this.getContent();
			if (!config.exists) {
				throw new AppError(500, "RESET_NO_CONFIG", "opencode-swarm install completed but did not create opencode-swarm.json.", {
					snapshot,
					install,
				});
			}

			const restart = await this.system.restartOpencode();
			if (!restart.ok) {
				this.logger?.warn(
					{command: restart.display, exitCode: restart.exitCode, timedOut: restart.timedOut},
					"Config reset, but restarting OpenCode failed",
				);
			}

			return {reset: true, snapshot, install, restart, config};
		});
	}

	/** Best-effort restore of the previous config after a failed install. */
	private async restoreFromSnapshot(snapshot: ConfigSnapshotInfo | null): Promise<{restored: boolean; error?: string}> {
		if (snapshot === null) {
			return {restored: false};
		}
		try {
			const detail = await this.snapshots.read(snapshot.name);
			await atomicWriteFile(this.config.configFile, detail.content);
			return {restored: true};
		} catch (error) {
			const message = errorMessage(error);
			this.logger?.warn({snapshot: snapshot.name, restoreError: message}, "Failed to restore config from snapshot after install failure");
			return {restored: false, error: message};
		}
	}

	readSnapshot(name: string): Promise<SnapshotDetail> {
		return this.snapshots.read(name);
	}
}
