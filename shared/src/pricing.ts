import type {FreeModelGroups, ModelCatalog, ModelOption, ModelPricingInfo, ModelScoringInfo, OpenCodeModel, OpenCodeModelCostTier} from "./types.js";

export const INPUT_COST_WEIGHT = 0.75;
export const OUTPUT_COST_WEIGHT = 0.25;

export const MODEL_SCORING: ModelScoringInfo = {
	name: "context-per-dollar",
	description:
		"Paid models are ranked by value score, the inverse of the blended cost to fill the model context window once. " +
		"Cost to fill = blended price per 1M tokens × context window in millions. " +
		"Blended price = 75% input price + 25% output price using the base (non-tiered) rate. " +
		"Higher value score is more cost-effective. Ties break on lower blended price, then larger context, then model ref.",
	inputWeight: INPUT_COST_WEIGHT,
	outputWeight: OUTPUT_COST_WEIGHT,
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveNumber(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function nonNegativeNumber(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function optionalNonNegative(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function baseCostTier(costs: OpenCodeModelCostTier[]): OpenCodeModelCostTier {
	const base = costs.find((tier) => isRecord(tier) && !isRecord(tier.tier));
	return base ?? costs.find(isRecord) ?? {};
}

function contextWindow(model: OpenCodeModel): number {
	const context = positiveNumber(model.limit?.context);
	if (context > 0) {
		return context;
	}
	return positiveNumber(model.limit?.input);
}

function modelId(model: OpenCodeModel): string {
	if (typeof model.id === "string" && model.id.length > 0) {
		return model.id;
	}
	if (typeof model.modelID === "string" && model.modelID.length > 0) {
		return model.modelID;
	}
	return "";
}

function blendedPrice(input: number, output: number): number {
	return input * INPUT_COST_WEIGHT + output * OUTPUT_COST_WEIGHT;
}

function analyzeCosts(costs: unknown): { input: number; output: number; cacheRead: number | null; cacheWrite: number | null; price: number; isFree: boolean } {
	const tiers = Array.isArray(costs) ? costs.filter((cost): cost is OpenCodeModelCostTier => isRecord(cost)) : [];
	const base = baseCostTier(tiers);
	const input = nonNegativeNumber(base.input);
	const output = nonNegativeNumber(base.output);
	const basePrice = blendedPrice(input, output);

	const positiveTierPrices = tiers
		.map((tier) => blendedPrice(nonNegativeNumber(tier.input), nonNegativeNumber(tier.output)))
		.filter((price) => price > 0);

	// Free only when every listed tier is free (or no cost information exists).
	const isFree = positiveTierPrices.length === 0;

	// Rare case: free base tier with paid tiers above a context threshold. Rank by
	// the cheapest positive paid tier so the model still lands in the paid list.
	const price = isFree ? 0 : basePrice > 0 ? basePrice : Math.min(...positiveTierPrices);

	return {
		input,
		output,
		cacheRead: optionalNonNegative(base.cache?.read),
		cacheWrite: optionalNonNegative(base.cache?.write),
		price,
		isFree,
	};
}

export interface AnalyzeModelOptions {
	regionLimited?: boolean;
}

/** Build the raw pricing/option record for one model. Rank is assigned later. */
export function analyzeModel(model: OpenCodeModel, options: AnalyzeModelOptions = {}): ModelOption | null {
	if (!isRecord(model)) {
		return null;
	}
	const providerID = typeof model.providerID === "string" ? model.providerID : "";
	const id = modelId(model);
	if (!providerID || !id) {
		return null;
	}

	const costs = analyzeCosts(model.cost);
	const context = contextWindow(model);
	const contextMillions = context / 1_000_000;
	const costToFillContextUsd = costs.isFree ? 0 : context > 0 ? costs.price * contextMillions : null;
	const valueScore =
		!costs.isFree && costToFillContextUsd !== null && costToFillContextUsd > 0 ? 1 / costToFillContextUsd : 0;

	const pricing: ModelPricingInfo = {
		inputPerMillion: costs.input,
		outputPerMillion: costs.output,
		cacheReadPerMillion: costs.cacheRead,
		cacheWritePerMillion: costs.cacheWrite,
		blendedPerMillion: costs.price,
		costToFillContextUsd,
		valueScore,
	};

	const limit = model.limit;
	const capabilities = model.capabilities;

	return {
		ref: `${providerID}/${id}`,
		providerID,
		id,
		name: typeof model.name === "string" && model.name.length > 0 ? model.name : id,
		contextLimit: context,
		inputLimit: positiveNumber(limit?.input) || null,
		outputLimit: positiveNumber(limit?.output) || null,
		supportsTools: capabilities?.tools === true,
		inputModalities: Array.isArray(capabilities?.input)
			? capabilities.input.filter((item): item is string => typeof item === "string")
			: [],
		status: typeof model.status === "string" ? model.status : null,
		isFree: costs.isFree,
		rank: null,
		pricing,
		regionLimited: options.regionLimited === true,
	};
}

function comparePaidModels(a: ModelOption, b: ModelOption): number {
	if (b.pricing.valueScore !== a.pricing.valueScore) {
		return b.pricing.valueScore - a.pricing.valueScore;
	}
	if (a.pricing.blendedPerMillion !== b.pricing.blendedPerMillion) {
		return a.pricing.blendedPerMillion - b.pricing.blendedPerMillion;
	}
	if (b.contextLimit !== a.contextLimit) {
		return b.contextLimit - a.contextLimit;
	}
	return a.ref.localeCompare(b.ref);
}

function compareFreeModels(a: ModelOption, b: ModelOption): number {
	if (b.contextLimit !== a.contextLimit) {
		return b.contextLimit - a.contextLimit;
	}
	const byName = a.name.localeCompare(b.name);
	if (byName !== 0) {
		return byName;
	}
	return a.ref.localeCompare(b.ref);
}

export interface BuildModelCatalogOptions {
	/** Model refs (providerID/id) that are region-limited and should be marked unavailable. */
	regionLimitedRefs?: ReadonlySet<string>;
}

/**
 * Classify and sort chat models from OpenCode.
 * - Paid models: all models with a positive base or tier price, sorted most cost-effective first.
 * - Free groups: all-free models split into opencode-go, opencode, and other providers.
 */
export function buildModelCatalog(models: readonly OpenCodeModel[], options: BuildModelCatalogOptions = {}): ModelCatalog {
	const unique = new Map<string, ModelOption>();

	for (const model of models) {
		if (!isRecord(model)) {
			continue;
		}
		if (model.enabled === false) {
			continue;
		}
		if (typeof model.type === "string" && model.type !== "chat") {
			continue;
		}
		const optionBase = analyzeModel(model);
		const option = optionBase ? {
			...optionBase,
			regionLimited: optionBase.regionLimited || options.regionLimitedRefs?.has(optionBase.ref) === true,
		} : null;
		if (!option) {
			continue;
		}
		if (!unique.has(option.ref)) {
			unique.set(option.ref, option);
		}
	}

	const allOptions = [...unique.values()];
	const paid = allOptions
		.filter((option) => !option.isFree)
		.sort(comparePaidModels)
		.map((option, index) => ({...option, rank: index + 1}));
	const freeOptions = allOptions.filter((option) => option.isFree).sort(compareFreeModels);

	const free: FreeModelGroups = {
		opencodeGo: freeOptions.filter((option) => option.providerID === "opencode-go"),
		opencode: freeOptions.filter((option) => option.providerID === "opencode"),
		other: freeOptions.filter((option) => option.providerID !== "opencode-go" && option.providerID !== "opencode"),
	};

	return {
		paid,
		free,
		totalModels: allOptions.length,
	};
}
