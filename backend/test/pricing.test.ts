import {describe, expect, it} from "vitest";
import {analyzeModel, buildModelCatalog, MODEL_SCORING, type OpenCodeModel} from "@opencode-swarm-helper/shared";
import {costTier, freeModel, paidModel, sampleModels} from "./helpers.js";

describe("buildModelCatalog", () => {
	it("ranks paid models by value (context per blended dollar) and groups free models by provider", () => {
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
		expect(best.pricing.inputPerMillion).toBeCloseTo(0.07, 10);
		expect(best.pricing.outputPerMillion).toBeCloseTo(0.281, 10);
		expect(best.pricing.blendedPerMillion).toBeCloseTo(0.12275, 10);
		expect(best.pricing.costToFillContextUsd).toBeCloseTo(0.128642, 10);
		expect(best.pricing.valueScore).toBeCloseTo(1 / 0.128642, 10);
		expect(best.contextLimit).toBe(1_048_000);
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
		expect(MODEL_SCORING.inputWeight + MODEL_SCORING.outputWeight).toBe(1);
	});

	it("uses the base (non-tiered) rate for pricing even when tiered prices follow or precede it", () => {
		const tiered: OpenCodeModel = {
			...paidModel("p", "tiered", 0, 0, 1_000_000),
			cost: [
				costTier(1, 2, {tier: {type: "context", size: 200_000}}),
				costTier(4, 8, {tier: {type: "context", size: 1_000_000}}),
			],
		};
		const withBase: OpenCodeModel = {
			...paidModel("p", "with-base", 0, 0, 1_000_000),
			cost: [
				costTier(9, 9, {tier: {type: "context", size: 200_000}}),
				costTier(1, 2),
			],
		};

		const firstTier = analyzeModel(tiered)!;
		expect(firstTier.pricing.blendedPerMillion).toBeCloseTo(1.25, 10);
		expect(firstTier.pricing.costToFillContextUsd).toBeCloseTo(1.25, 10);
		expect(firstTier.pricing.valueScore).toBeCloseTo(1 / 1.25, 10);

		const base = analyzeModel(withBase)!;
		expect(base.pricing.blendedPerMillion).toBeCloseTo(1.25, 10);
		expect(base.pricing.costToFillContextUsd).toBeCloseTo(1.25, 10);
	});

	it("treats a model as paid when any tier is positive and prices it from the cheapest positive tier", () => {
		const mixed: OpenCodeModel = {
			...freeModel("p", "promo", 500_000),
			cost: [
				costTier(0, 0, {tier: {type: "context", size: 200_000}}),
				costTier(2, 4, {tier: {type: "context", size: 500_000}}),
			],
		};
		const option = analyzeModel(mixed)!;
		expect(option.isFree).toBe(false);
		expect(option.pricing.blendedPerMillion).toBeCloseTo(2.5, 10);
		expect(option.pricing.costToFillContextUsd).toBeCloseTo(1.25, 10);

		const catalog = buildModelCatalog([mixed]);
		expect(catalog.paid).toHaveLength(1);
		expect(catalog.free.other).toHaveLength(0);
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

		const noLimits = analyzeModel(
			freeModel("opencode", "no-limits", 0, {limit: {context: 0, input: 0, output: 0}}),
		)!;
		expect(noLimits.contextLimit).toBe(0);
		expect(noLimits.inputLimit).toBeNull();
		expect(noLimits.outputLimit).toBeNull();
		expect(noLimits.pricing.costToFillContextUsd).toBe(0);

		const zeroPaid = analyzeModel({
			...paidModel("p", "zero-paid", 0, 0, 0),
			cost: [costTier(0, 0)],
		})!;
		expect(zeroPaid.isFree).toBe(true);
	});
});
