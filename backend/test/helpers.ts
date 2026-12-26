import {mkdir, mkdtemp} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {CommandResult, OpenCodeModel, OpenCodeModelCostTier} from "@opencode-swarm-helper/shared";
import type {AppConfig} from "../src/config.js";
import {type CommandRunner, type CommandSpec, formatCommand} from "../src/lib/command-runner.js";

export const SCHEMA_URL = "https://unpkg.com/opencode-swarm/opencode-swarm.schema.json";
export const GITHUB_RELEASE_URL = "https://api.github.com/repos/anomalyco/opencode/releases/latest";
export const NPM_LATEST_URL = "https://registry.npmjs.org/opencode-swarm/latest";

/**
 * Minimal synthetic schema for tests. It is not a snapshot of the real
 * opencode-swarm schema; production always fetches the live schema from
 * SCHEMA_URL so schema updates are picked up without changing this repository.
 */
export const TEST_SCHEMA = {
	$schema: "https://json-schema.org/draft/2020-12/schema",
	$id: "https://example.test/opencode-swarm.test.schema.json",
	title: "synthetic test config schema",
	type: "object",
	additionalProperties: false,
	properties: {
		$schema: {type: "string"},
		max_iterations: {type: "number", minimum: 1, maximum: 10},
		auto_select_architect: {type: ["boolean", "string"]},
		agents: {
			type: "object",
			additionalProperties: {$ref: "#/$defs/agent"},
		},
		swarms: {
			type: "object",
			additionalProperties: {
				type: "object",
				additionalProperties: false,
				properties: {
					agents: {
						type: "object",
						additionalProperties: {$ref: "#/$defs/agent"},
					},
				},
			},
		},
		skill_improver: {$ref: "#/$defs/agent"},
		spec_writer: {$ref: "#/$defs/agent"},
		council: {
			type: "object",
			additionalProperties: false,
			properties: {
				general: {
					type: "object",
					additionalProperties: false,
					properties: {
						members: {
							type: "array",
							items: {$ref: "#/$defs/councilMember"},
						},
						presets: {
							type: "object",
							additionalProperties: {
								type: "array",
								items: {$ref: "#/$defs/councilMember"},
							},
						},
						moderatorModel: {type: "string"},
					},
				},
			},
		},
		full_auto: {
			type: "object",
			additionalProperties: false,
			properties: {critic_model: {type: "string"}},
		},
		auto_review: {
			type: "object",
			additionalProperties: false,
			properties: {
				validation_model: {type: "string"},
				final_review: {
					type: "object",
					additionalProperties: false,
					properties: {model: {type: "string"}},
				},
			},
		},
		architectural_supervision: {
			type: "object",
			additionalProperties: false,
			properties: {summary_model: {type: "string"}},
		},
		memory: {type: "object"},
		phase_complete: {type: "object"},
	},
	$defs: {
		agent: {
			type: "object",
			additionalProperties: false,
			properties: {
				model: {type: "string"},
				fallback_models: {type: "array", maxItems: 3, items: {type: "string"}},
			},
		},
		councilMember: {
			type: "object",
			additionalProperties: false,
			properties: {
				memberId: {type: "string"},
				model: {type: "string"},
				role: {type: "string"},
			},
		},
	},
};

export const TEST_SCHEMA_TEXT = JSON.stringify(TEST_SCHEMA);

export async function makeTempDir(prefix = "opencode-swarm-helper-"): Promise<string> {
	return mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function makeTestConfig(overrides: Partial<AppConfig> = {}): Promise<AppConfig> {
	const root = await makeTempDir();
	const homeDir = path.join(root, "home");
	const configDir = path.join(homeDir, ".config", "opencode");
	await mkdir(configDir, {recursive: true});
	return {
		host: "127.0.0.1",
		port: 0,
		logLevel: "silent",
		homeDir,
		configDir,
		configFile: path.join(configDir, "opencode-swarm.json"),
		snapshotDir: path.join(configDir, "opencode-swarm-config-snapshots"),
		maxSnapshots: 3,
		opencodeUrl: "http://127.0.0.1:4096",
		opencodeUsername: "opencode",
		opencodePassword: "secret-password",
		schemaUrl: SCHEMA_URL,
		schemaCacheTtlMs: 3_600_000,
		modelCacheTtlMs: 300_000,
		apiTimeoutMs: 5_000,
		generationTimeoutMs: 5_000,
		opencodeBin: "opencode",
		bunxBin: "bunx",
		pluginName: "opencode-swarm",
		commandTimeoutMs: 5_000,
		installTimeoutMs: 5_000,
		updateTimeoutMs: 5_000,
		systemctlUseSudo: true,
		opencodeServiceName: "opencode",
		generatorModelStrategy: "cheapest-paid",
		githubRepo: "anomalyco/opencode",
		githubToken: undefined,
		releaseCacheTtlMs: 600_000,
		npmRegistryUrl: "https://registry.npmjs.org",
		updateCheckEnabled: false,
		updateCheckIntervalMs: 600_000,
		dashboardAuthEnabled: false,
		dashboardUsername: "opencode",
		dashboardPassword: "secret-password",
		frontendDistDir: path.join(root, "frontend-dist"),
		...overrides,
	};
}

export function paidModel(
	providerID: string,
	id: string,
	input: number,
	output: number,
	context = 1_000_000,
	overrides: Partial<OpenCodeModel> = {},
): OpenCodeModel {
	return {
		id,
		providerID,
		type: "chat",
		name: id,
		cost: [{input, output, cache: {read: input / 10, write: input}}],
		limit: {context, input: 200_000, output: 64_000},
		capabilities: {tools: true, input: ["text"], output: ["text"]},
		status: "active",
		enabled: true,
		...overrides,
	};
}

export function freeModel(providerID: string, id: string, context = 1_000_000, overrides: Partial<OpenCodeModel> = {}): OpenCodeModel {
	return {
		id,
		providerID,
		type: "chat",
		name: id,
		cost: [{input: 0, output: 0, cache: {read: 0, write: 0}}],
		limit: {context, input: 200_000, output: 64_000},
		capabilities: {tools: true, input: ["text"], output: ["text"]},
		status: "active",
		enabled: true,
		...overrides,
	};
}

/** Synthetic config exercising every model-reference path and using only sampleModels. */
export const VALID_CONFIG = {
	agents: {
		coder: {
			model: "opencode-go/model-c",
			fallback_models: ["opencode-go/model-b", "opencode-go/model-a", "opencode/free-1"],
		},
		reviewer: {
			model: "opencode-go/model-b",
			fallback_models: ["opencode-go/model-a", "opencode/free-2"],
		},
	},
	swarms: {
		feature: {
			agents: {
				planner: {
					model: "opencode-go/model-d",
					fallback_models: ["opencode-go/model-a"],
				},
			},
		},
	},
	skill_improver: {model: "opencode-go/model-e", fallback_models: ["opencode-go/model-a"]},
	spec_writer: {model: "opencode-go/model-f"},
	council: {
		general: {
			members: [{memberId: "member-1", model: "opencode-go/model-c", role: "generalist"}],
			presets: {
				fast: [{memberId: "preset-member-1", model: "opencode-go/model-b", role: "generalist"}],
			},
			moderatorModel: "opencode/free-1",
		},
	},
	full_auto: {critic_model: "opencode-go/model-d"},
	auto_review: {
		validation_model: "opencode-go/model-e",
		final_review: {model: "opencode-go/model-f"},
	},
	architectural_supervision: {summary_model: "opencode-go/model-a"},
	memory: {embeddings: {model: "local/embedding-model"}},
	max_iterations: 3,
	auto_select_architect: false,
	phase_complete: {require_docs: false},
};

/** Six paid models (with one price tie) and six free models across three providers. */
export const sampleModels: OpenCodeModel[] = [
	paidModel("opencode-go", "model-a", 0.07, 0.281, 1_048_000),
	paidModel("opencode-go", "model-b", 0.14, 0.28, 1_048_000),
	paidModel("opencode-go", "model-c", 0.15, 0.5, 1_000_000),
	paidModel("opencode-go", "model-d", 0.15, 0.6, 1_000_000),
	paidModel("opencode-go", "model-e", 0.15, 0.6, 1_000_000),
	paidModel("opencode-go", "model-f", 2, 6, 1_000_000),
	freeModel("opencode-go", "go-free-1"),
	freeModel("opencode-go", "go-free-2"),
	freeModel("opencode", "free-1"),
	freeModel("opencode", "free-2"),
	freeModel("opencode", "free-3"),
	freeModel("other-provider", "free-other"),
];

export type FakeRunnerHandler = (
	spec: CommandSpec,
) => Partial<CommandResult> | Promise<Partial<CommandResult>> | undefined | void;

export class FakeCommandRunner implements CommandRunner {
	readonly calls: CommandSpec[] = [];

	constructor(private readonly handler: FakeRunnerHandler = () => undefined) {
	}

	async run(spec: CommandSpec): Promise<CommandResult> {
		this.calls.push(spec);
		const override = (await this.handler(spec)) ?? {};
		const ok = override.ok ?? true;
		const exitCode = override.exitCode !== undefined ? override.exitCode : ok ? 0 : 1;
		const timestamp = new Date().toISOString();
		return {
			command: spec.file,
			args: [...spec.args],
			display: formatCommand(spec.file, spec.args),
			ok,
			exitCode,
			stdout: "",
			stderr: "",
			timedOut: false,
			durationMs: 1,
			startedAt: timestamp,
			finishedAt: timestamp,
			...override,
		};
	}

	callsFor(file: string, args: readonly string[]): CommandSpec[] {
		return this.calls.filter(
			(call) => call.file === file && call.args.length === args.length && call.args.every((arg, index) => arg === args[index]),
		);
	}
}

export function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {"Content-Type": "application/json"},
	});
}

export type FetchHandler = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

export function fakeFetch(handler: FetchHandler): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		return handler(url, init);
	}) as typeof fetch;
}

export interface UpstreamState {
	models: OpenCodeModel[];
	schemaText: string;
	schemaStatus?: number;
	modelsStatus?: number;
	generationText: string | (() => string);
	generationStatus?: number;
	releaseTag?: string;
	releaseStatus?: number;
	npmVersion?: string;
	npmStatus?: number;
	modelRequests: number;
	schemaRequests: number;
	generationRequests: Array<{ prompt: string; model: { providerID: string; id: string }; authorization: string | null }>;
	githubRequests: number;
	npmRequests: number;
}

export function createUpstreamState(overrides: Partial<UpstreamState> = {}): UpstreamState {
	return {
		models: sampleModels,
		schemaText: TEST_SCHEMA_TEXT,
		generationText: "",
		releaseTag: "v1.2.3",
		npmVersion: "3.5.0",
		modelRequests: 0,
		schemaRequests: 0,
		generationRequests: [],
		githubRequests: 0,
		npmRequests: 0,
		...overrides,
	};
}

/** Simulates the schema host, OpenCode API, GitHub releases and npm registry. */
export function createUpstreamFetch(state: UpstreamState): typeof fetch {
	return fakeFetch(async (url, init) => {
		const method = init?.method ?? "GET";

		if (url === SCHEMA_URL) {
			state.schemaRequests += 1;
			if (state.schemaStatus && state.schemaStatus >= 400) {
				return new Response("schema error", {status: state.schemaStatus});
			}
			return new Response(state.schemaText, {status: 200, headers: {"Content-Type": "application/json"}});
		}

		if (url === "http://127.0.0.1:4096/api/model?type=chat" && method === "GET") {
			state.modelRequests += 1;
			if (state.modelsStatus && state.modelsStatus >= 400) {
				return jsonResponse({error: {message: "models unavailable"}}, state.modelsStatus);
			}
			return jsonResponse({location: {directory: "/srv/project"}, data: state.models});
		}

		if (url === "http://127.0.0.1:4096/api/experimental/generate/text" && method === "POST") {
			const body = JSON.parse(String(init?.body)) as { prompt: string; model: { providerID: string; id: string } };
			const headers = new Headers(init?.headers);
			state.generationRequests.push({
				prompt: body.prompt,
				model: body.model,
				authorization: headers.get("authorization"),
			});
			if (state.generationStatus && state.generationStatus >= 400) {
				return jsonResponse({error: {message: "generation failed"}}, state.generationStatus);
			}
			const text = typeof state.generationText === "function" ? state.generationText() : state.generationText;
			return jsonResponse({data: {text}});
		}

		if (url === GITHUB_RELEASE_URL) {
			state.githubRequests += 1;
			if (state.releaseStatus && state.releaseStatus >= 400) {
				return jsonResponse({message: "API rate limit exceeded"}, state.releaseStatus);
			}
			return jsonResponse({
				tag_name: state.releaseTag,
				html_url: `https://github.com/anomalyco/opencode/releases/tag/${state.releaseTag}`,
				published_at: "2026-12-20T00:00:00Z",
			});
		}

		if (url === NPM_LATEST_URL) {
			state.npmRequests += 1;
			if (state.npmStatus && state.npmStatus >= 400) {
				return jsonResponse({error: "not found"}, state.npmStatus);
			}
			return jsonResponse({name: "opencode-swarm", version: state.npmVersion});
		}

		return new Response(`Unhandled fake fetch: ${method} ${url}`, {status: 500});
	});
}

export function basicAuth(username: string, password: string): string {
	return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

export function costTier(input: number, output: number, extra: Partial<OpenCodeModelCostTier> = {}): OpenCodeModelCostTier {
	return {input, output, ...extra};
}
