import {buildGeneratorCandidates, FREE_MODEL_SELECTION, type GenerateConfigRequest, type GenerateConfigResponse, type ModelCatalogResponse, type ModelOption, selectModelsForBudget} from "@opencode-swarm-helper/shared";
import type {AppConfig} from "../config.js";
import {AppError, errorMessage} from "../errors.js";
import {extractModelReferences} from "../lib/model-references.js";
import {truncateText} from "../lib/text.js";
import type {ConfigValidationService} from "./config-validation-service.js";
import type {ModelCatalogService} from "./model-catalog-service.js";
import type {OpencodeClient} from "./opencode-client.js";
import type {SchemaService} from "./schema-service.js";

/**
 * Build the prompt sent to OpenCode's generate/text endpoint. The live schema
 * is embedded instead of a hard-coded example config so the instructions keep
 * working as opencode-swarm updates its schema.
 */
export function buildGenerationPrompt(modelRefs: readonly string[], schemaText: string): string {
	return [
		"use these models:",
		...modelRefs.map((ref) => `- ${ref}`),
		"",
		"to generate opencode-swarm.json, optimizing for quality and cost.",
		"",
		"Requirements:",
		"- Use every model listed above at least once in the generated config, in the model fields defined by the schema.",
		"- Only use model references from the list. Do not invent models. Keep the exact \"providerID/modelID\" spelling.",
		"- Prefer more cost-effective models (earlier in the list) for fallback slots and lower-stakes agents, and stronger models for the most critical agents.",
		"- The config must be valid against this JSON Schema:",
		schemaText,
		"",
		"reply with just the json and nothing else. Do not use Markdown code fences.",
	].join("\n");
}

function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
	try {
		return {ok: true, value: JSON.parse(text) as unknown};
	} catch (error) {
		return {ok: false, error: errorMessage(error)};
	}
}

/** Accept raw JSON, fenced JSON, or JSON surrounded by prose. */
export function parseGeneratedJson(rawText: string): unknown {
	let cleaned = rawText.trim().replace(/^\uFEFF/, "");

	// Prefer the contents of a Markdown fence, even if the model added prose around it.
	const fence = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(cleaned);
	if (fence?.[1] !== undefined) {
		cleaned = fence[1].trim();
	}

	let attempt = tryParseJson(cleaned);
	if (!attempt.ok) {
		const start = cleaned.indexOf("{");
		const end = cleaned.lastIndexOf("}");
		if (start >= 0 && end > start) {
			attempt = tryParseJson(cleaned.slice(start, end + 1));
		}
	}

	if (!attempt.ok) {
		throw new AppError(502, "GENERATION_INVALID_JSON", "The model did not return a valid JSON object.", {
			rawText: truncateText(rawText, 4_000),
		});
	}
	return attempt.value;
}

export interface GenerationServiceOptions {
	config: AppConfig;
	catalogService: ModelCatalogService;
	schemaService: SchemaService;
	validator: ConfigValidationService;
	client: OpencodeClient;
	now?: () => Date;
}

export class GenerationService {
	private readonly now: () => Date;

	constructor(private readonly options: GenerationServiceOptions) {
		this.now = options.now ?? (() => new Date());
	}

	async generate(request: GenerateConfigRequest): Promise<GenerateConfigResponse> {
		const catalog: ModelCatalogResponse = await this.options.catalogService.getCatalog();
		const isFreeOnly = request.selectedModel === FREE_MODEL_SELECTION;
		const selectedIndex = isFreeOnly ? -1 : catalog.paid.findIndex((model) => model.ref === request.selectedModel);
		const selected = selectedIndex >= 0 ? catalog.paid[selectedIndex] : undefined;
		if (!isFreeOnly && !selected) {
			throw new AppError(422, "MODEL_NOT_IN_CATALOG", `"${request.selectedModel}" is not a paid model in the current catalog.`, {
				selectedModel: request.selectedModel,
				paidModels: catalog.paid.length,
			});
		}
		if (selected?.regionLimited === true) {
			throw new AppError(422, "MODEL_NOT_IN_CATALOG", `"${request.selectedModel}" is region-limited and cannot be used for generation.`, {
				selectedModel: request.selectedModel,
				regionLimited: true,
			});
		}

		const usedModels: ModelOption[] = selectModelsForBudget(catalog, {
			selectedModel: request.selectedModel,
			includeOpencodeGoFree: request.includeOpencodeGoFree === true,
			includeOpencodeFree: request.includeOpencodeFree === true,
		});
		if (usedModels.length === 0) {
			throw new AppError(422, "MODEL_NOT_IN_CATALOG", isFreeOnly
				? "Select at least one free model group for free-only generation."
				: "No models were selected for generation.");
		}

		const generatorCandidates = buildGeneratorCandidates(catalog, {
			selectedModel: request.selectedModel,
			includeOpencodeGoFree: request.includeOpencodeGoFree === true,
			includeOpencodeFree: request.includeOpencodeFree === true,
		}, this.options.config.generatorModelStrategy);
		if (generatorCandidates.length === 0) {
			throw new AppError(422, "MODEL_NOT_IN_CATALOG", "No generator model was available for the selected budget.");
		}

		const schema = await this.options.schemaService.get();
		const usedRefs = usedModels.map((model) => model.ref);
		const prompt = buildGenerationPrompt(usedRefs, schema.schemaText);

		let rawText: string | undefined;
		let generator: ModelOption | undefined;
		let lastError: unknown;
		for (const candidate of generatorCandidates) {
			try {
				rawText = await this.options.client.generateText({
					prompt,
					providerID: candidate.providerID,
					id: candidate.id,
				});
				generator = candidate;
				break;
			} catch (error) {
				lastError = error;
			}
		}

		if (!generator || rawText === undefined) {
			throw lastError instanceof Error ? lastError : new AppError(502, "OPENCODE_API_ERROR", "Generation failed for all candidate models.");
		}

		const config = parseGeneratedJson(rawText);
		const content = `${JSON.stringify(config, null, 2)}\n`;
		const validation = await this.options.validator.validate(content);

		const configRefs = [...new Set(extractModelReferences(config).map((ref) => ref.value))];
		const configRefSet = new Set(configRefs);
		const usedRefSet = new Set(usedRefs);

		return {
			content,
			config,
			validation,
			generatorModel: {
				providerID: generator.providerID,
				id: generator.id,
				ref: generator.ref,
				strategy: this.options.config.generatorModelStrategy,
			},
			usedModels: usedRefs,
			coverage: {
				usedModels: usedRefs,
				modelsInConfig: configRefs,
				missingFromConfig: usedRefs.filter((ref) => !configRefSet.has(ref)),
				outsideSelection: configRefs.filter((ref) => !usedRefSet.has(ref)),
			},
			generatedAt: this.now().toISOString(),
		};
	}
}
