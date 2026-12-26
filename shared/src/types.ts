/**
 * Shared API contracts for the OpenCode Swarm Helper backend and frontend.
 * Keep this package free of Node-only imports so Angular can consume it.
 */

export type ValidationSource = "json" | "schema" | "model" | "upstream";

export interface ValidationIssue {
	source: ValidationSource;
	/** Dot/bracket path into the config document, when applicable. */
	path?: string;
	message: string;
	keyword?: string;
}

export interface ConfigValidationResult {
	valid: boolean;
	errors: ValidationIssue[];
	checkedAt: string;
	schemaUrl: string;
	schemaFetchedAt: string | null;
	modelsFetchedAt: string | null;
}

export interface ConfigSnapshotInfo {
	name: string;
	size: number;
	modifiedAt: string;
}

export interface ConfigContentResponse {
	exists: boolean;
	path: string;
	content: string | null;
	modifiedAt: string | null;
	validation: ConfigValidationResult | null;
	snapshots: ConfigSnapshotInfo[];
}

export interface ConfigValidateRequest {
	content: string;
}

export interface ConfigSaveRequest {
	content: string;
}

export interface SnapshotDetail {
	info: ConfigSnapshotInfo;
	content: string;
}

export interface CommandResult {
	command: string;
	args: string[];
	/** Human-readable command for the dashboard. Never pass this to a shell. */
	display: string;
	ok: boolean;
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	durationMs: number;
	startedAt: string;
	finishedAt: string;
	error?: string;
}

export interface ConfigSaveResponse {
	saved: true;
	path: string;
	content: string;
	modifiedAt: string | null;
	validation: ConfigValidationResult;
	snapshot: ConfigSnapshotInfo | null;
	restart: CommandResult;
}

export interface ConfigResetResponse {
	reset: true;
	snapshot: ConfigSnapshotInfo | null;
	install: CommandResult;
	restart: CommandResult;
	config: ConfigContentResponse;
}

export interface ApiErrorBody {
	error: {
		code: string;
		message: string;
		details?: unknown;
	};
}

/* -------------------------------------------------------------------------- */
/* OpenCode models                                                             */

/* -------------------------------------------------------------------------- */

export interface OpenCodeModelCostTier {
	input?: number;
	output?: number;
	cache?: {
		read?: number;
		write?: number;
	} | null;
	tier?: {
		type?: string;
		size?: number;
	} | null;

	[key: string]: unknown;
}

export interface OpenCodeModelLimit {
	context?: number;
	input?: number;
	output?: number;

	[key: string]: unknown;
}

export interface OpenCodeModelCapabilities {
	tools?: boolean;
	input?: string[];
	output?: string[];

	[key: string]: unknown;
}

/** Subset of the objects returned by GET /api/model?type=chat that we rely on. */
export interface OpenCodeModel {
	id: string;
	modelID?: string;
	providerID: string;
	type?: string;
	family?: string;
	name?: string;
	cost?: OpenCodeModelCostTier[];
	limit?: OpenCodeModelLimit;
	capabilities?: OpenCodeModelCapabilities;
	status?: string;
	enabled?: boolean;

	[key: string]: unknown;
}

export interface OpenCodeModelsResponse {
	location?: {
		directory?: string;
	};
	data: OpenCodeModel[];
}

export interface WorkloadProfile {
	name: string;
	description: string;
	/** Fraction of input tokens that are uncached fresh reads. */
	uncachedInputRatio: number;
	/** Fraction of input tokens served from cache reads (hits). */
	cacheHitRatio: number;
	/** Fraction of input tokens written to cache. */
	cacheWriteRatio: number;
	/** Output tokens per 1 input token. */
	outputRatio: number;
	/** Fraction of the model context limit used when scoring cost-to-fill (0-1). */
	contextUtilization: number;
}

export interface ModelScoringInfo {
	name: string;
	description: string;
	profile: WorkloadProfile;
	/** @deprecated Use profile. Kept for backward compatibility with older clients. */
	inputWeight: number;
	/** @deprecated Use profile. Kept for backward compatibility with older clients. */
	outputWeight: number;
}

export interface ModelPricingInfo {
	/** USD per 1M input tokens, from the selected/base cost tier. */
	inputPerMillion: number;
	/** USD per 1M output tokens, from the selected/base cost tier. */
	outputPerMillion: number;
	cacheReadPerMillion: number | null;
	cacheWritePerMillion: number | null;
	/**
	 * Workload-weighted expected cost per 1M input tokens under the default profile.
	 * Includes uncached input, cache hits/writes, and output tokens (by output ratio).
	 */
	blendedPerMillion: number;
	/**
	 * Expected cost of filling the scored context window once, in USD.
	 * Uses the workload-weighted blended price and the context tier that applies.
	 */
	costToFillContextUsd: number | null;
	/** 1 / costToFillContextUsd. Higher is more cost-effective; 0 when unknown. */
	valueScore: number;
	/** Which context size (tokens) was used for scoring; null when unknown. */
	scoredContextTokens: number | null;
}

export interface ModelOption {
	/** "<providerID>/<id>" — the format used in opencode-swarm.json. */
	ref: string;
	providerID: string;
	id: string;
	name: string;
	contextLimit: number;
	inputLimit: number | null;
	outputLimit: number | null;
	supportsTools: boolean;
	inputModalities: string[];
	status: string | null;
	isFree: boolean;
	/** 1-based position in the paid ranking, or null for free models. */
	rank: number | null;
	pricing: ModelPricingInfo;
	/** True when OpenCode Go reports this model as limited in the current region. */
	regionLimited: boolean;
}

export interface FreeModelGroups {
	opencodeGo: ModelOption[];
	opencode: ModelOption[];
	other: ModelOption[];
}

export interface ModelCatalog {
	paid: ModelOption[];
	free: FreeModelGroups;
	totalModels: number;
}

export interface ModelCatalogResponse extends ModelCatalog {
	fetchedAt: string;
	cacheTtlMs: number;
	scoring: ModelScoringInfo;
}

/* -------------------------------------------------------------------------- */
/* Config generation                                                           */
/* -------------------------------------------------------------------------- */

export type GeneratorModelStrategy = "cheapest-paid" | "selected";

export const FREE_MODEL_SELECTION = "free";

export interface GenerateConfigRequest {
	/** Paid model ref from GET /api/models, or "free" to generate using only selected free models. */
	selectedModel: string;
	includeOpencodeGoFree?: boolean;
	includeOpencodeFree?: boolean;
}

export interface GenerationCoverage {
	usedModels: string[];
	modelsInConfig: string[];
	missingFromConfig: string[];
	outsideSelection: string[];
}

export interface GenerateConfigResponse {
	/** Pretty-printed JSON, ready to place in the config editor. */
	content: string;
	config: unknown;
	validation: ConfigValidationResult;
	generatorModel: {
		providerID: string;
		id: string;
		ref: string;
		strategy: GeneratorModelStrategy;
	};
	usedModels: string[];
	coverage: GenerationCoverage;
	generatedAt: string;
}

/* -------------------------------------------------------------------------- */
/* Updates                                                                     */

/* -------------------------------------------------------------------------- */

export interface OpenCodeUpdateInfo {
	currentVersion: string | null;
	latestVersion: string | null;
	updateAvailable: boolean;
	releaseUrl: string | null;
	releasePublishedAt: string | null;
}

export interface PluginUpdateInfo {
	name: string;
	currentVersion: string | null;
	/** Newest version reported by `opencode plugin check` or the npm registry. */
	latestVersion: string | null;
	updateAvailable: boolean;
	/** Cleaned combined stdout/stderr from `opencode plugin check`. */
	output: string;
}

export interface UpdateCheckResult {
	ok: boolean;
	checkedAt: string;
	hasUpdates: boolean;
	opencode: OpenCodeUpdateInfo;
	plugin: PluginUpdateInfo;
	errors: string[];
}

export interface UpdateStatusResponse {
	result: UpdateCheckResult | null;
	checking: boolean;
	lastAppliedAt: string | null;
	intervalMs: number;
}

export interface UpdateApplyResponse {
	ok: boolean;
	updated: boolean;
	before: UpdateCheckResult;
	steps: CommandResult[];
	restart: CommandResult | null;
	appliedAt: string | null;
	message: string;
}

export interface HealthResponse {
	status: "ok";
	service: string;
	version: string;
	time: string;
	uptimeSeconds: number;
}
