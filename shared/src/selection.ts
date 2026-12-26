import type {GeneratorModelStrategy, ModelCatalog, ModelOption} from "./types.js";
import {FREE_MODEL_SELECTION} from "./types.js";

export interface BudgetSelection {
	selectedModel: string;
	includeOpencodeGoFree?: boolean;
	includeOpencodeFree?: boolean;
}

/**
 * Resolve the selected paid model and return it plus every more cost-effective
 * paid model (lower ranks), followed by any selected free-model groups.
 * For the "free" selection, returns only selected free-model groups.
 * Returns an empty array when no usable models are selected.
 */
export function selectModelsForBudget(
	catalog: Pick<ModelCatalog, "paid" | "free">,
	selection: BudgetSelection,
): ModelOption[] {
	const free: ModelOption[] = [];
	if (selection.includeOpencodeGoFree === true) {
		free.push(...catalog.free.opencodeGo);
	}
	if (selection.includeOpencodeFree === true) {
		free.push(...catalog.free.opencode);
	}

	const wantsFreeOnly = selection.selectedModel === FREE_MODEL_SELECTION;
	let paid: ModelOption[] = [];
	if (!wantsFreeOnly) {
		const selectedIndex = catalog.paid.findIndex((model) => model.ref === selection.selectedModel);
		if (selectedIndex === -1) {
			return [];
		}
		paid = catalog.paid.slice(0, selectedIndex + 1);
	}

	const seen = new Set<string>();
	const result: ModelOption[] = [];
	for (const model of [...paid, ...free]) {
		if (seen.has(model.ref)) {
			continue;
		}
		seen.add(model.ref);
		result.push(model);
	}
	return result;
}

/**
 * Pick the model that handles the config-generation request.
 * cheapest-paid: the most cost-effective paid model in the selection (rank 1).
 * selected: the paid model the user picked as the price point.
 */
export function chooseGeneratorModel(
	paidModels: readonly ModelOption[],
	selectedModel: ModelOption,
	strategy: GeneratorModelStrategy,
): ModelOption {
	if (strategy === "selected") {
		return selectedModel;
	}
	return paidModels[0] ?? selectedModel;
}

export function buildGeneratorCandidates(
	catalog: Pick<ModelCatalog, "paid" | "free">,
	selection: BudgetSelection,
): ModelOption[] {
	const free: ModelOption[] = [];
	if (selection.includeOpencodeGoFree === true) {
		free.push(...catalog.free.opencodeGo);
	}
	if (selection.includeOpencodeFree === true) {
		free.push(...catalog.free.opencode);
	}

	const wantsFreeOnly = selection.selectedModel === FREE_MODEL_SELECTION;
	let paid: ModelOption[] = [];
	if (!wantsFreeOnly) {
		const selectedIndex = catalog.paid.findIndex((model) => model.ref === selection.selectedModel);
		if (selectedIndex !== -1) {
			paid = catalog.paid.slice(0, selectedIndex + 1);
		}
	}

	const seen = new Set<string>();
	const result: ModelOption[] = [];
	// Free first, then paid cheapest -> selected/most expensive within budget.
	for (const model of [...free, ...paid]) {
		if (seen.has(model.ref)) {
			continue;
		}
		seen.add(model.ref);
		result.push(model);
	}
	return result;
}
