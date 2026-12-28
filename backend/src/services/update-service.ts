import {type CommandResult, compareVersions, extractVersion, type OpenCodeUpdateInfo, type PluginUpdateInfo, type UpdateApplyResponse, type UpdateCheckResult, type UpdateStatusResponse} from "@opencode-swarm-helper/shared";
import type {AppConfig} from "../config.js";
import {AppError, errorMessage} from "../errors.js";
import {SingleFlightCache} from "../lib/async-cache.js";
import type {CommandRunner} from "../lib/command-runner.js";
import {Mutex} from "../lib/mutex.js";
import {stripAnsi, truncateText} from "../lib/text.js";
import type {LoggerLike} from "./config-service.js";
import type {SystemService} from "./system-service.js";

export interface ParsedPluginCheck {
	currentVersion: string | null;
	/** Second version on the matched line, usually the available version. */
	latestVersion: string | null;
	/** null means the output did not clearly say current or update-available. */
	updateAvailable: boolean | null;
	matchedLine: string | null;
}

const UPDATE_MARKER = /\bupdate available\b|\bupdates available\b|\bupdate\b|\bavailable\b|\boutdated\b|\bnewer\b|\bbehind\b|→|->/i;
const CURRENT_MARKER = /\((?:current|up to date|latest|installed)\)/i;

/**
 * Interpret the output of `opencode plugin check`, for example:
 *
 *   Server
 *     opencode-swarm <current> (current)
 *
 * A line for the same plugin showing an update marker such as
 * "(update available: <latest>)" or "<current> -> <latest>" marks an update available.
 */
export function parsePluginCheckOutput(output: string, pluginName: string): ParsedPluginCheck {
	const cleaned = stripAnsi(output).replace(/\r/g, "");
	const lines = cleaned
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);

	const escapedName = pluginName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const namePattern = new RegExp(`(?:^|[^\\w-])${escapedName}(?=$|[^\\w-])`, "i");
	const versionPattern = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/g;
	const versionsIn = (line: string): string[] => [...line.matchAll(versionPattern)].map((match) => match[1] as string);

	const matched = lines.filter((line) => namePattern.test(line));
	if (matched.length === 0) {
		return {currentVersion: null, latestVersion: null, updateAvailable: null, matchedLine: null};
	}

	const withMarker = matched.find((line) => UPDATE_MARKER.test(line));
	if (withMarker) {
		const versions = versionsIn(withMarker);
		return {
			currentVersion: versions[0] ?? null,
			latestVersion: versions[1] ?? null,
			updateAvailable: true,
			matchedLine: withMarker,
		};
	}

	const withVersion = matched.find((line) => versionsIn(line).length > 0);
	if (withVersion) {
		const versions = versionsIn(withVersion);
		const currentVersion = versions[0] ?? null;
		const latestVersion = versions[1] ?? null;
		let updateAvailable: boolean | null = null;
		if (CURRENT_MARKER.test(withVersion)) {
			updateAvailable = false;
		} else if (currentVersion !== null && latestVersion !== null) {
			try {
				updateAvailable = compareVersions(latestVersion, currentVersion) > 0;
			} catch {
				updateAvailable = null;
			}
		}
		return {currentVersion, latestVersion, updateAvailable, matchedLine: withVersion};
	}

	return {
		currentVersion: null,
		latestVersion: null,
		updateAvailable: CURRENT_MARKER.test(matched[0] ?? "") ? false : null,
		matchedLine: matched[0] ?? null,
	};
}

export function buildReleaseApiUrl(githubRepo: string): string {
	return `https://api.github.com/repos/${githubRepo}/releases/latest`;
}

export function buildNpmLatestUrl(registryUrl: string, packageName: string): string {
	const base = registryUrl.replace(/\/+$/, "");
	// Unscoped names need no escaping; scoped names use @scope%2fname which npm supports.
	const encoded = encodeURIComponent(packageName);
	return `${base}/${encoded}/latest`;
}

interface ReleaseInfo {
	version: string | null;
	tagName: string | null;
	htmlUrl: string | null;
	publishedAt: string | null;
}

export interface UpdateServiceOptions {
	config: AppConfig;
	runner: CommandRunner;
	system: SystemService;
	fetchImpl?: typeof fetch;
	now?: () => Date;
	logger?: LoggerLike;
	mutex?: Mutex;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks OpenCode + opencode-swarm versions, runs the periodic check, and
 * applies updates with the host's opencode CLI and systemctl.
 */
export class UpdateService {
	private readonly config: AppConfig;
	private readonly runner: CommandRunner;
	private readonly system: SystemService;
	private readonly fetchImpl: typeof fetch;
	private readonly now: () => Date;
	private readonly logger?: LoggerLike;
	private readonly mutex: Mutex;
	private readonly releaseCache: SingleFlightCache<ReleaseInfo>;

	private lastResult: UpdateCheckResult | null = null;
	private checking = false;
	private inflightCheck: Promise<UpdateCheckResult> | null = null;
	private lastAppliedAt: string | null = null;
	private timer: NodeJS.Timeout | undefined;

	constructor(options: UpdateServiceOptions) {
		this.config = options.config;
		this.runner = options.runner;
		this.system = options.system;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
		this.now = options.now ?? (() => new Date());
		this.logger = options.logger;
		this.mutex = options.mutex ?? new Mutex();
		this.releaseCache = new SingleFlightCache<ReleaseInfo>(
			this.config.releaseCacheTtlMs,
			() => this.now().getTime(),
		);
	}

	getStatus(): UpdateStatusResponse {
		return {
			result: this.lastResult,
			checking: this.checking,
			lastAppliedAt: this.lastAppliedAt,
			intervalMs: this.config.updateCheckIntervalMs,
		};
	}

	/** Start the periodic check plus one immediate background check. */
	start(): void {
		if (!this.config.updateCheckEnabled || this.timer) {
			return;
		}
		this.timer = setInterval(() => {
			void this.check().catch((error: unknown) => {
				this.logger?.error({err: errorMessage(error)}, "Periodic update check failed unexpectedly");
			});
		}, this.config.updateCheckIntervalMs);
		this.timer.unref?.();

		void this.check().catch((error: unknown) => {
			this.logger?.error({err: errorMessage(error)}, "Initial update check failed unexpectedly");
		});
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
		}
		this.timer = undefined;
	}

	/** Run both version checks. Concurrent callers share one in-flight check. */
	check(options: { refreshRelease?: boolean } = {}): Promise<UpdateCheckResult> {
		if (this.inflightCheck) {
			return this.inflightCheck;
		}

		this.checking = true;
		const run = this.performCheck(options.refreshRelease === true)
			.then((result) => {
				this.lastResult = result;
				return result;
			})
			.finally(() => {
				this.checking = false;
				this.inflightCheck = null;
			});

		this.inflightCheck = run;
		return run;
	}

	private async fetchRelease(force: boolean): Promise<ReleaseInfo> {
		return this.releaseCache.get(async () => {
			const url = buildReleaseApiUrl(this.config.githubRepo);
			let response: Response;
			try {
				response = await this.fetchImpl(url, {
					headers: {
						Accept: "application/vnd.github+json",
						"User-Agent": "opencode-swarm-helper",
						"X-GitHub-Api-Version": "2022-11-28",
						...(this.config.githubToken ? {Authorization: `Bearer ${this.config.githubToken}`} : {}),
					},
					signal: AbortSignal.timeout(this.config.apiTimeoutMs),
				});
			} catch (error) {
				throw new AppError(502, "RELEASE_FETCH_FAILED", `Could not reach GitHub releases API: ${errorMessage(error)}`);
			}

			const text = await response.text().catch(() => "");
			let payload: unknown;
			try {
				payload = text.length > 0 ? JSON.parse(text) : undefined;
			} catch {
				payload = undefined;
			}

			if (!response.ok) {
				const message = isRecord(payload) && typeof payload.message === "string" ? `: ${payload.message}` : "";
				throw new AppError(502, "RELEASE_FETCH_FAILED", `GitHub releases API returned HTTP ${response.status}${message}.`);
			}
			if (!isRecord(payload)) {
				throw new AppError(502, "RELEASE_FETCH_FAILED", "GitHub releases API returned an unexpected response.");
			}

			const tagName = typeof payload.tag_name === "string" ? payload.tag_name : null;
			const version = tagName === null ? null : extractVersion(tagName);
			if (version === null) {
				throw new AppError(502, "RELEASE_FETCH_FAILED", "GitHub latest release did not include a semantic version tag.", {
					tagName,
				});
			}
			return {
				version,
				tagName,
				htmlUrl: typeof payload.html_url === "string" ? payload.html_url : null,
				publishedAt: typeof payload.published_at === "string" ? payload.published_at : null,
			};
		}, {force});
	}

	private async fetchNpmLatestVersion(packageName: string): Promise<string | null> {
		const url = buildNpmLatestUrl(this.config.npmRegistryUrl, packageName);
		let response: Response;
		try {
			response = await this.fetchImpl(url, {
				headers: {Accept: "application/json", "User-Agent": "opencode-swarm-helper"},
				signal: AbortSignal.timeout(this.config.apiTimeoutMs),
			});
		} catch (error) {
			throw new AppError(502, "NPM_FETCH_FAILED", `Could not reach npm registry: ${errorMessage(error)}`);
		}
		if (!response.ok) {
			throw new AppError(502, "NPM_FETCH_FAILED", `npm registry returned HTTP ${response.status} for ${packageName}.`);
		}
		let payload: unknown;
		try {
			payload = await response.json();
		} catch (error) {
			throw new AppError(502, "NPM_FETCH_FAILED", `npm registry returned invalid JSON: ${errorMessage(error)}`);
		}
		if (!isRecord(payload) || typeof payload.version !== "string" || extractVersion(payload.version) === null) {
			throw new AppError(502, "NPM_FETCH_FAILED", `npm registry response for ${packageName} did not include a valid version.`);
		}
		return extractVersion(payload.version);
	}

	private async performCheck(refreshRelease: boolean): Promise<UpdateCheckResult> {
		const errors: string[] = [];

		const versionRun = this.runner.run({
			file: this.config.opencodeBin,
			args: ["--version"],
			cwd: this.config.homeDir,
			timeoutMs: this.config.commandTimeoutMs,
		});
		const pluginRun = this.runner.run({
			file: this.config.opencodeBin,
			args: ["plugin", "check"],
			cwd: this.config.homeDir,
			timeoutMs: this.config.commandTimeoutMs,
		});
		const releaseRun = this.fetchRelease(refreshRelease).catch((error: unknown) => {
			errors.push(errorMessage(error));
			return null;
		});

		const [versionResult, pluginResult, release] = await Promise.all([versionRun, pluginRun, releaseRun]);

		/* ---- OpenCode version ---- */
		let currentVersion: string | null = null;
		const versionText = versionResult.ok
			? versionResult.stdout.trim() || versionResult.stderr.trim()
			: `${versionResult.stdout}\n${versionResult.stderr}`;
		if (versionResult.ok) {
			currentVersion = extractVersion(versionText);
			if (currentVersion === null) {
				errors.push(`Could not read an OpenCode version from \`opencode --version\` output: ${truncateText(versionText.trim(), 200)}`);
			}
		} else {
			errors.push(`\`${versionResult.display}\` failed: ${versionResult.error ?? `exit code ${versionResult.exitCode ?? "unknown"}`}`);
		}

		const latestVersion = release?.version ?? null;
		let opencodeUpdateAvailable = false;
		if (currentVersion !== null && latestVersion !== null) {
			try {
				opencodeUpdateAvailable = compareVersions(latestVersion, currentVersion) > 0;
			} catch (error) {
				errors.push(`Could not compare OpenCode versions ${currentVersion} and ${latestVersion}: ${errorMessage(error)}`);
			}
		}

		const opencode: OpenCodeUpdateInfo = {
			currentVersion,
			latestVersion,
			updateAvailable: opencodeUpdateAvailable,
			releaseUrl: release?.htmlUrl ?? null,
			releasePublishedAt: release?.publishedAt ?? null,
		};

		/* ---- opencode-swarm plugin version ---- */
		const pluginOutputRaw = [pluginResult.stdout, pluginResult.stderr].filter((part) => part.trim().length > 0).join("\n");
		const pluginOutput = stripAnsi(pluginOutputRaw)
			.replace(/\r/g, "")
			.split("\n")
			.map((line) => line.replace(/\s+$/, ""))
			.join("\n")
			.trim();
		const parsed = parsePluginCheckOutput(pluginOutput, this.config.pluginName);

		if (!pluginResult.ok) {
			errors.push(
				`\`${pluginResult.display}\` failed: ${pluginResult.error ?? `exit code ${pluginResult.exitCode ?? "unknown"}`}`,
			);
		}

		let pluginCurrent = parsed.currentVersion;
		let pluginLatest = parsed.latestVersion;
		let pluginUpdateAvailable = parsed.updateAvailable;

		if (pluginResult.ok && pluginCurrent === null) {
			errors.push(`Could not find installed "${this.config.pluginName}" version in \`opencode plugin check\` output.`);
		}

		if (pluginResult.ok && pluginCurrent !== null && (pluginUpdateAvailable === null || pluginLatest === null)) {
			// The check output is ambiguous about the newest version; fall back to npm.
			try {
				const registryVersion = await this.fetchNpmLatestVersion(this.config.pluginName);
				if (pluginLatest === null) {
					pluginLatest = registryVersion;
				}
				if (pluginUpdateAvailable === null && registryVersion !== null) {
					pluginUpdateAvailable = compareVersions(registryVersion, pluginCurrent) > 0;
				}
			} catch (error) {
				if (pluginUpdateAvailable === null) {
					errors.push(`Could not determine whether "${this.config.pluginName}" has an update: ${errorMessage(error)}`);
				}
			}
		}

		if (pluginUpdateAvailable === true && pluginCurrent !== null && pluginLatest !== null) {
			try {
				const latestIsNewer = compareVersions(pluginLatest, pluginCurrent) > 0;
				if (!latestIsNewer) {
					pluginUpdateAvailable = false;
				}
			} catch (error) {
				errors.push(`Could not compare plugin versions: ${errorMessage(error)}`);
			}
		}

		const plugin: PluginUpdateInfo = {
			name: this.config.pluginName,
			currentVersion: pluginCurrent,
			latestVersion: pluginLatest,
			updateAvailable: pluginUpdateAvailable === true,
			output: truncateText(pluginOutput, 20_000),
		};

		return {
			ok: errors.length === 0,
			checkedAt: this.now().toISOString(),
			hasUpdates: opencode.updateAvailable || plugin.updateAvailable,
			opencode,
			plugin,
			errors,
		};
	}

	/**
	 * Check, then run `opencode update`, `opencode plugin update <plugin>`, and
	 * restart OpenCode. If the check confirms everything is current, no commands
	 * run. If the check could not determine status (errors), the commands are
	 * still attempted so a broken check cannot block updating. The restart is
	 * skipped when both update commands fail.
	 */
	async applyUpdates(): Promise<UpdateApplyResponse> {
		return this.mutex.tryRunExclusive(async () => {
			const before = await this.check({refreshRelease: true});

			if (before.errors.length === 0 && !before.hasUpdates) {
				return {
					ok: true,
					updated: false,
					before,
					steps: [],
					restart: null,
					appliedAt: null,
					message: "OpenCode and opencode-swarm are already up to date.",
				};
			}

			const steps: CommandResult[] = [];
			const opencodeUpdate = await this.runner.run({
				file: this.config.opencodeBin,
				args: ["update"],
				cwd: this.config.homeDir,
				timeoutMs: this.config.updateTimeoutMs,
			});
			steps.push(opencodeUpdate);
			const pluginUpdate = await this.runner.run({
				file: this.config.opencodeBin,
				args: ["plugin", "update", this.config.pluginName],
				cwd: this.config.homeDir,
				timeoutMs: this.config.updateTimeoutMs,
			});
			steps.push(pluginUpdate);

			const anyUpdateSucceeded = opencodeUpdate.ok || pluginUpdate.ok;
			const restart = anyUpdateSucceeded ? await this.system.restartOpencode() : null;
			if (restart) {
				steps.push(restart);
			}

			const ok = steps.every((step) => step.ok);
			const appliedAt = ok ? this.now().toISOString() : null;
			if (ok) {
				this.lastAppliedAt = appliedAt;
				// Old versions no longer describe the host; make the next status view check again.
				this.lastResult = null;
			}

			const failed = steps.filter((step) => !step.ok);
			const failedSummary = `${failed.length} failed command${failed.length === 1 ? "" : "s"}: ${failed
				.map((step) => step.display)
				.join(", ")}`;
			const message = ok
				? before.hasUpdates
					? "Updates applied and OpenCode restarted."
					: "Update commands completed and OpenCode restarted (the previous check was inconclusive)."
				: restart === null
					? `Update commands failed, so OpenCode restart was skipped (${failedSummary}).`
					: `Update finished with ${failedSummary}.`;

			return {
				ok,
				updated: ok,
				before,
				steps,
				restart,
				appliedAt,
				message,
			};
		}, "UPDATE_IN_PROGRESS");
	}
}
