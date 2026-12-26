import {describe, expect, it} from "vitest";
import {analyzeModel, buildModelCatalog, DEFAULT_WORKLOAD_PROFILE, MODEL_SCORING, type OpenCodeModel} from "@opencode-swarm-helper/shared";
import {costTier, freeModel, paidModel, sampleModels} from "./helpers.js";

describe("buildModelCatalog", () => {
	it("ranks paid models by workload-weighted value and groups free models by provider", () => {
		const catalog = buildModelCatalog(sampleModels);

		expect(catalog.paid.map((model) => model.ref)).toEqual([
			"opencode-go/model-a",
			"opencode-go/model-b",
			"opencode-go/model-c",
			"opencode-go/model-d",
			"opencode-go/model-e",
			"opencode-go/model-f",
		]);
		expect(catalog.paid.map((model) => model.rank)).toEqual([1, 2, 3, 4, 5, 6]);

		const best = catalog.paid[0]!;
		// Default profile: 20% uncached input, 70% cache hit, 10% cache write, 1/3 output per input.
		// model-a: in=0.07 out=0.281 cacheRead=0.007 cacheWrite=0.07 context=1_048_000
		const expectedEffective = 0.2 * 0.07 + 0.7 * 0.007 + 0.1 * 0.07 + (1 / 3) * 0.281;
		const expectedFill = expectedEffective * 1.048;
		expect(best.pricing.inputPerMillion).toBeCloseTo(0.07, 10);
		expect(best.pricing.outputPerMillion).toBeCloseTo(0.281, 10);
		expect(best.pricing.blendedPerMillion).toBeCloseTo(expectedEffective, 10);
		expect(best.pricing.costToFillContextUsd).toBeCloseTo(expectedFill, 10);
		expect(best.pricing.valueScore).toBeCloseTo(1 / expectedFill, 10);
		expect(best.contextLimit).toBe(1_048_000);
		expect(best.pricing.scoredContextTokens).toBe(1_048_000);
		expect(best.pricing.cacheReadPerMillion).toBeCloseTo(0.007, 10);

		expect(catalog.free.opencodeGo.map((model) => model.ref)).toEqual([
			"opencode-go/go-free-1",
			"opencode-go/go-free-2",
		]);
		expect(catalog.free.opencode.map((model) => model.ref)).toEqual([
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
		]);
		expect(catalog.free.other.map((model) => model.ref)).toEqual(["other-provider/free-other"]);

		for (const model of [...catalog.free.opencodeGo, ...catalog.free.opencode, ...catalog.free.other]) {
			expect(model.rank).toBeNull();
			expect(model.isFree).toBe(true);
			expect(model.pricing.costToFillContextUsd).toBe(0);
			expect(model.pricing.valueScore).toBe(0);
		}
		expect(catalog.totalModels).toBe(12);
		expect(MODEL_SCORING.profile).toEqual(DEFAULT_WORKLOAD_PROFILE);
		expect(MODEL_SCORING.inputWeight + MODEL_SCORING.outputWeight).toBe(1);
	});

	it("selects the cost tier that applies at the scored context size", () => {
		const tiered: OpenCodeModel = {
			...paidModel("p", "tiered", 0, 0, 1_000_000),
			cost: [
				costTier(1, 2, {tier: {type: "context", size: 200_000}}),
				costTier(4, 8, {tier: {type: "context", size: 1_000_000}}),
			],
		};
		const smallContext: OpenCodeModel = {
			...paidModel("p", "small", 0, 0, 200_000),
			cost: [
				costTier(1, 2, {tier: {type: "context", size: 200_000}}),
				costTier(4, 8, {tier: {type: "context", size: 1_000_000}}),
			],
		};

		const large = analyzeModel(tiered)!;
		// Uses the 1M tier (covers scored context 1M).
		const largeEffective = 0.2 * 4 + 0.7 * 4 + 0.1 * 4 + (1 / 3) * 8; // no cache prices => fallback to input
		expect(large.pricing.inputPerMillion).toBe(4);
		expect(large.pricing.outputPerMillion).toBe(8);
		expect(large.pricing.blendedPerMillion).toBeCloseTo(largeEffective, 10);
		expect(large.pricing.costToFillContextUsd).toBeCloseTo(largeEffective * 1.0, 10);
		expect(large.pricing.scoredContextTokens).toBe(1_000_000);

		const small = analyzeModel(smallContext)!;
		const smallEffective = 0.2 * 1 + 0.7 * 1 + 0.1 * 1 + (1 / 3) * 2;
		expect(small.pricing.inputPerMillion).toBe(1);
		expect(small.pricing.outputPerMillion).toBe(2);
		expect(small.pricing.blendedPerMillion).toBeCloseTo(smallEffective, 10);
		expect(small.pricing.costToFillContextUsd).toBeCloseTo(smallEffective * 0.2, 10);
	});

	it("treats a model as paid when any tier is positive and prices it from the applicable positive tier", () => {
		const mixed: OpenCodeModel = {
			...freeModel("p", "promo", 500_000),
			cost: [
				costTier(0, 0, {tier: {type: "context", size: 200_000}}),
				costTier(2, 4, {tier: {type: "context", size: 500_000}}),
			],
		};
		const option = analyzeModel(mixed)!;
		const expectedEffective = 0.2 * 2 + 0.7 * 2 + 0.1 * 2 + (1 / 3) * 4;
		expect(option.isFree).toBe(false);
		expect(option.pricing.blendedPerMillion).toBeCloseTo(expectedEffective, 10);
		expect(option.pricing.costToFillContextUsd).toBeCloseTo(expectedEffective * 0.5, 10);

		const catalog = buildModelCatalog([mixed]);
		expect(catalog.paid).toHaveLength(1);
		expect(catalog.free.other).toHaveLength(0);
	});

	it("uses cache pricing when available (cache-heavy workloads favor cheap cache reads)", () => {
		const cheapCache: OpenCodeModel = {
			...paidModel("p", "cheap-cache", 1, 5, 200_000),
			cost: [{input: 1, output: 5, cache: {read: 0.01, write: 1.25}}],
		};
		const expensiveCache: OpenCodeModel = {
			...paidModel("p", "exp-cache", 1, 5, 200_000),
			cost: [{input: 1, output: 5, cache: {read: 1, write: 1.25}}],
		};

		const cheap = analyzeModel(cheapCache)!;
		const expensive = analyzeModel(expensiveCache)!;
		// Same input/output but cheap cache read makes effective cost much lower under default profile.
		expect(cheap.pricing.blendedPerMillion).toBeLessThan(expensive.pricing.blendedPerMillion);
		expect(cheap.pricing.valueScore).toBeGreaterThan(expensive.pricing.valueScore);

		// Explicit sanity check for cheap-cache effective price.
		const expected = 0.2 * 1 + 0.7 * 0.01 + 0.1 * 1.25 + (1 / 3) * 5;
		expect(cheap.pricing.blendedPerMillion).toBeCloseTo(expected, 10);
	});

	it("filters disabled/non-chat models, dedupes refs, and falls back to limit.input for context", () => {
		const models: OpenCodeModel[] = [
			paidModel("p", "a", 1, 1, 0, {limit: {input: 500_000}}),
			paidModel("p", "a", 0.001, 0.001, 1_000_000), // duplicate ref is ignored
			paidModel("p", "disabled", 0.01, 0.01, 1_000_000, {enabled: false}),
			{...paidModel("p", "embedding", 0.01, 0.01), type: "embedding"},
			{id: "no-provider", type: "chat"} as OpenCodeModel,
			paidModel("", "no-provider", 0.01, 0.01),
			freeModel("free", "missing-cost"),
		];
		const missingCost = models[models.length - 1]!;
		delete (missingCost as { cost?: unknown }).cost;

		const catalog = buildModelCatalog(models);
		expect(catalog.paid.map((model) => model.ref)).toEqual(["p/a"]);
		expect(catalog.paid[0]!.contextLimit).toBe(500_000);
		expect(catalog.free.other.map((model) => model.ref)).toEqual(["free/missing-cost"]);
		expect(catalog.totalModels).toBe(2);

		const withName: OpenCodeModel = {
			...paidModel("p", "named", 1, 1),
			name: "Friendly Name",
			capabilities: {tools: true, input: ["text", "image"], output: ["text"]},
		};
		const option = analyzeModel(withName)!;
		expect(option.name).toBe("Friendly Name");
		expect(option.supportsTools).toBe(true);
		expect(option.inputModalities).toEqual(["text", "image"]);
		expect(option.id).toBe("named");
	});

	it("treats a model with a zero-price only cost array as free and handles missing limits safely", () => {
		const option = analyzeModel(freeModel("opencode", "zero", 0))!;
		expect(option.isFree).toBe(true);
		// context=0 falls back to limit.input (200000 from the helper's default).
		expect(option.contextLimit).toBe(200_000);
		expect(option.pricing.costToFillContextUsd).toBe(0);
		expect(option.pricing.scoredContextTokens).toBe(200_000);

		const noLimits = analyzeModel(
			freeModel("opencode", "no-limits", 0, {limit: {context: 0, input: 0, output: 0}}),
		)!;
		expect(noLimits.contextLimit).toBe(0);
		expect(noLimits.inputLimit).toBeNull();
		expect(noLimits.outputLimit).toBeNull();
		expect(noLimits.pricing.costToFillContextUsd).toBe(0);
		expect(noLimits.pricing.scoredContextTokens).toBeNull();

		const zeroPaid = analyzeModel({
			...paidModel("p", "zero-paid", 0, 0, 0),
			cost: [costTier(0, 0)],
		})!;
		expect(zeroPaid.isFree).toBe(true);
	});
});
