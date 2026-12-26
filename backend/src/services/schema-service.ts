import {createRequire} from "node:module";
import {SingleFlightCache} from "../lib/async-cache.js";
import {AppError, errorMessage} from "../errors.js";

// ajv v8 ships CommonJS with `export default` typings that do not line up with
// NodeNext ESM imports, so load it through createRequire and keep a narrow type.
interface CompiledValidator {
	(data: unknown): boolean;

	errors?: SchemaValidationError[] | null;
}

interface AjvLike {
	compile(schema: object): CompiledValidator;

	removeSchema(schemaKeyRef: object | string | RegExp): AjvLike;
}

type AjvCtor = new (options?: Record<string, unknown>) => AjvLike;
type AddFormats = (ajv: AjvLike) => AjvLike;

const require = createRequire(import.meta.url);
const Ajv2020 = (require("ajv/dist/2020") as { default: AjvCtor }).default;
const addFormats = require("ajv-formats") as AddFormats;

export type SchemaValidator = (data: unknown) => boolean;

export interface SchemaValidationError {
	instancePath?: string;
	message?: string;
	keyword?: string;
	params?: Record<string, unknown>;
}

export interface LoadedSchema {
	schemaUrl: string;
	fetchedAt: string;
	/** Raw schema text as fetched, for consumers such as the generation prompt. */
	schemaText: string;
	validate: SchemaValidator;
	/** Populated with the last errors after validate(data) returns false. */
	errors: () => SchemaValidationError[] | null | undefined;
}

export interface SchemaServiceOptions {
	url: string;
	ttlMs: number;
	timeoutMs: number;
	fetchImpl?: typeof fetch;
	now?: () => Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class SchemaService {
	private readonly cache: SingleFlightCache<LoadedSchema>;
	private readonly url: string;
	private readonly timeoutMs: number;
	private readonly fetchImpl: typeof fetch;
	private readonly now: () => Date;
	private ajv: AjvLike | undefined;

	constructor(options: SchemaServiceOptions) {
		this.url = options.url;
		this.timeoutMs = options.timeoutMs;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
		this.now = options.now ?? (() => new Date());
		this.cache = new SingleFlightCache<LoadedSchema>(options.ttlMs, () => this.now().getTime());
	}

	private getAjv(): AjvLike {
		if (!this.ajv) {
			this.ajv = new Ajv2020({allErrors: true, strict: false});
			addFormats(this.ajv);
		}
		return this.ajv;
	}

	async get(options: { force?: boolean } = {}): Promise<LoadedSchema> {
		return this.cache.get(() => this.load(), options);
	}

	private async load(): Promise<LoadedSchema> {
		let response: Response;
		try {
			response = await this.fetchImpl(this.url, {
				headers: {Accept: "application/json", "User-Agent": "opencode-swarm-helper"},
				signal: AbortSignal.timeout(this.timeoutMs),
			});
		} catch (error) {
			throw new AppError(502, "SCHEMA_FETCH_FAILED", `Could not fetch opencode-swarm schema from ${this.url}: ${errorMessage(error)}`);
		}

		if (!response.ok) {
			throw new AppError(502, "SCHEMA_FETCH_FAILED", `Schema request to ${this.url} returned HTTP ${response.status}.`);
		}

		let raw: string;
		try {
			raw = await response.text();
		} catch (error) {
			throw new AppError(502, "SCHEMA_FETCH_FAILED", `Could not read schema response: ${errorMessage(error)}`);
		}

		let schema: unknown;
		try {
			schema = JSON.parse(raw);
		} catch (error) {
			throw new AppError(502, "SCHEMA_INVALID", `Schema at ${this.url} is not valid JSON: ${errorMessage(error)}`);
		}
		if (!isRecord(schema)) {
			throw new AppError(502, "SCHEMA_INVALID", `Schema at ${this.url} is not a JSON object.`);
		}

		try {
			const ajv = this.getAjv();
			// Forced reloads recompile the same schema against one Ajv instance; drop
			// the previous compilation first so its $id does not collide.
			const schemaId = isRecord(schema) && typeof schema.$id === "string" ? schema.$id : undefined;
			if (schemaId !== undefined && schemaId.length > 0) {
				ajv.removeSchema(schemaId);
			}
			const validate = ajv.compile(schema);
			return {
				schemaUrl: this.url,
				fetchedAt: this.now().toISOString(),
				schemaText: raw,
				validate: (data: unknown) => validate(data),
				errors: () => validate.errors ?? null,
			};
		} catch (error) {
			throw new AppError(502, "SCHEMA_INVALID", `Could not compile JSON schema from ${this.url}: ${errorMessage(error)}`);
		}
	}

	peek(): LoadedSchema | undefined {
		return this.cache.peek();
	}

	clear(): void {
		this.cache.clear();
	}
}
