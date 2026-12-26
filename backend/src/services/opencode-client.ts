import type {OpenCodeModel, OpenCodeModelsResponse} from "@opencode-swarm-helper/shared";
import {AppError, errorMessage} from "../errors.js";
import {basicAuthHeader} from "../lib/auth.js";
import {truncateText} from "../lib/text.js";

export interface GenerateTextParams {
	prompt: string;
	providerID: string;
	id: string;
}

export interface OpencodeClient {
	fetchChatModels(): Promise<OpenCodeModel[]>;

	generateText(params: GenerateTextParams): Promise<string>;
}

export interface HttpOpencodeClientOptions {
	baseUrl: string;
	username: string;
	password: string;
	apiTimeoutMs: number;
	generationTimeoutMs: number;
	fetchImpl?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class HttpOpencodeClient implements OpencodeClient {
	private readonly baseUrl: string;
	private readonly authHeader: string;
	private readonly apiTimeoutMs: number;
	private readonly generationTimeoutMs: number;
	private readonly fetchImpl: typeof fetch;

	constructor(options: HttpOpencodeClientOptions) {
		this.baseUrl = options.baseUrl.replace(/\/+$/, "");
		this.authHeader = basicAuthHeader(options.username, options.password);
		this.apiTimeoutMs = options.apiTimeoutMs;
		this.generationTimeoutMs = options.generationTimeoutMs;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
	}

	private async requestJson(method: "GET" | "POST", pathAndQuery: string, body: unknown, timeoutMs: number): Promise<unknown> {
		const url = `${this.baseUrl}${pathAndQuery}`;
		let response: Response;
		try {
			response = await this.fetchImpl(url, {
				method,
				headers: {
					Accept: "application/json",
					Authorization: this.authHeader,
					...(body !== undefined ? {"Content-Type": "application/json"} : {}),
				},
				...(body !== undefined ? {body: JSON.stringify(body)} : {}),
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch (error) {
			const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
			throw new AppError(
				502,
				"OPENCODE_UNAVAILABLE",
				isTimeout
					? `OpenCode API ${method} ${pathAndQuery} timed out after ${timeoutMs}ms.`
					: `Could not reach OpenCode at ${this.baseUrl}: ${errorMessage(error)}`,
			);
		}

		const text = await response.text().catch(() => "");
		if (!response.ok) {
			if (response.status === 401 || response.status === 403) {
				throw new AppError(502, "OPENCODE_AUTH_FAILED", "OpenCode rejected the configured username/password.", {
					status: response.status,
				});
			}
			let upstreamMessage: string | undefined;
			try {
				const parsed: unknown = JSON.parse(text);
				if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === "string") {
					upstreamMessage = parsed.error.message;
				} else if (isRecord(parsed) && typeof parsed.message === "string") {
					upstreamMessage = parsed.message;
				}
			} catch {
				// Non-JSON error bodies are reported below.
			}
			throw new AppError(
				502,
				"OPENCODE_API_ERROR",
				`OpenCode API ${method} ${pathAndQuery} returned HTTP ${response.status}${upstreamMessage ? `: ${upstreamMessage}` : ""}.`,
				{status: response.status, body: truncateText(text, 2_000)},
			);
		}

		try {
			return JSON.parse(text) as unknown;
		} catch (error) {
			throw new AppError(502, "OPENCODE_INVALID_RESPONSE", `OpenCode returned invalid JSON: ${errorMessage(error)}`);
		}
	}

	async fetchChatModels(): Promise<OpenCodeModel[]> {
		const payload = await this.requestJson("GET", "/api/model?type=chat", undefined, this.apiTimeoutMs);
		if (!isRecord(payload) || !Array.isArray((payload as Partial<OpenCodeModelsResponse>).data)) {
			throw new AppError(502, "OPENCODE_INVALID_RESPONSE", "OpenCode /api/model?type=chat response did not contain a data array.");
		}
		return (payload as unknown as OpenCodeModelsResponse).data;
	}

	async generateText(params: GenerateTextParams): Promise<string> {
		const payload = await this.requestJson(
			"POST",
			"/api/experimental/generate/text",
			{
				prompt: params.prompt,
				model: {providerID: params.providerID, id: params.id},
			},
			this.generationTimeoutMs,
		);
		if (!isRecord(payload) || !isRecord(payload.data) || typeof payload.data.text !== "string") {
			throw new AppError(502, "OPENCODE_INVALID_RESPONSE", "OpenCode generate/text response did not contain data.text.");
		}
		return payload.data.text;
	}
}
