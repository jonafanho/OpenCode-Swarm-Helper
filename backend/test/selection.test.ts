import {describe, expect, it} from "vitest";
import {buildModelCatalog, chooseGeneratorModel, selectModelsForBudget} from "@opencode-swarm-helper/shared";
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

describe("chooseGeneratorModel", () => {
	it("uses the most cost-effective eligible model by default", () => {
		const paid = catalog.paid.slice(0, 3);
		const selected = paid[2]!;
		expect(chooseGeneratorModel(paid, selected, "cheapest-paid").ref).toBe("opencode-go/model-a");
	});

	it("uses the user-selected model when strategy is \"selected\"", () => {
		const paid = catalog.paid.slice(0, 3);
		const selected = paid[2]!;
		expect(chooseGeneratorModel(paid, selected, "selected").ref).toBe(selected.ref);
	});

	it("falls back to the selected model when the eligible list is empty", () => {
		const selected = catalog.paid[0]!;
		expect(chooseGeneratorModel([], selected, "cheapest-paid").ref).toBe(selected.ref);
	});
});
