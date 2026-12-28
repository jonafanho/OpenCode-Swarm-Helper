import fs from "node:fs";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, {type FastifyInstance, type FastifyServerOptions} from "fastify";
import type {ApiErrorBody, GenerateConfigRequest, HealthResponse} from "@opencode-swarm-helper/shared";
import {type AppConfig, loadConfig, SERVICE_NAME, SERVICE_VERSION} from "./config.js";
import {AppError, isAppError} from "./errors.js";
import {verifyBasicAuthorization} from "./lib/auth.js";
import {type CommandRunner, ProcessCommandRunner} from "./lib/command-runner.js";
import {Mutex} from "./lib/mutex.js";
import {SnapshotStore} from "./lib/snapshot-store.js";
import {ConfigService, type LoggerLike} from "./services/config-service.js";
import {ConfigValidationService} from "./services/config-validation-service.js";
import {GenerationService} from "./services/generation-service.js";
import {ModelCatalogService} from "./services/model-catalog-service.js";
import {HttpOpencodeClient} from "./services/opencode-client.js";
import {SchemaService} from "./services/schema-service.js";
import {SystemService} from "./services/system-service.js";
import {UpdateService} from "./services/update-service.js";

export interface BuildAppOptions {
	config?: AppConfig;
	runner?: CommandRunner;
	fetchImpl?: typeof fetch;
	now?: () => Date;
	logger?: FastifyServerOptions["logger"];
	/** Start the 10-minute update polling loop (and initial check). Defaults to true. */
	startScheduler?: boolean;
	/** Override the Angular build output directory. */
	frontendDistDir?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireJsonObject(body: unknown): Record<string, unknown> {
	if (!isRecord(body)) {
		throw new AppError(400, "INVALID_REQUEST_BODY", "Request body must be a JSON object.");
	}
	return body;
}

function requireContent(body: unknown): string {
	const obj = requireJsonObject(body);
	if (typeof obj.content !== "string") {
		throw new AppError(400, "INVALID_REQUEST_BODY", "Field \"content\" must be a string.");
	}
	return obj.content;
}

function parseGenerateRequest(body: unknown): GenerateConfigRequest {
	const obj = requireJsonObject(body);
	if (typeof obj.selectedModel !== "string" || obj.selectedModel.trim() === "") {
		throw new AppError(400, "INVALID_REQUEST_BODY", "Field \"selectedModel\" must be a non-empty model reference string.");
	}
	const parsed: GenerateConfigRequest = {selectedModel: obj.selectedModel.trim()};
	if (obj.includeOpencodeGoFree !== undefined) {
		if (typeof obj.includeOpencodeGoFree !== "boolean") {
			throw new AppError(400, "INVALID_REQUEST_BODY", "Field \"includeOpencodeGoFree\" must be a boolean.");
		}
		parsed.includeOpencodeGoFree = obj.includeOpencodeGoFree;
	}
	if (obj.includeOpencodeFree !== undefined) {
		if (typeof obj.includeOpencodeFree !== "boolean") {
			throw new AppError(400, "INVALID_REQUEST_BODY", "Field \"includeOpencodeFree\" must be a boolean.");
		}
		parsed.includeOpencodeFree = obj.includeOpencodeFree;
	}
	return parsed;
}

function isRefreshRequested(query: unknown): boolean {
	if (!isRecord(query)) {
		return false;
	}
	const value = query.refresh;
	return value === "1" || value === "true";
}

function apiErrorBody(code: string, message: string, details?: unknown): ApiErrorBody {
	return {error: {code, message, ...(details !== undefined ? {details} : {})}};
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
	const config: AppConfig = options.config ?? loadConfig();
	const now = options.now ?? (() => new Date());
	const runner = options.runner ?? new ProcessCommandRunner({now});
	const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));

	const app = Fastify({
		logger: options.logger ?? {level: config.logLevel},
		bodyLimit: 5 * 1024 * 1024,
	});

	/* ------------------------------- services ------------------------------- */
	const schemaService = new SchemaService({
		url: config.schemaUrl,
		ttlMs: config.schemaCacheTtlMs,
		timeoutMs: config.apiTimeoutMs,
		fetchImpl,
		now,
	});
	const opencodeClient = new HttpOpencodeClient({
		baseUrl: config.opencodeUrl,
		username: config.opencodeUsername,
		password: config.opencodePassword,
		apiTimeoutMs: config.apiTimeoutMs,
		generationTimeoutMs: config.generationTimeoutMs,
		fetchImpl,
	});
	const catalogService = new ModelCatalogService({client: opencodeClient, ttlMs: config.modelCacheTtlMs, now, fetchImpl});
	const validator = new ConfigValidationService({
		schemaService,
		catalogService,
		schemaUrl: config.schemaUrl,
		now,
	});
	const operationMutex = new Mutex();
	const system = new SystemService({runner, config});
	const snapshots = new SnapshotStore({dir: config.snapshotDir, maxSnapshots: config.maxSnapshots, now});
	const logger: LoggerLike = app.log;
	const configService = new ConfigService({
		config,
		snapshots,
		validator,
		system,
		runner,
		logger,
		mutex: operationMutex,
	});
	const generationService = new GenerationService({config, catalogService, schemaService, validator, client: opencodeClient, now});
	const updateService = new UpdateService({
		config,
		runner,
		system,
		fetchImpl,
		now,
		logger,
		mutex: operationMutex,
	});

	/* ------------------------------- API auth ------------------------------- */
	const publicApiPaths = new Set(["/api/health"]);

	app.addHook("onRequest", async (request, reply) => {
		if (!config.dashboardAuthEnabled) {
			return;
		}
		const pathname = request.url.split("?")[0] ?? "";
		if (!pathname.startsWith("/api/") && pathname !== "/api") {
			return;
		}
		if (publicApiPaths.has(pathname.replace(/\/+$/, ""))) {
			return;
		}

		const authorized = verifyBasicAuthorization(
			request.headers.authorization,
			config.dashboardUsername,
			config.dashboardPassword,
		);
		if (!authorized) {
			return reply
				.header("WWW-Authenticate", "Basic realm=\"OpenCode Swarm Helper\", charset=\"UTF-8\"")
				.code(401)
				.send(apiErrorBody("UNAUTHORIZED", "Valid HTTP Basic credentials are required."));
		}
	});

	/* --------------------------------- routes -------------------------------- */
	app.get("/api/health", async (): Promise<HealthResponse> => ({
		status: "ok",
		service: SERVICE_NAME,
		version: SERVICE_VERSION,
		time: now().toISOString(),
		uptimeSeconds: Math.floor(process.uptime()),
	}));

	app.get("/api/config", async () => configService.getContent());

	app.post("/api/config/validate", async (request) => {
		const content = requireContent(request.body);
		return validator.validate(content);
	});

	app.put("/api/config", async (request) => {
		const content = requireContent(request.body);
		return configService.save(content);
	});

	app.post("/api/config/reset", async () => configService.reset());

	app.get("/api/config/snapshots/:name", async (request) => {
		const {name} = request.params as { name: string };
		return configService.readSnapshot(name);
	});

	app.get("/api/models", async (request) => {
		return catalogService.getCatalog({refresh: isRefreshRequested(request.query)});
	});

	app.post("/api/generate", async (request) => {
		const body = parseGenerateRequest(request.body);
		return generationService.generate(body);
	});

	app.get("/api/update", async () => updateService.getStatus());

	app.post("/api/update/check", async () => updateService.check({refreshRelease: true}));

	app.post("/api/update/apply", async () => updateService.applyUpdates());

	/* ---------------------------- static dashboard --------------------------- */
	const frontendDistDir = path.resolve(options.frontendDistDir ?? config.frontendDistDir);
	const frontendIndex = path.join(frontendDistDir, "index.html");
	const hasFrontend = fs.existsSync(frontendIndex);
	const frontendIndexHtml = hasFrontend ? fs.readFileSync(frontendIndex) : null;
	if (hasFrontend) {
		await app.register(fastifyStatic, {
			root: frontendDistDir,
			prefix: "/",
			wildcard: false,
		});
	}

	/* ----------------------------- error handling ---------------------------- */
	app.setNotFoundHandler((request, reply) => {
		const pathname = request.url.split("?")[0] ?? "";
		if (!pathname.startsWith("/api/") && pathname !== "/api" && frontendIndexHtml !== null && (request.method === "GET" || request.method === "HEAD")) {
			// Angular client-side routes fall back to the index.html cached at startup.
			return reply.type("text/html; charset=utf-8").send(frontendIndexHtml);
		}
		return reply.code(404).send(apiErrorBody("NOT_FOUND", `Route ${request.method} ${pathname} was not found.`));
	});

	app.setErrorHandler((error, request, reply) => {
		if (isAppError(error)) {
			return reply.code(error.statusCode).send(apiErrorBody(error.code, error.message, error.details));
		}

		const fastifyError = error as { statusCode?: number; code?: string; message?: string };
		if (typeof fastifyError.statusCode === "number" && fastifyError.statusCode >= 400 && fastifyError.statusCode < 500) {
			const code = fastifyError.code === "FST_ERR_CTP_INVALID_JSON_BODY" ? "INVALID_JSON_BODY" : "BAD_REQUEST";
			return reply
				.code(fastifyError.statusCode)
				.send(apiErrorBody(code, fastifyError.message ?? "The request could not be processed."));
		}

		request.log.error({err: error}, "Unhandled request error");
		return reply.code(500).send(apiErrorBody("INTERNAL_ERROR", "An unexpected server error occurred."));
	});

	/* ------------------------------- lifecycle ------------------------------- */
	app.addHook("onClose", async () => {
		updateService.stop();
	});

	if (options.startScheduler ?? true) {
		updateService.start();
	}

	return app;
}
