import {afterEach, describe, expect, it, vi} from "vitest";
import type {AppConfig} from "../src/config.js";
import {SystemService} from "../src/services/system-service.js";
import {buildNpmLatestUrl, buildReleaseApiUrl, type ParsedPluginCheck, parsePluginCheckOutput, UpdateService} from "../src/services/update-service.js";
import {createUpstreamFetch, createUpstreamState, FakeCommandRunner, fakeFetch, makeTestConfig, type UpstreamState} from "./helpers.js";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const CURRENT_PLUGIN_OUTPUT = "Server\n  opencode-swarm 3.4.5 (current)\n";
const UPDATE_PLUGIN_OUTPUT = "Server\n  opencode-swarm 3.4.5 (update available)\n";

function parsed(overrides: Partial<ParsedPluginCheck>): ParsedPluginCheck {
	return {currentVersion: null, latestVersion: null, updateAvailable: null, matchedLine: null, ...overrides};
}

describe("parsePluginCheckOutput", () => {
	it("reads the current version from the documented output", () => {
		expect(parsePluginCheckOutput(CURRENT_PLUGIN_OUTPUT, "opencode-swarm")).toEqual(
			parsed({currentVersion: "3.4.5", updateAvailable: false, matchedLine: "opencode-swarm 3.4.5 (current)"}),
		);
	});

	it("detects update markers and any version printed with them", () => {
		expect(parsePluginCheckOutput(UPDATE_PLUGIN_OUTPUT, "opencode-swarm")).toEqual(
			parsed({currentVersion: "3.4.5", updateAvailable: true, matchedLine: "opencode-swarm 3.4.5 (update available)"}),
		);
		expect(parsePluginCheckOutput("Server\n  opencode-swarm 3.4.5 (update available: 3.5.0)", "opencode-swarm")).toEqual(
			parsed({
				currentVersion: "3.4.5",
				latestVersion: "3.5.0",
				updateAvailable: true,
				matchedLine: "opencode-swarm 3.4.5 (update available: 3.5.0)",
			}),
		);
		expect(parsePluginCheckOutput("Server\n  opencode-swarm 3.4.5 -> 3.5.0", "opencode-swarm")).toEqual(
			parsed({currentVersion: "3.4.5", latestVersion: "3.5.0", updateAvailable: true, matchedLine: "opencode-swarm 3.4.5 -> 3.5.0"}),
		);
		expect(parsePluginCheckOutput("Server\n  opencode-swarm 3.4.5 (outdated)", "opencode-swarm")).toEqual(
			parsed({currentVersion: "3.4.5", updateAvailable: true, matchedLine: "opencode-swarm 3.4.5 (outdated)"}),
		);
	});

	it("strips ANSI color codes and tolerates @ scoped formatting and case changes", () => {
		expect(
			parsePluginCheckOutput("\u001b[1mServer\u001b[0m\n  \u001b[36mopencode-swarm@3.4.5\u001b[0m \u001b[32m(current)\u001b[0m\n", "opencode-swarm"),
		).toEqual(parsed({currentVersion: "3.4.5", updateAvailable: false, matchedLine: "opencode-swarm@3.4.5 (current)"}));
		expect(parsePluginCheckOutput("  OpenCode-Swarm 3.4.5 (current)", "opencode-swarm").updateAvailable).toBe(false);
	});

	it("returns an inconclusive result when the line lacks a marker or version", () => {
		expect(parsePluginCheckOutput("Server\n  opencode-swarm 3.4.5", "opencode-swarm")).toEqual(
			parsed({currentVersion: "3.4.5", updateAvailable: null, matchedLine: "opencode-swarm 3.4.5"}),
		);
		expect(parsePluginCheckOutput("Server\n  opencode-swarm (current)", "opencode-swarm")).toEqual(
			parsed({updateAvailable: false, matchedLine: "opencode-swarm (current)"}),
		);
	});

	it("matches the plugin name exactly, not as a prefix of another plugin", () => {
		expect(parsePluginCheckOutput("Server\n  opencode-swarm-helper 1.0.0 (current)", "opencode-swarm")).toEqual(parsed({}));
		expect(parsePluginCheckOutput("Server\n  other-plugin 2.0.0 (current)", "opencode-swarm")).toEqual(parsed({}));
		expect(parsePluginCheckOutput("", "opencode-swarm")).toEqual(parsed({}));
	});

	it("prefers an update-available line when the plugin appears in multiple sections", () => {
		const multi = "Project\n  opencode-swarm 3.4.5 (current)\nServer\n  opencode-swarm 3.4.5 (update available)\n";
		const result = parsePluginCheckOutput(multi, "opencode-swarm");
		expect(result.updateAvailable).toBe(true);
		expect(result.matchedLine).toBe("opencode-swarm 3.4.5 (update available)");
	});
});

describe("update URL builders", () => {
	it("builds GitHub and npm registry URLs", () => {
		expect(buildReleaseApiUrl("anomalyco/opencode")).toBe("https://api.github.com/repos/anomalyco/opencode/releases/latest");
		expect(buildNpmLatestUrl("https://registry.npmjs.org/", "opencode-swarm")).toBe("https://registry.npmjs.org/opencode-swarm/latest");
		expect(buildNpmLatestUrl("https://registry.example.test/npm", "@scope/pkg")).toBe("https://registry.example.test/npm/%40scope%2Fpkg/latest");
	});
});

interface RunnerOptions {
	opencodeVersion?: string;
	versionOk?: boolean;
	pluginCheck?: string;
	checkOk?: boolean;
	updateOk?: boolean;
	pluginUpdateOk?: boolean;
	restartOk?: boolean;
}

function makeRunner(options: RunnerOptions = {}): FakeCommandRunner {
	const pluginCheckOk = options.checkOk ?? true;
	return new FakeCommandRunner((spec) => {
		if (spec.file === "opencode" && spec.args.length === 1 && spec.args[0] === "--version") {
			return {ok: options.versionOk ?? true, stdout: options.opencodeVersion ?? "opencode v1.2.3\n"};
		}
		if (spec.file === "opencode" && spec.args.length === 2 && spec.args[0] === "plugin" && spec.args[1] === "check") {
			return {ok: pluginCheckOk, stdout: pluginCheckOk ? (options.pluginCheck ?? CURRENT_PLUGIN_OUTPUT) : "", stderr: pluginCheckOk ? "" : "check failed"};
		}
		if (spec.file === "opencode" && spec.args.length === 1 && spec.args[0] === "update") {
			return {ok: options.updateOk ?? true, stdout: "opencode updated"};
		}
		if (spec.file === "opencode" && spec.args.length === 3 && spec.args[0] === "plugin" && spec.args[1] === "update") {
			return {ok: options.pluginUpdateOk ?? true, stdout: "plugin updated"};
		}
		if (spec.file === "sudo" || spec.file === "systemctl") {
			return {ok: options.restartOk ?? true};
		}
		return {ok: false, stderr: `unexpected command ${spec.file} ${spec.args.join(" ")}`};
	});
}

async function makeService(
	state: UpstreamState = createUpstreamState(),
	runner = makeRunner(),
	configOverrides: Partial<AppConfig> = {},
): Promise<{ service: UpdateService; config: AppConfig; runner: FakeCommandRunner }> {
	const config = await makeTestConfig({updateCheckEnabled: false, ...configOverrides});
	const system = new SystemService({runner, config});
	const service = new UpdateService({
		config,
		runner,
		system,
		fetchImpl: createUpstreamFetch(state),
		now: () => NOW,
	});
	return {service, config, runner};
}

describe("UpdateService.check", () => {
	it("reports everything current when versions match", async () => {
		const state = createUpstreamState();
		const {service, config, runner} = await makeService(state);
		const result = await service.check();

		expect(result).toEqual({
			ok: true,
			checkedAt: NOW.toISOString(),
			hasUpdates: false,
			opencode: {
				currentVersion: "1.2.3",
				latestVersion: "1.2.3",
				updateAvailable: false,
				releaseUrl: "https://github.com/anomalyco/opencode/releases/tag/v1.2.3",
				releasePublishedAt: "2026-12-20T00:00:00Z",
			},
			plugin: {
				name: "opencode-swarm",
				currentVersion: "3.4.5",
				// Filled from npm because the check output does not print the newest version.
				latestVersion: "3.5.0",
				updateAvailable: false,
				output: "Server\n  opencode-swarm 3.4.5 (current)",
			},
			errors: [],
		});

		expect(result.opencode.releaseUrl).toBe("https://github.com/anomalyco/opencode/releases/tag/v1.2.3");
		expect(state.githubRequests).toBe(1);
		expect(state.npmRequests).toBe(1);
		expect(runner.calls.map((call) => call.args.join(" "))).toEqual(["--version", "plugin check"]);
		expect(runner.calls.every((call) => call.cwd === config.homeDir)).toBe(true);
		expect(service.getStatus()).toEqual({
			result,
			checking: false,
			lastAppliedAt: null,
			intervalMs: config.updateCheckIntervalMs,
		});
	});

	it("detects OpenCode and plugin updates", async () => {
		const state = createUpstreamState({releaseTag: "v1.2.4"});
		const runner = makeRunner({opencodeVersion: "opencode v1.2.3\n", pluginCheck: UPDATE_PLUGIN_OUTPUT});
		const {service} = await makeService(state, runner);
		const result = await service.check();

		expect(result.ok).toBe(true);
		expect(result.errors).toEqual([]);
		expect(result.hasUpdates).toBe(true);
		expect(result.opencode.currentVersion).toBe("1.2.3");
		expect(result.opencode.latestVersion).toBe("1.2.4");
		expect(result.opencode.updateAvailable).toBe(true);
		expect(result.plugin.updateAvailable).toBe(true);
		expect(result.plugin.latestVersion).toBe("3.5.0");
	});

	it("uses an explicit latest version from plugin check without calling npm", async () => {
		const state = createUpstreamState();
		const runner = makeRunner({pluginCheck: "Server\n  opencode-swarm 3.4.5 (update available: 3.5.0)\n"});
		const {service} = await makeService(state, runner);
		const result = await service.check();
		expect(result.plugin).toMatchObject({currentVersion: "3.4.5", latestVersion: "3.5.0", updateAvailable: true});
		expect(state.npmRequests).toBe(0);
	});

	it("falls back to npm when the plugin check output has no marker", async () => {
		const state = createUpstreamState({npmVersion: "3.5.0"});
		const runner = makeRunner({pluginCheck: "Server\n  opencode-swarm 3.4.5\n"});
		const {service} = await makeService(state, runner);
		const result = await service.check();
		expect(result.ok).toBe(true);
		expect(result.plugin).toMatchObject({currentVersion: "3.4.5", latestVersion: "3.5.0", updateAvailable: true});
		expect(result.hasUpdates).toBe(true);
		expect(state.npmRequests).toBe(1);
	});

	it("caches GitHub release info unless a refresh is requested, and shares in-flight checks", async () => {
		const state = createUpstreamState();
		const {service, runner} = await makeService(state);

		const [first, second] = await Promise.all([service.check(), service.check()]);
		expect(first).toBe(second);
		// One deduplicated check: 2 CLI commands total, not 4.
		expect(runner.calls).toHaveLength(2);
		expect(state.githubRequests).toBe(1);

		await service.check();
		expect(state.githubRequests).toBe(1);

		await service.check({refreshRelease: true});
		expect(state.githubRequests).toBe(2);
	});

	it("collects errors when commands, GitHub, and npm all fail", async () => {
		const state = createUpstreamState({releaseStatus: 500, npmStatus: 503});
		const runner = makeRunner({versionOk: false, checkOk: false});
		const {service} = await makeService(state, runner);
		const result = await service.check();

		expect(result.ok).toBe(false);
		expect(result.hasUpdates).toBe(false);
		expect(result.opencode).toMatchObject({currentVersion: null, latestVersion: null, updateAvailable: false});
		expect(result.plugin).toMatchObject({currentVersion: null, latestVersion: null, updateAvailable: false});
		expect(result.errors).toEqual(
			expect.arrayContaining([
				expect.stringContaining("GitHub releases API returned HTTP 500"),
				expect.stringContaining("opencode --version"),
				expect.stringContaining("opencode plugin check"),
			]),
		);
		expect(result.errors).toHaveLength(3);
	});

	it("reports an error when an ambiguous plugin check cannot be resolved via npm", async () => {
		const state = createUpstreamState({npmStatus: 500});
		const runner = makeRunner({pluginCheck: "Server\n  opencode-swarm 3.4.5\n"});
		const {service} = await makeService(state, runner);
		const result = await service.check();

		expect(result.ok).toBe(false);
		expect(result.plugin.updateAvailable).toBe(false);
		expect(result.plugin.currentVersion).toBe("3.4.5");
		expect(result.errors).toEqual([expect.stringContaining("Could not determine whether \"opencode-swarm\" has an update")]);
	});

	it("reports an error when plugin check output has no installed version", async () => {
		const state = createUpstreamState();
		const runner = makeRunner({pluginCheck: "Server\n  opencode-swarm (current)\n"});
		const {service} = await makeService(state, runner);
		const result = await service.check();
		expect(result.ok).toBe(false);
		expect(result.errors).toEqual([expect.stringContaining("Could not find installed \"opencode-swarm\" version")]);
	});

	it("treats non-semver CLI output and unmatched release tags as errors", async () => {
		const state = createUpstreamState({releaseTag: "latest"});
		const runner = makeRunner({opencodeVersion: "opencode nightly\n"});
		const {service} = await makeService(state, runner);
		const result = await service.check();
		expect(result.ok).toBe(false);
		expect(result.opencode.currentVersion).toBeNull();
		expect(result.opencode.latestVersion).toBeNull();
		expect(result.errors.some((error) => error.includes("semantic version"))).toBe(true);
		expect(result.errors.some((error) => error.includes("`opencode --version`"))).toBe(true);
	});
});

describe("UpdateService.applyUpdates", () => {
	it("runs opencode update, plugin update, and the systemd restart in order", async () => {
		const state = createUpstreamState({releaseTag: "v1.2.4"});
		const runner = makeRunner({opencodeVersion: "opencode v1.2.3\n", pluginCheck: UPDATE_PLUGIN_OUTPUT});
		const {service, config} = await makeService(state, runner);

		const result = await service.applyUpdates();

		expect(result.ok).toBe(true);
		expect(result.updated).toBe(true);
		expect(result.before.hasUpdates).toBe(true);
		expect(result.appliedAt).toBe(NOW.toISOString());
		expect(result.message).toBe("Updates applied and OpenCode restarted.");
		expect(result.steps.map((step) => step.display)).toEqual([
			"opencode update",
			"opencode plugin update opencode-swarm",
			"sudo -n systemctl restart opencode",
		]);
		expect(result.restart).toBe(result.steps[2]);

		const updateCalls = runner.calls.filter((call) => call.args[0] === "update" || call.args[1] === "update");
		expect(updateCalls).toHaveLength(2);
		expect(updateCalls.every((call) => call.cwd === config.homeDir && call.timeoutMs === config.updateTimeoutMs)).toBe(true);
		expect(runner.calls.filter((call) => call.file === "sudo")).toHaveLength(1);

		expect(service.getStatus()).toEqual({
			result: null,
			checking: false,
			lastAppliedAt: NOW.toISOString(),
			intervalMs: config.updateCheckIntervalMs,
		});
	});

	it("does not run any commands when everything is already up to date", async () => {
		const state = createUpstreamState();
		const runner = makeRunner();
		const {service} = await makeService(state, runner);

		const result = await service.applyUpdates();

		expect(result).toMatchObject({
			ok: true,
			updated: false,
			steps: [],
			restart: null,
			appliedAt: null,
			message: "OpenCode and opencode-swarm are already up to date.",
		});
		expect(result.before.hasUpdates).toBe(false);
		expect(runner.calls.map((call) => call.args.join(" "))).toEqual(["--version", "plugin check"]);
		expect(service.getStatus().lastAppliedAt).toBeNull();
	});

	it("still attempts updates when the check was inconclusive", async () => {
		const state = createUpstreamState({releaseStatus: 500, npmStatus: 500});
		const runner = makeRunner({versionOk: false, checkOk: false});
		const {service} = await makeService(state, runner);

		const result = await service.applyUpdates();

		expect(result.ok).toBe(true);
		expect(result.updated).toBe(true);
		expect(result.before.ok).toBe(false);
		expect(result.steps).toHaveLength(3);
		expect(result.message).toBe("Update commands completed and OpenCode restarted (the previous check was inconclusive).");
	});

	it("uses systemctl directly when sudo is disabled", async () => {
		const state = createUpstreamState({releaseTag: "v1.2.4"});
		const runner = makeRunner();
		const {service} = await makeService(state, runner, {systemctlUseSudo: false});

		const result = await service.applyUpdates();
		expect(result.ok).toBe(true);
		expect(result.steps[2]!.display).toBe("systemctl restart opencode");
	});

	it("reports failed steps while still running later commands", async () => {
		const state = createUpstreamState({releaseTag: "v1.2.4"});
		const runner = makeRunner({updateOk: false, pluginUpdateOk: true, restartOk: true});
		const {service} = await makeService(state, runner);

		const result = await service.applyUpdates();

		expect(result.ok).toBe(false);
		expect(result.updated).toBe(false);
		expect(result.appliedAt).toBeNull();
		expect(result.steps.map((step) => step.ok)).toEqual([false, true, true]);
		expect(result.steps[0]!.exitCode).toBe(1);
		expect(result.message).toBe("Update finished with 1 failed command: opencode update.");
		expect(service.getStatus().lastAppliedAt).toBeNull();
		expect(service.getStatus().result).not.toBeNull();
		// The check calls (version + plugin check) precede the three update commands.
		expect(runner.calls.map((call) => call.args.join(" "))).toEqual([
			"--version",
			"plugin check",
			"update",
			"plugin update opencode-swarm",
			"-n systemctl restart opencode",
		]);
	});

	it("skips the restart when both update commands fail", async () => {
		const state = createUpstreamState({releaseTag: "v1.2.4"});
		const runner = makeRunner({updateOk: false, pluginUpdateOk: false});
		const {service} = await makeService(state, runner);

		const result = await service.applyUpdates();

		expect(result.ok).toBe(false);
		expect(result.updated).toBe(false);
		expect(result.appliedAt).toBeNull();
		expect(result.restart).toBeNull();
		expect(result.steps.map((step) => step.display)).toEqual([
			"opencode update",
			"opencode plugin update opencode-swarm",
		]);
		expect(result.steps.map((step) => step.ok)).toEqual([false, false]);
		expect(result.message).toBe(
			"Update commands failed, so OpenCode restart was skipped (2 failed commands: opencode update, opencode plugin update opencode-swarm).",
		);
		expect(runner.calls.filter((call) => call.file === "sudo" || call.file === "systemctl")).toHaveLength(0);
		expect(service.getStatus().lastAppliedAt).toBeNull();
		expect(service.getStatus().result).not.toBeNull();
	});
});

describe("UpdateService scheduler", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("checks immediately on start, then on the configured interval until stopped", async () => {
		vi.useFakeTimers();
		const state = createUpstreamState();
		const runner = makeRunner();
		const {service, config} = await makeService(state, runner, {
			updateCheckEnabled: true,
			updateCheckIntervalMs: 60_000,
		});

		service.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(service.getStatus().result).not.toBeNull();
		expect(runner.callsFor("opencode", ["plugin", "check"])).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(60_000);
		expect(runner.callsFor("opencode", ["plugin", "check"])).toHaveLength(2);

		await vi.advanceTimersByTimeAsync(60_000);
		expect(runner.callsFor("opencode", ["plugin", "check"])).toHaveLength(3);
		// Release info is cached across scheduled checks (TTL > interval).
		expect(state.githubRequests).toBe(1);

		service.stop();
		await vi.advanceTimersByTimeAsync(300_000);
		expect(runner.callsFor("opencode", ["plugin", "check"])).toHaveLength(3);
		expect(service.getStatus().intervalMs).toBe(config.updateCheckIntervalMs);
	});

	it("does not schedule checks when polling is disabled", async () => {
		vi.useFakeTimers();
		const {service, runner} = await makeService(createUpstreamState(), makeRunner(), {updateCheckEnabled: false});
		service.start();
		await vi.advanceTimersByTimeAsync(1_200_000);
		expect(runner.calls).toHaveLength(0);
		expect(service.getStatus().result).toBeNull();
	});

	it("uses the injected fetch directly for release-info edge cases", async () => {
		const state = createUpstreamState({releaseTag: "v1.2.4"});
		const runner = makeRunner();
		const config = await makeTestConfig({updateCheckEnabled: false});
		const customFetch = fakeFetch(async (url, init) => {
			if (url !== "https://api.github.com/repos/anomalyco/opencode/releases/latest") {
				throw new Error("unexpected URL");
			}
			expect(new Headers(init?.headers).get("user-agent")).toBe("opencode-swarm-helper");
			return new Response(
				JSON.stringify({
					tag_name: state.releaseTag,
					html_url: null,
					published_at: null,
				}),
				{status: 200},
			);
		});
		const service = new UpdateService({
			config: {...config, githubToken: "test-token"},
			runner,
			system: new SystemService({runner, config}),
			fetchImpl: customFetch,
			now: () => NOW,
		});
		const result = await service.check();
		expect(result.opencode).toMatchObject({latestVersion: "1.2.4", releaseUrl: null, releasePublishedAt: null});
		expect(result.errors).toEqual([]);
	});
});
