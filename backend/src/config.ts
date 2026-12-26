import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import type {GeneratorModelStrategy} from "@opencode-swarm-helper/shared";

export const SERVICE_NAME = "opencode-swarm-helper";
export const SERVICE_VERSION = "0.1.0";

export interface AppConfig {
	host: string;
	port: number;
	logLevel: string;

	homeDir: string;
	configDir: string;
	configFile: string;
	snapshotDir: string;
	maxSnapshots: number;

	opencodeUrl: string;
	opencodeUsername: string;
	opencodePassword: string;

	schemaUrl: string;
	schemaCacheTtlMs: number;
	modelCacheTtlMs: number;
	apiTimeoutMs: number;
	generationTimeoutMs: number;

	opencodeBin: string;
	bunxBin: string;
	pluginName: string;
	commandTimeoutMs: number;
	installTimeoutMs: number;
	updateTimeoutMs: number;

	systemctlUseSudo: boolean;
	opencodeServiceName: string;

	generatorModelStrategy: GeneratorModelStrategy;

	githubRepo: string;
	githubToken: string | undefined;
	releaseCacheTtlMs: number;
	npmRegistryUrl: string;
	updateCheckEnabled: boolean;
	updateCheckIntervalMs: number;

	dashboardAuthEnabled: boolean;
	dashboardUsername: string;
	dashboardPassword: string;

	frontendDistDir: string;
}

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigError";
	}
}

type Env = Record<string, string | undefined>;

function readString(env: Env, key: string, fallback?: string): string | undefined {
	const raw = env[key];
	if (raw === undefined || raw.trim() === "") {
		return fallback;
	}
	return raw.trim();
}

function readRequiredSecret(env: Env, key: string): string {
	const raw = env[key];
	if (raw === undefined || raw === "") {
		throw new ConfigError(`${key} is required. Set it to the OpenCode basic-auth password.`);
	}
	return raw;
}

function readInt(env: Env, key: string, fallback: number, options: { min?: number; max?: number } = {}): number {
	const raw = readString(env, key);
	if (raw === undefined) {
		return fallback;
	}
	if (!/^-?\d+$/.test(raw)) {
		throw new ConfigError(`${key} must be an integer, received "${raw}".`);
	}
	const value = Number.parseInt(raw, 10);
	if (!Number.isSafeInteger(value)) {
		throw new ConfigError(`${key} is outside the safe integer range.`);
	}
	if (options.min !== undefined && value < options.min) {
		throw new ConfigError(`${key} must be at least ${options.min}.`);
	}
	if (options.max !== undefined && value > options.max) {
		throw new ConfigError(`${key} must be at most ${options.max}.`);
	}
	return value;
}

function readBool(env: Env, key: string, fallback: boolean): boolean {
	const raw = readString(env, key)?.toLowerCase();
	if (raw === undefined) {
		return fallback;
	}
	if (["1", "true", "yes", "on"].includes(raw)) {
		return true;
	}
	if (["0", "false", "no", "off"].includes(raw)) {
		return false;
	}
	throw new ConfigError(`${key} must be a boolean (true/false), received "${env[key]}".`);
}

function stripTrailingSlashes(value: string): string {
	return value.replace(/\/+$/, "");
}

function defaultFrontendDistDir(): string {
	const moduleDir = path.dirname(fileURLToPath(import.meta.url));
	// backend/src/config.ts (tsx) or backend/dist/config.js (compiled) -> repository root.
	const repoRoot = path.resolve(moduleDir, "..", "..");
	return path.join(repoRoot, "frontend", "dist", "browser");
}

export function loadConfig(env: Env = process.env): AppConfig {
	const port = readInt(env, "PORT", 3000, {min: 1, max: 65535});
	const host = readString(env, "HOST", "127.0.0.1") ?? "127.0.0.1";
	const logLevel = readString(env, "LOG_LEVEL", "info") ?? "info";

	const homeDir = path.resolve(readString(env, "HOME", os.homedir()) ?? os.homedir());
	const configDir = path.resolve(readString(env, "OPENCODE_CONFIG_DIR", path.join(homeDir, ".config", "opencode")) ?? "");
	const configFile = path.resolve(readString(env, "OPENCODE_SWARM_CONFIG_PATH", path.join(configDir, "opencode-swarm.json")) ?? "");
	const snapshotDir = path.resolve(
		readString(env, "OPENCODE_SWARM_SNAPSHOT_DIR", path.join(configDir, "opencode-swarm-config-snapshots")) ?? "",
	);
	const maxSnapshots = readInt(env, "CONFIG_SNAPSHOT_RETENTION", 3, {min: 1, max: 100});

	const opencodeUrlRaw = readString(env, "OPENCODE_URL", "http://127.0.0.1:4096") ?? "http://127.0.0.1:4096";
	let parsedUrl: URL;
	try {
		parsedUrl = new URL(opencodeUrlRaw);
	} catch {
		throw new ConfigError(`OPENCODE_URL must be a valid http(s) URL, received "${opencodeUrlRaw}".`);
	}
	if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
		throw new ConfigError("OPENCODE_URL must use http or https.");
	}
	const opencodeUrl = stripTrailingSlashes(opencodeUrlRaw);
	const opencodeUsername = readString(env, "OPENCODE_USERNAME", "opencode") ?? "opencode";
	if (opencodeUsername.includes(":")) {
		throw new ConfigError("OPENCODE_USERNAME cannot contain \":\" because it is used for HTTP Basic authentication.");
	}
	const opencodePassword = readRequiredSecret(env, "OPENCODE_PASSWORD");

	const schemaUrl =
		readString(env, "OPENCODE_SWARM_SCHEMA_URL", "https://unpkg.com/opencode-swarm/opencode-swarm.schema.json") ?? "";
	try {
		new URL(schemaUrl);
	} catch {
		throw new ConfigError(`OPENCODE_SWARM_SCHEMA_URL must be a valid URL, received "${schemaUrl}".`);
	}

	const generatorModelStrategy = (readString(env, "GENERATOR_MODEL_STRATEGY", "cheapest-paid") ?? "cheapest-paid") as GeneratorModelStrategy;
	if (generatorModelStrategy !== "cheapest-paid" && generatorModelStrategy !== "selected") {
		throw new ConfigError("GENERATOR_MODEL_STRATEGY must be \"cheapest-paid\" or \"selected\".");
	}

	const dashboardAuthEnabled = readBool(env, "DASHBOARD_AUTH_ENABLED", true);
	const dashboardUsername = readString(env, "DASHBOARD_USERNAME", opencodeUsername) ?? opencodeUsername;
	if (dashboardUsername.includes(":")) {
		throw new ConfigError("DASHBOARD_USERNAME cannot contain \":\".");
	}
	const dashboardPassword = env.DASHBOARD_PASSWORD && env.DASHBOARD_PASSWORD.length > 0 ? env.DASHBOARD_PASSWORD : opencodePassword;

	const updateCheckIntervalMs = readInt(env, "UPDATE_CHECK_INTERVAL_MS", 600_000, {min: 1_000});
	const githubRepo = readString(env, "OPENCODE_GITHUB_REPO", "anomalyco/opencode") ?? "anomalyco/opencode";
	if (!/^[\w.-]+\/[\w.-]+$/.test(githubRepo)) {
		throw new ConfigError("OPENCODE_GITHUB_REPO must look like \"owner/repo\".");
	}

	const npmRegistryUrl = stripTrailingSlashes(readString(env, "NPM_REGISTRY_URL", "https://registry.npmjs.org") ?? "");
	try {
		new URL(npmRegistryUrl);
	} catch {
		throw new ConfigError(`NPM_REGISTRY_URL must be a valid URL, received "${npmRegistryUrl}".`);
	}

	return {
		host,
		port,
		logLevel,

		homeDir,
		configDir,
		configFile,
		snapshotDir,
		maxSnapshots,

		opencodeUrl,
		opencodeUsername,
		opencodePassword,

		schemaUrl,
		schemaCacheTtlMs: readInt(env, "SCHEMA_CACHE_TTL_MS", 3_600_000, {min: 1}),
		modelCacheTtlMs: readInt(env, "MODEL_CACHE_TTL_MS", 300_000, {min: 1}),
		apiTimeoutMs: readInt(env, "OPENCODE_API_TIMEOUT_MS", 20_000, {min: 1}),
		generationTimeoutMs: readInt(env, "GENERATION_TIMEOUT_MS", 180_000, {min: 1}),

		opencodeBin: readString(env, "OPENCODE_BIN", "opencode") ?? "opencode",
		bunxBin: readString(env, "BUNX_BIN", "bunx") ?? "bunx",
		pluginName: readString(env, "OPENCODE_SWARM_PLUGIN_NAME", "opencode-swarm") ?? "opencode-swarm",
		commandTimeoutMs: readInt(env, "COMMAND_TIMEOUT_MS", 120_000, {min: 1}),
		installTimeoutMs: readInt(env, "INSTALL_TIMEOUT_MS", 300_000, {min: 1}),
		updateTimeoutMs: readInt(env, "UPDATE_TIMEOUT_MS", 600_000, {min: 1}),

		systemctlUseSudo: readBool(env, "SYSTEMCTL_USE_SUDO", true),
		opencodeServiceName: readString(env, "OPENCODE_SERVICE_NAME", "opencode") ?? "opencode",

		generatorModelStrategy,

		githubRepo,
		githubToken: readString(env, "GITHUB_TOKEN"),
		releaseCacheTtlMs: readInt(env, "RELEASE_CACHE_TTL_MS", 600_000, {min: 1}),
		npmRegistryUrl,
		updateCheckEnabled: readBool(env, "UPDATE_CHECK_ENABLED", true),
		updateCheckIntervalMs,

		dashboardAuthEnabled,
		dashboardUsername,
		dashboardPassword,

		frontendDistDir: path.resolve(readString(env, "FRONTEND_DIST_DIR", defaultFrontendDistDir()) ?? ""),
	};
}
