import type {GeneratorModelStrategy, ModelCatalog, ModelOption} from "./types.js";
import {FREE_MODEL_SELECTION} from "./types.js";

export interface BudgetSelection {
	selectedModel: string;
	includeOpencodeGoFree?: boolean;
	includeOpencodeFree?: boolean;
}

function uniqueModels(models: readonly ModelOption[]): ModelOption[] {
	const seen = new Set<string>();
	const result: ModelOption[] = [];
	for (const model of models) {
		if (seen.has(model.ref)) {
			continue;
		}
		seen.add(model.ref);
		result.push(model);
	}
	return result;
}

function selectedFreeModels(catalog: Pick<ModelCatalog, "free">, selection: BudgetSelection): ModelOption[] {
	const free: ModelOption[] = [];
	if (selection.includeOpencodeGoFree === true) {
		free.push(...catalog.free.opencodeGo.filter((model) => !model.regionLimited));
	}
	if (selection.includeOpencodeFree === true) {
		free.push(...catalog.free.opencode.filter((model) => !model.regionLimited));
	}
	return free;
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
	const free = selectedFreeModels(catalog, selection);
	const wantsFreeOnly = selection.selectedModel === FREE_MODEL_SELECTION;
	let paid: ModelOption[] = [];
	if (!wantsFreeOnly) {
		const selectedIndex = catalog.paid.findIndex((model) => model.ref === selection.selectedModel);
		if (selectedIndex === -1) {
			return [];
		}
		paid = catalog.paid.slice(0, selectedIndex + 1).filter((model) => !model.regionLimited);
	}
	return uniqueModels([...paid, ...free]);
}

/**
 * Build an ordered list of models to try for generation. The prompt budget is
 * selected separately by {@link selectModelsForBudget}; this list controls
 * which model is attempted first and which ones are fallbacks.
 *
 * - cheapest-paid: prefer selected free models, then paid models from most
 *   cost-effective to the selected price point.
 * - selected: prefer the selected paid model, then selected free models, then
 *   remaining paid models in the budget as fallbacks.
 * - free-only: selected free models only.
 */
export function buildGeneratorCandidates(
	catalog: Pick<ModelCatalog, "paid" | "free">,
	selection: BudgetSelection,
	strategy: GeneratorModelStrategy = "cheapest-paid",
): ModelOption[] {
	const free = selectedFreeModels(catalog, selection);
	const wantsFreeOnly = selection.selectedModel === FREE_MODEL_SELECTION;
	if (wantsFreeOnly) {
		return uniqueModels(free);
	}

	const selectedIndex = catalog.paid.findIndex((model) => model.ref === selection.selectedModel);
	if (selectedIndex === -1) {
		return [];
	}

	const paidBudget = catalog.paid.slice(0, selectedIndex + 1).filter((model) => !model.regionLimited);
	const selected = paidBudget.find((model) => model.ref === selection.selectedModel);
	if (!selected) {
		return uniqueModels([...free, ...paidBudget]);
	}

	if (strategy === "selected") {
		const remainingPaid = paidBudget.filter((model) => model.ref !== selected.ref);
		return uniqueModels([selected, ...free, ...remainingPaid]);
	}

	return uniqueModels([...free, ...paidBudget]);
}
