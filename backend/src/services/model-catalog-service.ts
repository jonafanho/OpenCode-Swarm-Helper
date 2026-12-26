import {buildModelCatalog, MODEL_SCORING, type ModelCatalogResponse} from "@opencode-swarm-helper/shared";
import {SingleFlightCache} from "../lib/async-cache.js";
import type {OpencodeClient} from "./opencode-client.js";

interface RawCatalog {
	models: Awaited<ReturnType<OpencodeClient["fetchChatModels"]>>;
	regionLimitedRefs: string[];
	fetchedAt: string;
}

export interface ModelCatalogServiceOptions {
	client: OpencodeClient;
	ttlMs: number;
	now?: () => Date;
	fetchImpl?: typeof fetch;
	goModelsUrl?: string;
}

const DEFAULT_GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function fetchRegionLimitedRefs(url: string, fetchImpl: typeof fetch): Promise<string[]> {
	try {
		const response = await fetchImpl(url, {headers: {Accept: "application/json"}});
		if (!response.ok) {
			return [];
		}
		const payload = await response.json() as unknown;
		if (!isRecord(payload) || !Array.isArray(payload.data)) {
			return [];
		}
		const refs: string[] = [];
		for (const item of payload.data) {
			if (!isRecord(item) || typeof item.id !== "string") {
				continue;
			}
			const go = isRecord(item.go) ? item.go : null;
			if (go?.limited_regions === true) {
				refs.push(`opencode-go/${item.id}`);
			}
		}
		return refs;
	} catch {
		return [];
	}
}

/**
 * Fetches GET {opencodeUrl}/api/model?type=chat through a TTL cache and turns
 * the raw models into the ranked/free catalog shared with the frontend.
 */
export class ModelCatalogService {
	private readonly cache: SingleFlightCache<RawCatalog>;
	private readonly ttlMs: number;
	private readonly now: () => Date;
	private readonly fetchImpl: typeof fetch;
	private readonly goModelsUrl: string;

	constructor(private readonly options: ModelCatalogServiceOptions) {
		this.ttlMs = options.ttlMs;
		this.now = options.now ?? (() => new Date());
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
		this.goModelsUrl = options.goModelsUrl ?? DEFAULT_GO_MODELS_URL;
		this.cache = new SingleFlightCache<RawCatalog>(options.ttlMs, () => this.now().getTime());
	}

	async getCatalog(options: { refresh?: boolean } = {}): Promise<ModelCatalogResponse> {
		const raw = await this.cache.get(async () => {
			const [models, regionLimitedRefs] = await Promise.all([
				this.options.client.fetchChatModels(),
				fetchRegionLimitedRefs(this.goModelsUrl, this.fetchImpl),
			]);
			return {models, regionLimitedRefs, fetchedAt: this.now().toISOString()};
		}, {force: options.refresh === true});

		return {
			...buildModelCatalog(raw.models, {regionLimitedRefs: new Set(raw.regionLimitedRefs)}),
			fetchedAt: raw.fetchedAt,
			cacheTtlMs: this.ttlMs,
			scoring: MODEL_SCORING,
		};
	}

	/** Test/debug helper: drop the cached model list. */
	clear(): void {
		this.cache.clear();
	}
}
