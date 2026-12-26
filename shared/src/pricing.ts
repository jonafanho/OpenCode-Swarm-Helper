import type {FreeModelGroups, ModelCatalog, ModelOption, ModelPricingInfo, ModelScoringInfo, OpenCodeModel, OpenCodeModelCostTier, WorkloadProfile} from "./types.js";

/** Legacy weights kept for backward compatibility. */
export const INPUT_COST_WEIGHT = 0.75;
export const OUTPUT_COST_WEIGHT = 0.25;

/**
 * Default workload profile for ranking.
 *
 * Assumptions (tunable): coding-agent style mix where most prompt context is
 * cached across turns, with moderate output. This is a ranking heuristic, not a
 * bill predictor; users with different workloads should interpret ranks accordingly.
 */
export const DEFAULT_WORKLOAD_PROFILE: WorkloadProfile = {
	name: "agentic-default",
	description:
		"Assumes 20% uncached input, 70% cache-hit input, 10% cache-write input, " +
		"0.33 output tokens per input token, and full context utilization. " +
		"Cache prices fall back to input price when unavailable.",
	uncachedInputRatio: 0.2,
	cacheHitRatio: 0.7,
	cacheWriteRatio: 0.1,
	outputRatio: 1 / 3,
	contextUtilization: 1,
};

export const MODEL_SCORING: ModelScoringInfo = {
	name: "workload-cost-effectiveness",
	description:
		"Paid models are ranked by workload-weighted expected cost to fill the scored context window. " +
		"Cost per 1M input tokens = uncached*input + cache_hit*cache_read + cache_write*cache_write + output_ratio*output, " +
		"using the cost tier that applies at the scored context size. " +
		"Value score = 1 / cost_to_fill_context_usd (higher is more cost-effective). " +
		"Ties break on lower effective cost, then larger context, then model ref.",
	profile: DEFAULT_WORKLOAD_PROFILE,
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

function tierSize(tier: OpenCodeModelCostTier): number | null {
	const size = tier.tier?.size;
	return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : null;
}

function baseCostTier(costs: OpenCodeModelCostTier[]): OpenCodeModelCostTier {
	const base = costs.find((tier) => isRecord(tier) && !isRecord(tier.tier));
	return base ?? costs.find(isRecord) ?? {};
}

/**
 * Pick the cost tier that applies at `contextTokens`.
 * - Prefer the smallest tier whose size >= contextTokens (the applicable bucket).
 * - If no sized tier covers it, use the largest sized tier.
 * - Fall back to the base (non-tiered) tier.
 */
function selectCostTier(costs: OpenCodeModelCostTier[], contextTokens: number): OpenCodeModelCostTier {
	if (costs.length === 0) {
		return {};
	}
	const sized = costs
		.map((tier) => ({tier, size: tierSize(tier)}))
		.filter((entry): entry is { tier: OpenCodeModelCostTier; size: number } => entry.size !== null)
		.sort((a, b) => a.size - b.size);

	if (sized.length > 0 && contextTokens > 0) {
		const covering = sized.find((entry) => entry.size >= contextTokens);
		return (covering ?? sized[sized.length - 1]!).tier;
	}

	return baseCostTier(costs);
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

function effectiveInputPricePerMillion(
	tier: OpenCodeModelCostTier,
	profile: WorkloadProfile,
): { input: number; output: number; cacheRead: number | null; cacheWrite: number | null; effectivePerMillionInput: number } {
	const input = nonNegativeNumber(tier.input);
	const output = nonNegativeNumber(tier.output);
	const cacheRead = optionalNonNegative(tier.cache?.read);
	const cacheWrite = optionalNonNegative(tier.cache?.write);

	// Fall back to input price when cache pricing is unknown (conservative: no cache discount).
	const cacheReadPrice = cacheRead ?? input;
	const cacheWritePrice = cacheWrite ?? input;

	const uncached = Math.max(0, profile.uncachedInputRatio);
	const cacheHit = Math.max(0, profile.cacheHitRatio);
	const cacheWriteRatio = Math.max(0, profile.cacheWriteRatio);
	const outputRatio = Math.max(0, profile.outputRatio);

	const effectivePerMillionInput =
		uncached * input +
		cacheHit * cacheReadPrice +
		cacheWriteRatio * cacheWritePrice +
		outputRatio * output;

	return {input, output, cacheRead, cacheWrite, effectivePerMillionInput};
}

function hasPositivePrice(tier: OpenCodeModelCostTier): boolean {
	const input = nonNegativeNumber(tier.input);
	const output = nonNegativeNumber(tier.output);
	const cacheRead = optionalNonNegative(tier.cache?.read) ?? 0;
	const cacheWrite = optionalNonNegative(tier.cache?.write) ?? 0;
	return input > 0 || output > 0 || cacheRead > 0 || cacheWrite > 0;
}

function analyzeCosts(
	costs: unknown,
	scoredContextTokens: number,
	profile: WorkloadProfile,
): { input: number; output: number; cacheRead: number | null; cacheWrite: number | null; price: number; isFree: boolean } {
	const tiers = Array.isArray(costs) ? costs.filter((cost): cost is OpenCodeModelCostTier => isRecord(cost)) : [];

	// Free only when every listed tier is free (or no cost information exists).
	const isFree = !tiers.some((tier) => hasPositivePrice(tier));
	if (isFree) {
		return {input: 0, output: 0, cacheRead: null, cacheWrite: null, price: 0, isFree: true};
	}

	// Use the tier that applies at the scored context when possible.
	const selected = selectCostTier(tiers, scoredContextTokens);
	const selectedPricing = effectiveInputPricePerMillion(selected, profile);
	if (selectedPricing.effectivePerMillionInput > 0 || hasPositivePrice(selected)) {
		return {
			input: selectedPricing.input,
			output: selectedPricing.output,
			cacheRead: selectedPricing.cacheRead,
			cacheWrite: selectedPricing.cacheWrite,
			price: selectedPricing.effectivePerMillionInput,
			isFree: false,
		};
	}

	// Rare case: selected tier is free (e.g. promo base) but other tiers are paid.
	// Rank by the cheapest positive effective price across paid tiers.
	const paidTierPricing = tiers
		.filter((tier) => hasPositivePrice(tier))
		.map((tier) => effectiveInputPricePerMillion(tier, profile))
		.filter((entry) => entry.effectivePerMillionInput > 0)
		.sort((a, b) => a.effectivePerMillionInput - b.effectivePerMillionInput)[0];
	if (!paidTierPricing) {
		return {input: 0, output: 0, cacheRead: null, cacheWrite: null, price: 0, isFree: true};
	}
	return {
		input: paidTierPricing.input,
		output: paidTierPricing.output,
		cacheRead: paidTierPricing.cacheRead,
		cacheWrite: paidTierPricing.cacheWrite,
		price: paidTierPricing.effectivePerMillionInput,
		isFree: false,
	};
}

export interface AnalyzeModelOptions {
	regionLimited?: boolean;
	profile?: WorkloadProfile;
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

	const profile = options.profile ?? DEFAULT_WORKLOAD_PROFILE;
	const context = contextWindow(model);
	const scoredContextTokens = context > 0 ? Math.floor(context * Math.max(0, Math.min(1, profile.contextUtilization))) : 0;
	const costs = analyzeCosts(model.cost, scoredContextTokens, profile);
	const contextMillions = scoredContextTokens / 1_000_000;
	const costToFillContextUsd = costs.isFree ? 0 : scoredContextTokens > 0 ? costs.price * contextMillions : null;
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
		scoredContextTokens: scoredContextTokens > 0 ? scoredContextTokens : null,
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
	/** Workload profile used for cost-effectiveness scoring. Defaults to DEFAULT_WORKLOAD_PROFILE. */
	profile?: WorkloadProfile;
}

/**
 * Classify and sort chat models from OpenCode.
 * - Paid models: all models with a positive base or tier price, sorted most cost-effective first.
 * - Free groups: all-free models split into opencode-go, opencode, and other providers.
 */
export function buildModelCatalog(models: readonly OpenCodeModel[], options: BuildModelCatalogOptions = {}): ModelCatalog {
	const unique = new Map<string, ModelOption>();
	const profile = options.profile ?? DEFAULT_WORKLOAD_PROFILE;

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
		const optionBase = analyzeModel(model, {profile});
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
