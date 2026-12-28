import {describe, expect, it} from "vitest";
import {AppError} from "../src/errors.js";
import {buildGenerationPrompt, GenerationService, parseGeneratedJson} from "../src/services/generation-service.js";
import {ModelCatalogService} from "../src/services/model-catalog-service.js";
import {HttpOpencodeClient} from "../src/services/opencode-client.js";
import {SchemaService} from "../src/services/schema-service.js";
import {ConfigValidationService} from "../src/services/config-validation-service.js";
import {basicAuth, createUpstreamFetch, createUpstreamState, jsonResponse, makeTestConfig, SCHEMA_URL, TEST_SCHEMA_TEXT, type UpstreamState} from "./helpers.js";

describe("buildGenerationPrompt", () => {
	it("lists the allowed models, embeds the live schema text, and asks for JSON only", () => {
		const refs = ["opencode-go/model-a", "opencode-go/model-b"];
		const prompt = buildGenerationPrompt(refs, TEST_SCHEMA_TEXT);

		expect(prompt.startsWith("use these models:\n- opencode-go/model-a\n- opencode-go/model-b\n")).toBe(true);
		expect(prompt).toContain("to generate opencode-swarm.json, optimizing for quality and cost.");
		expect(prompt).toContain("The config must be valid against this JSON Schema:\n");
		expect(prompt).toContain(TEST_SCHEMA_TEXT);
		expect(prompt).toContain("reply with just the json and nothing else.");
		expect(prompt).toContain("Only use model references from the list.");
		expect(prompt).not.toContain("here's an example:");
	});
});

describe("parseGeneratedJson", () => {
	it("parses raw JSON, code fences, BOM, and JSON surrounded by prose", () => {
		expect(parseGeneratedJson("{\"a\":1}")).toEqual({a: 1});
		expect(parseGeneratedJson("\uFEFF```json\n{\"a\":2}\n```")).toEqual({a: 2});
		expect(parseGeneratedJson("```\n{\"a\":3}\n```\n")).toEqual({a: 3});
		expect(parseGeneratedJson("Sure! Here is the config:\n{\"a\":{\"b\":[1,2]}}\nHope that helps.")).toEqual({a: {b: [1, 2]}});
		expect(parseGeneratedJson("  \n{\"max_iterations\":3}\n\n")).toEqual({max_iterations: 3});
	});

	it("throws a 502 AppError with a truncated raw text when no JSON object can be parsed", () => {
		for (const bad of ["", "not json at all", "```json\n{\"a\":\n```", "{\"a\":1} trailing {broken}"]) {
			try {
				parseGeneratedJson(bad);
				throw new Error(`Expected parse failure for ${JSON.stringify(bad)}`);
			} catch (error) {
				expect(error).toBeInstanceOf(AppError);
				expect((error as AppError).statusCode).toBe(502);
				expect((error as AppError).code).toBe("GENERATION_INVALID_JSON");
				expect((error as AppError).details).toMatchObject({rawText: expect.any(String)});
			}
		}
	});
});

interface Fixture {
	service: GenerationService;
	state: UpstreamState;
}

const BUDGET_CONFIG = {
	$schema: SCHEMA_URL,
	agents: {
		coder: {
			model: "opencode-go/model-c",
			fallback_models: ["opencode-go/model-b", "opencode-go/model-a", "opencode/free-1"],
		},
		reviewer: {
			model: "opencode-go/model-b",
			fallback_models: ["opencode-go/model-a", "opencode/free-2"],
		},
		explorer: {
			model: "opencode-go/model-a",
			fallback_models: ["opencode/free-3"],
		},
	},
	max_iterations: 4,
	auto_select_architect: false,
};

async function makeFixture(
	stateOverrides: Partial<UpstreamState> = {},
	configOverrides: Parameters<typeof makeTestConfig>[0] = {},
	wrapFetch?: (inner: typeof fetch) => typeof fetch,
): Promise<Fixture> {
	const state = createUpstreamState({generationText: `\`\`\`json\n${JSON.stringify(BUDGET_CONFIG, null, 2)}\n\`\`\``, ...stateOverrides});
	const config = await makeTestConfig(configOverrides);
	const innerFetch = createUpstreamFetch(state);
	const fetchImpl = wrapFetch ? wrapFetch(innerFetch) : innerFetch;
	const now = () => new Date("2026-12-26T12:00:00.000Z");
	const schemaService = new SchemaService({url: SCHEMA_URL, ttlMs: 3_600_000, timeoutMs: 1_000, fetchImpl, now});
	const client = new HttpOpencodeClient({
		baseUrl: "http://127.0.0.1:4096",
		username: config.opencodeUsername,
		password: config.opencodePassword,
		apiTimeoutMs: 1_000,
		generationTimeoutMs: 1_000,
		fetchImpl,
	});
	const catalogService = new ModelCatalogService({client: client, ttlMs: 300_000, now, fetchImpl});
	const validator = new ConfigValidationService({schemaService, catalogService, schemaUrl: SCHEMA_URL, now});
	const service = new GenerationService({config, catalogService, schemaService, validator, client, now});
	return {service, state};
}

describe("GenerationService.generate", () => {
	it("uses free models first and validates the returned config", async () => {
		const {service, state} = await makeFixture();

		const result = await service.generate({
			selectedModel: "opencode-go/model-c",
			includeOpencodeGoFree: false,
			includeOpencodeFree: true,
		});

		const expectedUsed = [
			"opencode-go/model-a",
			"opencode-go/model-b",
			"opencode-go/model-c",
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
		];
		expect(result.usedModels).toEqual(expectedUsed);
		expect(result.generatorModel).toEqual({
			providerID: "opencode",
			id: "free-1",
			ref: "opencode/free-1",
			strategy: "cheapest-paid",
		});
		expect(result.generatedAt).toBe("2026-12-26T12:00:00.000Z");
		expect(result.content).toBe(`${JSON.stringify(BUDGET_CONFIG, null, 2)}\n`);
		expect(result.config).toEqual(BUDGET_CONFIG);
		expect(result.validation.valid).toBe(true);
		expect(result.validation.errors).toEqual([]);
		expect(result.coverage.missingFromConfig).toEqual([]);
		expect(result.coverage.outsideSelection).toEqual([]);
		expect([...result.coverage.modelsInConfig].sort()).toEqual([...expectedUsed].sort());

		expect(state.generationRequests).toHaveLength(1);
		const request = state.generationRequests[0]!;
		expect(request.model).toEqual({providerID: "opencode", id: "free-1"});
		expect(request.authorization).toBe(basicAuth("opencode", "secret-password"));
		for (const ref of expectedUsed) {
			expect(request.prompt).toContain(`- ${ref}\n`);
		}
		// Excluded models are absent from the "use these models" list.
		const listSection = request.prompt.slice(0, request.prompt.indexOf("to generate opencode-swarm.json"));
		expect(listSection).not.toContain("opencode-go/model-f");
		expect(listSection).not.toContain("opencode-go/go-free-1");
		expect(listSection).not.toContain("other-provider/free-other");
		expect(request.prompt).toContain("The config must be valid against this JSON Schema:\n");
		expect(request.prompt).toContain(TEST_SCHEMA_TEXT);
		expect(request.prompt).toContain("reply with just the json and nothing else.");
	});

	it("includes free opencode-go models when that checkbox is set", async () => {
		const {service, state} = await makeFixture();
		const result = await service.generate({
			selectedModel: "opencode-go/model-a",
			includeOpencodeGoFree: true,
			includeOpencodeFree: false,
		});
		expect(result.usedModels).toEqual([
			"opencode-go/model-a",
			"opencode-go/go-free-1",
			"opencode-go/go-free-2",
		]);
		expect(state.generationRequests[0]!.prompt).toContain("- opencode-go/go-free-2\n");
	});

	it("uses the selected paid model first when strategy is \"selected\"", async () => {
		const {service, state} = await makeFixture({}, {generatorModelStrategy: "selected"});
		const result = await service.generate({selectedModel: "opencode-go/model-c"});
		expect(result.generatorModel).toEqual({
			providerID: "opencode-go",
			id: "model-c",
			ref: "opencode-go/model-c",
			strategy: "selected",
		});
		expect(state.generationRequests[0]!.model).toEqual({providerID: "opencode-go", id: "model-c"});
	});

	it("falls back to the next model when a generator candidate fails", async () => {
		const state = createUpstreamState({generationText: `\`\`\`json\n${JSON.stringify(BUDGET_CONFIG, null, 2)}\n\`\`\``});
		const config = await makeTestConfig();
		const now = () => new Date("2026-12-26T12:00:00.000Z");
		let generateCalls = 0;
		const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			const url = String(input);
			if (url.includes("/api/experimental/generate/text")) {
				generateCalls += 1;
				if (generateCalls === 1) {
					return new Response(JSON.stringify({error: {message: "fail"}}), {status: 500, headers: {"content-type": "application/json"}});
				}
			}
			return createUpstreamFetch(state)(input, init);
		};
		const schemaService = new SchemaService({url: SCHEMA_URL, ttlMs: 3_600_000, timeoutMs: 1_000, fetchImpl, now});
		const client = new HttpOpencodeClient({baseUrl: "http://127.0.0.1:4096", username: config.opencodeUsername, password: config.opencodePassword, apiTimeoutMs: 1_000, generationTimeoutMs: 1_000, fetchImpl});
		const catalogService = new ModelCatalogService({client, ttlMs: 300_000, now});
		const validator = new ConfigValidationService({schemaService, catalogService, schemaUrl: SCHEMA_URL, now});
		const service = new GenerationService({config, catalogService, schemaService, validator, client, now});

		const result = await service.generate({selectedModel: "opencode-go/model-c", includeOpencodeFree: true});
		expect(result.generatorModel.ref).toBe("opencode/free-2");
		expect(generateCalls).toBe(2);
	});

	it("supports free-only generation", async () => {
		const {service, state} = await makeFixture();
		const result = await service.generate({selectedModel: "free", includeOpencodeGoFree: true, includeOpencodeFree: false});
		expect(result.generatorModel.ref).toBe("opencode-go/go-free-1");
		expect(result.usedModels).toEqual(["opencode-go/go-free-1", "opencode-go/go-free-2"]);
		expect(state.generationRequests[0]!.model).toEqual({providerID: "opencode-go", id: "go-free-1"});
	});

	it("rejects unknown or free selected models without calling generate/text", async () => {
		const {service, state} = await makeFixture();
		for (const selectedModel of ["opencode-go/not-a-model", "opencode/free-1"]) {
			await expect(service.generate({selectedModel, includeOpencodeFree: true})).rejects.toMatchObject({
				statusCode: 422,
				code: "MODEL_NOT_IN_CATALOG",
			});
		}
		expect(state.generationRequests).toHaveLength(0);
		// Selection is rejected before fetching the schema.
		expect(state.schemaRequests).toBe(0);
	});

	it("rejects a region-limited selected paid model without calling generate/text", async () => {
		const {service, state} = await makeFixture({}, {}, (inner) => async (input, init) => {
			if (String(input).includes("/inference/go/v1/models")) {
				return jsonResponse({data: [{id: "model-c", go: {limited_regions: true}}]});
			}
			return inner(input, init);
		});

		await expect(service.generate({selectedModel: "opencode-go/model-c", includeOpencodeFree: true})).rejects.toMatchObject({
			statusCode: 422,
			code: "MODEL_NOT_IN_CATALOG",
			details: {selectedModel: "opencode-go/model-c", regionLimited: true},
		});
		expect(state.generationRequests).toHaveLength(0);
		expect(state.schemaRequests).toBe(0);
	});

	it("reports coverage gaps and still returns configs that fail validation", async () => {
		const partial = {
			agents: {
				coder: {model: "opencode-go/model-a", fallback_models: ["opencode-go/model-f"]},
			},
			max_iterations: 2,
		};
		const {service} = await makeFixture({generationText: JSON.stringify(partial)});
		const result = await service.generate({selectedModel: "opencode-go/model-c"});
		// model-f is a known catalog model but outside the selected budget, so
		// schema/model validation still passes while coverage reports the gap.
		expect(result.validation.valid).toBe(true);
		expect(result.coverage.modelsInConfig).toEqual(["opencode-go/model-a", "opencode-go/model-f"]);
		expect(result.coverage.missingFromConfig).toEqual(["opencode-go/model-b", "opencode-go/model-c"]);
		expect(result.coverage.outsideSelection).toEqual(["opencode-go/model-f"]);

		const unknown = {agents: {coder: {model: "opencode-go/not-real"}}};
		const invalidFixture = await makeFixture({generationText: JSON.stringify(unknown)});
		const invalid = await invalidFixture.service.generate({selectedModel: "opencode-go/model-c"});
		expect(invalid.validation.valid).toBe(false);
		expect(invalid.validation.errors).toContainEqual(
			expect.objectContaining({source: "model", path: "agents.coder.model"}),
		);
	});

	it("caches the model catalog and schema across generations and surfaces upstream generation errors", async () => {
		const {service, state} = await makeFixture({generationText: JSON.stringify(BUDGET_CONFIG), generationStatus: 500});
		await expect(service.generate({selectedModel: "opencode-go/model-a"})).rejects.toMatchObject({
			statusCode: 502,
			code: "OPENCODE_API_ERROR",
		});
		state.generationStatus = 0;
		await service.generate({selectedModel: "opencode-go/model-a"});
		await service.generate({selectedModel: "opencode-go/model-a"});
		expect(state.modelRequests).toBe(1);
		expect(state.schemaRequests).toBe(1);
		// The failed attempt and the two successful generations all reached generate/text.
		expect(state.generationRequests).toHaveLength(3);
	});

	it("fails with GENERATION_INVALID_JSON when the model returns prose without JSON", async () => {
		const {service, state} = await makeFixture({generationText: "I cannot create that config."});
		await expect(service.generate({selectedModel: "opencode-go/model-a"})).rejects.toMatchObject({
			statusCode: 502,
			code: "GENERATION_INVALID_JSON",
			details: {rawText: "I cannot create that config."},
		});
		expect(state.generationRequests).toHaveLength(1);
	});
});
