import {describe, expect, it} from "vitest";
import {buildGeneratorCandidates, buildModelCatalog, selectModelsForBudget} from "@opencode-swarm-helper/shared";
import {sampleModels} from "./helpers.js";

const catalog = buildModelCatalog(sampleModels);

describe("selectModelsForBudget", () => {
	it("selects the chosen paid model plus every more cost-effective paid model", () => {
		const selected = selectModelsForBudget(catalog, {
			selectedModel: "opencode-go/model-d",
			includeOpencodeGoFree: false,
			includeOpencodeFree: false,
		});
		expect(selected.map((model) => model.ref)).toEqual([
			"opencode-go/model-a",
			"opencode-go/model-b",
			"opencode-go/model-c",
			"opencode-go/model-d",
		]);
	});

	it("includes free models only from checked providers", () => {
		const selected = selectModelsForBudget(catalog, {
			selectedModel: "opencode-go/model-a",
			includeOpencodeGoFree: true,
			includeOpencodeFree: false,
		});
		expect(selected.map((model) => model.ref)).toEqual([
			"opencode-go/model-a",
			"opencode-go/go-free-1",
			"opencode-go/go-free-2",
		]);

		const both = selectModelsForBudget(catalog, {
			selectedModel: "opencode-go/model-c",
			includeOpencodeGoFree: true,
			includeOpencodeFree: true,
		});
		expect(both.map((model) => model.ref)).toEqual([
			"opencode-go/model-a",
			"opencode-go/model-b",
			"opencode-go/model-c",
			"opencode-go/go-free-1",
			"opencode-go/go-free-2",
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
		]);
		// Free models from other providers are never included.
		expect(both.some((model) => model.ref === "other-provider/free-other")).toBe(false);
	});

	it("returns an empty selection for an unknown or free model", () => {
		expect(selectModelsForBudget(catalog, {selectedModel: "opencode-go/missing"})).toEqual([]);
		expect(selectModelsForBudget(catalog, {selectedModel: "opencode/free-1"})).toEqual([]);
	});

	it("excludes region-limited paid models from the selected budget", () => {
		const regionLimitedCatalog = buildModelCatalog(sampleModels, {
			regionLimitedRefs: new Set(["opencode-go/model-b"]),
		});
		const selected = selectModelsForBudget(regionLimitedCatalog, {
			selectedModel: "opencode-go/model-c",
			includeOpencodeGoFree: false,
			includeOpencodeFree: true,
		});
		expect(selected.map((model) => model.ref)).toEqual([
			"opencode-go/model-a",
			"opencode-go/model-c",
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
		]);
	});

	it("does not duplicate models when a free group overlaps with paid refs", () => {
		const overlapping = {
			paid: catalog.paid,
			free: {opencodeGo: [catalog.paid[0]!, catalog.paid[1]!], opencode: [], other: []},
		};
		const selected = selectModelsForBudget(overlapping, {
			selectedModel: "opencode-go/model-c",
			includeOpencodeGoFree: true,
		});
		expect(selected.map((model) => model.ref)).toEqual([
			"opencode-go/model-a",
			"opencode-go/model-b",
			"opencode-go/model-c",
		]);
	});
});

describe("buildGeneratorCandidates", () => {
	it("prefers free models, then cheapest paid models by default", () => {
		const candidates = buildGeneratorCandidates(catalog, {
			selectedModel: "opencode-go/model-c",
			includeOpencodeGoFree: false,
			includeOpencodeFree: true,
		}, "cheapest-paid");
		expect(candidates.map((model) => model.ref)).toEqual([
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
			"opencode-go/model-a",
			"opencode-go/model-b",
			"opencode-go/model-c",
		]);
	});

	it("prefers the selected paid model when strategy is \"selected\"", () => {
		const candidates = buildGeneratorCandidates(catalog, {
			selectedModel: "opencode-go/model-c",
			includeOpencodeGoFree: false,
			includeOpencodeFree: true,
		}, "selected");
		expect(candidates.map((model) => model.ref)).toEqual([
			"opencode-go/model-c",
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
			"opencode-go/model-a",
			"opencode-go/model-b",
		]);
	});

	it("returns only selected free models for free-only generation", () => {
		const candidates = buildGeneratorCandidates(catalog, {
			selectedModel: "free",
			includeOpencodeGoFree: true,
			includeOpencodeFree: false,
		}, "selected");
		expect(candidates.map((model) => model.ref)).toEqual([
			"opencode-go/go-free-1",
			"opencode-go/go-free-2",
		]);
	});

	it("returns an empty list for an unknown paid selection", () => {
		expect(buildGeneratorCandidates(catalog, {selectedModel: "opencode-go/missing"}, "cheapest-paid")).toEqual([]);
	});

	it("excludes region-limited paid models from candidates for both strategies", () => {
		const regionLimitedCatalog = buildModelCatalog(sampleModels, {
			regionLimitedRefs: new Set(["opencode-go/model-b"]),
		});
		const selection = {
			selectedModel: "opencode-go/model-c",
			includeOpencodeGoFree: false,
			includeOpencodeFree: true,
		};
		expect(buildGeneratorCandidates(regionLimitedCatalog, selection, "cheapest-paid").map((model) => model.ref)).toEqual([
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
			"opencode-go/model-a",
			"opencode-go/model-c",
		]);
		expect(buildGeneratorCandidates(regionLimitedCatalog, selection, "selected").map((model) => model.ref)).toEqual([
			"opencode-go/model-c",
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
			"opencode-go/model-a",
		]);
	});

	it("excludes the selected model when it is itself region-limited", () => {
		const regionLimitedCatalog = buildModelCatalog(sampleModels, {
			regionLimitedRefs: new Set(["opencode-go/model-c"]),
		});
		const selection = {
			selectedModel: "opencode-go/model-c",
			includeOpencodeGoFree: false,
			includeOpencodeFree: true,
		};
		for (const strategy of ["cheapest-paid", "selected"] as const) {
			const refs = buildGeneratorCandidates(regionLimitedCatalog, selection, strategy).map((model) => model.ref);
			expect(refs).toEqual([
				"opencode/free-1",
				"opencode/free-2",
				"opencode/free-3",
				"opencode-go/model-a",
				"opencode-go/model-b",
			]);
			expect(refs).not.toContain("opencode-go/model-c");
		}
	});

	it("returns an empty list when the selected model is region-limited and no other models are eligible", () => {
		const onlyModel = catalog.paid[0]!;
		const regionLimitedOnly = {
			paid: [{...onlyModel, regionLimited: true}],
			free: {opencodeGo: [], opencode: [], other: []},
		};
		for (const strategy of ["cheapest-paid", "selected"] as const) {
			expect(buildGeneratorCandidates(regionLimitedOnly, {selectedModel: onlyModel.ref}, strategy)).toEqual([]);
		}
	});
});
