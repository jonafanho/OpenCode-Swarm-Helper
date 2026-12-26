import type {GeneratorModelStrategy, ModelCatalog, ModelOption} from "./types.js";

export interface BudgetSelection {
	selectedModel: string;
	includeOpencodeGoFree?: boolean;
	includeOpencodeFree?: boolean;
}

/**
 * Resolve the selected paid model and return it plus every more cost-effective
 * paid model (lower ranks), followed by any selected free-model groups.
 * Returns an empty array when selectedModel is not in the paid ranking.
 */
export function selectModelsForBudget(
	catalog: Pick<ModelCatalog, "paid" | "free">,
	selection: BudgetSelection,
): ModelOption[] {
	const selectedIndex = catalog.paid.findIndex((model) => model.ref === selection.selectedModel);
	if (selectedIndex === -1) {
		return [];
	}

	const paid = catalog.paid.slice(0, selectedIndex + 1);
	const free: ModelOption[] = [];
	if (selection.includeOpencodeGoFree === true) {
		free.push(...catalog.free.opencodeGo);
	}
	if (selection.includeOpencodeFree === true) {
		free.push(...catalog.free.opencode);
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
