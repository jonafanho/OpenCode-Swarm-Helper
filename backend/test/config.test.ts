import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {ConfigError, loadConfig} from "../src/config.js";

const HOME = path.join(os.tmpdir(), "osh-config-test-home");

function baseEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
	return {HOME, OPENCODE_PASSWORD: "opencode-secret", ...extra};
}

describe("loadConfig", () => {
	it("applies secure defaults from only OPENCODE_PASSWORD", () => {
		const config = loadConfig(baseEnv());

		expect(config).toMatchObject({
			host: "127.0.0.1",
			port: 3000,
			logLevel: "info",
			homeDir: path.resolve(HOME),
			configDir: path.join(path.resolve(HOME), ".config", "opencode"),
			configFile: path.join(path.resolve(HOME), ".config", "opencode", "opencode-swarm.json"),
			snapshotDir: path.join(path.resolve(HOME), ".config", "opencode", "opencode-swarm-config-snapshots"),
			maxSnapshots: 3,
			opencodeUrl: "http://127.0.0.1:4096",
			opencodeUsername: "opencode",
			opencodePassword: "opencode-secret",
			schemaUrl: "https://unpkg.com/opencode-swarm/opencode-swarm.schema.json",
			schemaCacheTtlMs: 3_600_000,
			modelCacheTtlMs: 300_000,
			apiTimeoutMs: 20_000,
			generationTimeoutMs: 180_000,
			opencodeBin: "opencode",
			bunxBin: "bunx",
			pluginName: "opencode-swarm",
			commandTimeoutMs: 120_000,
			installTimeoutMs: 300_000,
			updateTimeoutMs: 600_000,
			systemctlUseSudo: true,
			opencodeServiceName: "opencode",
			generatorModelStrategy: "cheapest-paid",
			githubRepo: "anomalyco/opencode",
			githubToken: undefined,
			releaseCacheTtlMs: 600_000,
			npmRegistryUrl: "https://registry.npmjs.org",
			updateCheckEnabled: true,
			updateCheckIntervalMs: 600_000,
			dashboardAuthEnabled: true,
			dashboardUsername: "opencode",
			dashboardPassword: "opencode-secret",
		});
		// backend/test -> backend -> repository root/frontend/dist/browser
		expect(config.frontendDistDir).toBe(
			path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "frontend", "dist", "browser"),
		);
	});

	it("reads overrides and normalizes paths and URLs", () => {
		const config = loadConfig(
			baseEnv({
				PORT: "8080",
				HOST: "0.0.0.0",
				LOG_LEVEL: "debug",
				OPENCODE_CONFIG_DIR: path.join(HOME, "custom-config"),
				OPENCODE_SWARM_CONFIG_PATH: path.join(HOME, "elsewhere", "swarm.json"),
				OPENCODE_SWARM_SNAPSHOT_DIR: path.join(HOME, "backups"),
				CONFIG_SNAPSHOT_RETENTION: "5",
				OPENCODE_URL: "http://10.0.0.5:4096///",
				OPENCODE_USERNAME: "admin",
				OPENCODE_PASSWORD: "p@ss:word",
				OPENCODE_SWARM_SCHEMA_URL: "https://example.test/schema.json",
				SCHEMA_CACHE_TTL_MS: "1000",
				MODEL_CACHE_TTL_MS: "2000",
				OPENCODE_API_TIMEOUT_MS: "3000",
				GENERATION_TIMEOUT_MS: "4000",
				OPENCODE_BIN: "/usr/local/bin/opencode",
				BUNX_BIN: "/home/opencode/.bun/bin/bunx",
				OPENCODE_SWARM_PLUGIN_NAME: "opencode-swarm",
				COMMAND_TIMEOUT_MS: "5000",
				INSTALL_TIMEOUT_MS: "6000",
				UPDATE_TIMEOUT_MS: "7000",
				SYSTEMCTL_USE_SUDO: "false",
				OPENCODE_SERVICE_NAME: "opencode-server",
				GENERATOR_MODEL_STRATEGY: "selected",
				OPENCODE_GITHUB_REPO: "fork/opencode",
				GITHUB_TOKEN: "ghp_test",
				RELEASE_CACHE_TTL_MS: "8000",
				NPM_REGISTRY_URL: "https://registry.example.test/npm///",
				UPDATE_CHECK_ENABLED: "no",
				UPDATE_CHECK_INTERVAL_MS: "120000",
				DASHBOARD_AUTH_ENABLED: "off",
				DASHBOARD_USERNAME: "dash",
				DASHBOARD_PASSWORD: "dash-secret",
				FRONTEND_DIST_DIR: path.join(HOME, "frontend-build"),
			}),
		);

		expect(config).toMatchObject({
			port: 8080,
			host: "0.0.0.0",
			logLevel: "debug",
			configDir: path.resolve(HOME, "custom-config"),
			configFile: path.resolve(HOME, "elsewhere", "swarm.json"),
			snapshotDir: path.resolve(HOME, "backups"),
			maxSnapshots: 5,
			opencodeUrl: "http://10.0.0.5:4096",
			opencodeUsername: "admin",
			opencodePassword: "p@ss:word",
			schemaUrl: "https://example.test/schema.json",
			schemaCacheTtlMs: 1000,
			modelCacheTtlMs: 2000,
			apiTimeoutMs: 3000,
			generationTimeoutMs: 4000,
			opencodeBin: "/usr/local/bin/opencode",
			bunxBin: "/home/opencode/.bun/bin/bunx",
			commandTimeoutMs: 5000,
			installTimeoutMs: 6000,
			updateTimeoutMs: 7000,
			systemctlUseSudo: false,
			opencodeServiceName: "opencode-server",
			generatorModelStrategy: "selected",
			githubRepo: "fork/opencode",
			githubToken: "ghp_test",
			releaseCacheTtlMs: 8000,
			npmRegistryUrl: "https://registry.example.test/npm",
			updateCheckEnabled: false,
			updateCheckIntervalMs: 120000,
			dashboardAuthEnabled: false,
			dashboardUsername: "dash",
			dashboardPassword: "dash-secret",
			frontendDistDir: path.resolve(HOME, "frontend-build"),
		});
	});

	it("requires OPENCODE_PASSWORD and rejects malformed values", () => {
		expect(() => loadConfig({...baseEnv(), OPENCODE_PASSWORD: undefined})).toThrow(ConfigError);
		expect(() => loadConfig({...baseEnv(), OPENCODE_PASSWORD: undefined})).toThrow(/OPENCODE_PASSWORD is required/);
		expect(() => loadConfig({...baseEnv(), OPENCODE_PASSWORD: ""})).toThrow(/OPENCODE_PASSWORD is required/);

		const badEnvCases: Array<[Record<string, string>, RegExp]> = [
			[{OPENCODE_USERNAME: "a:b"}, /OPENCODE_USERNAME/],
			[{DASHBOARD_USERNAME: "a:b"}, /DASHBOARD_USERNAME/],
			[{PORT: "abc"}, /PORT must be an integer/],
			[{PORT: "70000"}, /PORT must be at most 65535/],
			[{PORT: "0"}, /PORT must be at least 1/],
			[{CONFIG_SNAPSHOT_RETENTION: "0"}, /CONFIG_SNAPSHOT_RETENTION must be at least 1/],
			[{SCHEMA_CACHE_TTL_MS: "0"}, /SCHEMA_CACHE_TTL_MS must be at least 1/],
			[{UPDATE_CHECK_INTERVAL_MS: "999"}, /UPDATE_CHECK_INTERVAL_MS must be at least 1000/],
			[{DASHBOARD_AUTH_ENABLED: "maybe"}, /DASHBOARD_AUTH_ENABLED must be a boolean/],
			[{UPDATE_CHECK_ENABLED: "maybe"}, /UPDATE_CHECK_ENABLED must be a boolean/],
			[{SYSTEMCTL_USE_SUDO: "2"}, /SYSTEMCTL_USE_SUDO must be a boolean/],
			[{OPENCODE_URL: "not a url"}, /OPENCODE_URL must be a valid/],
			[{OPENCODE_URL: "ftp://host"}, /OPENCODE_URL must use http or https/],
			[{OPENCODE_SWARM_SCHEMA_URL: "nope"}, /OPENCODE_SWARM_SCHEMA_URL must be a valid URL/],
			[{NPM_REGISTRY_URL: "nope"}, /NPM_REGISTRY_URL must be a valid URL/],
			[{GENERATOR_MODEL_STRATEGY: "fastest"}, /GENERATOR_MODEL_STRATEGY/],
			[{OPENCODE_GITHUB_REPO: "bad repo"}, /OPENCODE_GITHUB_REPO/],
			[{OPENCODE_GITHUB_REPO: "only-owner"}, /OPENCODE_GITHUB_REPO/],
		];
		for (const [extra, pattern] of badEnvCases) {
			expect(() => loadConfig(baseEnv(extra)), JSON.stringify(extra)).toThrow(ConfigError);
			expect(() => loadConfig(baseEnv(extra)), JSON.stringify(extra)).toThrow(pattern);
		}
	});

	it("accepts boolean synonyms", () => {
		for (const truthy of ["1", "true", "TRUE", "yes", "on"]) {
			expect(loadConfig(baseEnv({UPDATE_CHECK_ENABLED: truthy})).updateCheckEnabled).toBe(true);
			expect(loadConfig(baseEnv({DASHBOARD_AUTH_ENABLED: truthy})).dashboardAuthEnabled).toBe(true);
		}
		for (const falsy of ["0", "false", "False", "no", "off"]) {
			expect(loadConfig(baseEnv({UPDATE_CHECK_ENABLED: falsy})).updateCheckEnabled).toBe(false);
			expect(loadConfig(baseEnv({DASHBOARD_AUTH_ENABLED: falsy})).dashboardAuthEnabled).toBe(false);
		}
	});

	it("uses an explicit DASHBOARD_PASSWORD but falls back to the OpenCode password", () => {
		expect(loadConfig(baseEnv({DASHBOARD_PASSWORD: "dash-pw"})).dashboardPassword).toBe("dash-pw");
		expect(loadConfig(baseEnv({DASHBOARD_PASSWORD: ""})).dashboardPassword).toBe("opencode-secret");
	});
});
