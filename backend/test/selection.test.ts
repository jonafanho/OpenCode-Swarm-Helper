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
});
