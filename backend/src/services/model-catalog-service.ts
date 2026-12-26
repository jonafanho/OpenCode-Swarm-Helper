import {buildModelCatalog, MODEL_SCORING, type ModelCatalogResponse} from "@opencode-swarm-helper/shared";
import {SingleFlightCache} from "../lib/async-cache.js";
import type {OpencodeClient} from "./opencode-client.js";

interface RawCatalog {
	models: Awaited<ReturnType<OpencodeClient["fetchChatModels"]>>;
	fetchedAt: string;
}

export interface ModelCatalogServiceOptions {
	client: OpencodeClient;
	ttlMs: number;
	now?: () => Date;
}

/**
 * Fetches GET {opencodeUrl}/api/model?type=chat through a TTL cache and turns
 * the raw models into the ranked/free catalog shared with the frontend.
 */
export class ModelCatalogService {
	private readonly cache: SingleFlightCache<RawCatalog>;
	private readonly ttlMs: number;
	private readonly now: () => Date;

	constructor(private readonly options: ModelCatalogServiceOptions) {
		this.ttlMs = options.ttlMs;
		this.now = options.now ?? (() => new Date());
		this.cache = new SingleFlightCache<RawCatalog>(options.ttlMs, () => this.now().getTime());
	}

	async getCatalog(options: { refresh?: boolean } = {}): Promise<ModelCatalogResponse> {
		const raw = await this.cache.get(async () => {
			const models = await this.options.client.fetchChatModels();
			return {models, fetchedAt: this.now().toISOString()};
		}, {force: options.refresh === true});

		return {
			...buildModelCatalog(raw.models),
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
