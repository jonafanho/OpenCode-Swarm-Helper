import {describe, expect, it} from "vitest";
import {ConfigValidationService, formatInstancePath} from "../src/services/config-validation-service.js";
import {ModelCatalogService} from "../src/services/model-catalog-service.js";
import {HttpOpencodeClient} from "../src/services/opencode-client.js";
import {SchemaService} from "../src/services/schema-service.js";
import {createUpstreamFetch, createUpstreamState, SCHEMA_URL, type UpstreamState, VALID_CONFIG} from "./helpers.js";

function makeValidator(state: UpstreamState, clock: { now: Date } = {now: new Date("2026-12-26T10:00:00.000Z")}) {
	const now = () => clock.now;
	const fetchImpl = createUpstreamFetch(state);
	const schemaService = new SchemaService({url: SCHEMA_URL, ttlMs: 3_600_000, timeoutMs: 1_000, fetchImpl, now});
	const client = new HttpOpencodeClient({
		baseUrl: "http://127.0.0.1:4096",
		username: "opencode",
		password: "secret-password",
		apiTimeoutMs: 1_000,
		generationTimeoutMs: 1_000,
		fetchImpl,
	});
	const catalogService = new ModelCatalogService({client, ttlMs: 300_000, now});
	const validator = new ConfigValidationService({schemaService, catalogService, schemaUrl: SCHEMA_URL, now});
	return {validator, schemaService, catalogService, clock};
}

describe("formatInstancePath", () => {
	it("turns AJV JSON pointers into readable config paths", () => {
		expect(formatInstancePath("")).toBe("");
		expect(formatInstancePath("/agents/coder/fallback_models/0")).toBe("agents.coder.fallback_models[0]");
		expect(formatInstancePath("/council/general/presets/my preset/0/model")).toBe("council.general.presets[\"my preset\"][0].model");
		expect(formatInstancePath("/a~1b/c~0d/weird key")).toBe("a/b[\"c~d\"][\"weird key\"]");
	});
});

describe("ConfigValidationService", () => {
	it("validates a config against the fetched schema and the model catalog", async () => {
		const state = createUpstreamState();
		const {validator} = makeValidator(state);
		const result = await validator.validate(JSON.stringify(VALID_CONFIG, null, 2));

		expect(result.errors).toEqual([]);
		expect(result.valid).toBe(true);
		expect(result.schemaUrl).toBe(SCHEMA_URL);
		expect(result.schemaFetchedAt).toBe("2026-12-26T10:00:00.000Z");
		expect(result.modelsFetchedAt).toBe("2026-12-26T10:00:00.000Z");
		expect(state.schemaRequests).toBe(1);
		expect(state.modelRequests).toBe(1);

		// Both upstreams are cached across validations.
		await validator.validate(JSON.stringify(VALID_CONFIG));
		expect(state.schemaRequests).toBe(1);
		expect(state.modelRequests).toBe(1);
	});

	it("returns only a JSON parse issue for malformed JSON and fetches nothing", async () => {
		const state = createUpstreamState();
		const {validator} = makeValidator(state);
		const result = await validator.validate("{ \"agents\": ");

		expect(result.valid).toBe(false);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toMatchObject({source: "json", message: expect.stringContaining("Invalid JSON")});
		expect(result.schemaFetchedAt).toBeNull();
		expect(result.modelsFetchedAt).toBeNull();
		expect(state.schemaRequests).toBe(0);
		expect(state.modelRequests).toBe(0);
	});

	it("maps AJV schema errors to readable config paths", async () => {
		const state = createUpstreamState();
		const {validator} = makeValidator(state);
		const invalid = {
			...VALID_CONFIG,
			max_iterations: 99,
			not_a_real_setting: true,
			agents: {
				...VALID_CONFIG.agents,
				coder: {
					...VALID_CONFIG.agents.coder,
					fallback_models: ["opencode-go/model-a", "opencode-go/model-b", "opencode-go/model-c", "opencode-go/model-d"],
				},
			},
		};

		const result = await validator.validate(JSON.stringify(invalid));
		expect(result.valid).toBe(false);
		const schemaIssues = result.errors.filter((issue) => issue.source === "schema");
		expect(schemaIssues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({path: "not_a_real_setting", keyword: "additionalProperties"}),
				expect.objectContaining({path: "max_iterations", keyword: "maximum"}),
				expect.objectContaining({path: "agents.coder.fallback_models", keyword: "maxItems"}),
			]),
		);
		// The fallback refs are all known models, so no model issues are reported.
		expect(result.errors.filter((issue) => issue.source === "model")).toEqual([]);
	});

	it("reports unknown model refs with their config path, including free models from the catalog", async () => {
		const state = createUpstreamState();
		const {validator} = makeValidator(state);
		const unknown = {
			...VALID_CONFIG,
			agents: {
				...VALID_CONFIG.agents,
				coder: {model: "opencode-go/missing", fallback_models: ["opencode-go/also-missing"]},
			},
			council: {
				general: {
					members: [{memberId: "member-1", model: "opencode-go/missing-council", role: "generalist"}],
					moderatorModel: "opencode/free-1",
				},
			},
			architectural_supervision: {summary_model: "opencode-go/missing-summary"},
			memory: {embeddings: {model: "local/not-checked"}},
		};

		const result = await validator.validate(JSON.stringify(unknown));
		expect(result.valid).toBe(false);
		const modelIssues = result.errors.filter((issue) => issue.source === "model");
		expect(modelIssues.map((issue) => issue.path).sort()).toEqual([
			"agents.coder.fallback_models[0]",
			"agents.coder.model",
			"architectural_supervision.summary_model",
			"council.general.members[0].model",
		]);
		expect(modelIssues.every((issue) => issue.message.includes("Unknown model"))).toBe(true);
		expect(modelIssues.some((issue) => issue.message.includes("opencode-go/missing"))).toBe(true);
		// memory.embeddings.model is not an OpenCode model ref and is not flagged.
		expect(modelIssues.some((issue) => issue.path?.includes("memory"))).toBe(false);
	});

	it("collects both schema and model issues for the same document", async () => {
		const state = createUpstreamState();
		const {validator} = makeValidator(state);
		const result = await validator.validate(
			JSON.stringify({
				...VALID_CONFIG,
				bogus: 1,
				agents: {...VALID_CONFIG.agents, coder: {model: "opencode-go/missing"}},
			}),
		);
		expect(result.valid).toBe(false);
		expect(result.errors.some((issue) => issue.source === "schema" && issue.path === "bogus")).toBe(true);
		expect(result.errors).toContainEqual(
			expect.objectContaining({source: "model", path: "agents.coder.model"}),
		);
	});

	it("reports upstream failures as issues instead of throwing", async () => {
		const modelsDown = createUpstreamState({modelsStatus: 500});
		const {validator: v1} = makeValidator(modelsDown);
		const r1 = await v1.validate(JSON.stringify(VALID_CONFIG));
		expect(r1.valid).toBe(false);
		expect(r1.schemaFetchedAt).not.toBeNull();
		expect(r1.modelsFetchedAt).toBeNull();
		expect(r1.errors).toEqual([
			expect.objectContaining({source: "upstream", message: expect.stringContaining("OpenCode")}),
		]);

		const schemaDown = createUpstreamState({schemaStatus: 503});
		const {validator: v2} = makeValidator(schemaDown);
		const r2 = await v2.validate(JSON.stringify(VALID_CONFIG));
		expect(r2.valid).toBe(false);
		expect(r2.schemaFetchedAt).toBeNull();
		expect(r2.modelsFetchedAt).not.toBeNull();
		expect(r2.errors).toEqual([
			expect.objectContaining({source: "upstream", message: expect.stringContaining("schema")}),
		]);
	});
});
