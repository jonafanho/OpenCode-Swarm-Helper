import type {ConfigValidationResult, FreeModelGroups, ModelOption, ValidationIssue} from "@opencode-swarm-helper/shared";
import {errorMessage} from "../errors.js";
import {extractModelReferences} from "../lib/model-references.js";
import type {ModelCatalogService} from "./model-catalog-service.js";
import type {SchemaService, SchemaValidationError} from "./schema-service.js";

export interface ConfigValidationServiceOptions {
	schemaService: SchemaService;
	catalogService: ModelCatalogService;
	schemaUrl: string;
	now?: () => Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function joinPath(base: string, key: string | number): string {
	if (typeof key === "number") {
		return `${base}[${key}]`;
	}
	if (base === "") {
		return key;
	}
	return /^[A-Za-z_$][\w$-]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
}

/** Convert an AJV instancePath ("/agents/coder/fallback_models/0") to "agents.coder.fallback_models[0]". */
export function formatInstancePath(instancePath: string): string {
	if (!instancePath) {
		return "";
	}
	const segments = instancePath.split("/").slice(1);
	let result = "";
	for (const rawSegment of segments) {
		const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
		if (/^\d+$/.test(segment)) {
			result += `[${segment}]`;
		} else {
			result = result === "" ? segment : /^[A-Za-z_$][\w$-]*$/.test(segment) ? `${result}.${segment}` : `${result}[${JSON.stringify(segment)}]`;
		}
	}
	return result;
}

export function schemaErrorToIssue(error: SchemaValidationError): ValidationIssue {
	const parentPath = formatInstancePath(error.instancePath ?? "");
	const params = isRecord(error.params) ? error.params : {};

	if (error.keyword === "required" && typeof params.missingProperty === "string") {
		return {
			source: "schema",
			path: joinPath(parentPath, params.missingProperty),
			keyword: "required",
			message: `Missing required property "${params.missingProperty}".`,
		};
	}

	if (error.keyword === "additionalProperties" && typeof params.additionalProperty === "string") {
		return {
			source: "schema",
			path: joinPath(parentPath, params.additionalProperty),
			keyword: "additionalProperties",
			message: `Property "${params.additionalProperty}" is not allowed.`,
		};
	}

	return {
		source: "schema",
		...(parentPath ? {path: parentPath} : {}),
		...(error.keyword ? {keyword: error.keyword} : {}),
		message: error.message ?? "Value does not satisfy the schema.",
	};
}

function allCatalogRefs(catalog: { paid: ModelOption[]; free: FreeModelGroups }): Set<string> {
	const refs = new Set<string>();
	for (const model of [...catalog.paid, ...catalog.free.opencodeGo, ...catalog.free.opencode, ...catalog.free.other]) {
		refs.add(model.ref);
	}
	return refs;
}

export class ConfigValidationService {
	private readonly schemaService: SchemaService;
	private readonly catalogService: ModelCatalogService;
	private readonly schemaUrl: string;
	private readonly now: () => Date;

	constructor(options: ConfigValidationServiceOptions) {
		this.schemaService = options.schemaService;
		this.catalogService = options.catalogService;
		this.schemaUrl = options.schemaUrl;
		this.now = options.now ?? (() => new Date());
	}

	async validate(content: string): Promise<ConfigValidationResult> {
		const errors: ValidationIssue[] = [];
		let schemaFetchedAt: string | null = null;
		let modelsFetchedAt: string | null = null;

		const finish = (): ConfigValidationResult => ({
			valid: errors.length === 0,
			errors,
			checkedAt: this.now().toISOString(),
			schemaUrl: this.schemaUrl,
			schemaFetchedAt,
			modelsFetchedAt,
		});

		let parsed: unknown;
		try {
			parsed = JSON.parse(content);
		} catch (error) {
			errors.push({source: "json", message: `Invalid JSON: ${errorMessage(error)}`});
			return finish();
		}

		// 1. Validate against the opencode-swarm JSON schema.
		try {
			const schema = await this.schemaService.get();
			schemaFetchedAt = schema.fetchedAt;
			if (!schema.validate(parsed)) {
				const validationErrors = schema.errors() ?? [];
				if (validationErrors.length === 0) {
					errors.push({source: "schema", message: "Config does not satisfy the opencode-swarm schema."});
				} else {
					errors.push(...validationErrors.map(schemaErrorToIssue));
				}
			}
		} catch (error) {
			errors.push({
				source: "upstream",
				message: `Could not validate against the opencode-swarm schema: ${errorMessage(error)}`,
			});
		}

		// 2. Validate every configured model reference against /api/model?type=chat.
		try {
			const catalog = await this.catalogService.getCatalog();
			modelsFetchedAt = catalog.fetchedAt;
			const knownRefs = allCatalogRefs(catalog);
			const limitedRefs = new Set(
				[...catalog.paid, ...catalog.free.opencodeGo, ...catalog.free.opencode, ...catalog.free.other]
					.filter((model) => model.regionLimited)
					.map((model) => model.ref),
			);
			for (const ref of extractModelReferences(parsed)) {
				if (!knownRefs.has(ref.value)) {
					errors.push({
						source: "model",
						path: ref.path,
						message: `Unknown model "${ref.value}". Use "<providerID>/<modelID>" from the /api/model?type=chat catalog.`,
					});
				} else if (limitedRefs.has(ref.value)) {
					errors.push({
						source: "model",
						path: ref.path,
						message: `Model "${ref.value}" is not supported in this region.`,
					});
				}
			}
		} catch (error) {
			errors.push({
				source: "upstream",
				message: `Could not validate models against OpenCode: ${errorMessage(error)}`,
			});
		}

		return finish();
	}
}
