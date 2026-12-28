import fs from "node:fs/promises";
import path from "node:path";
import type {FastifyInstance} from "fastify";
import {afterEach, describe, expect, it} from "vitest";
import {buildApp} from "../src/app.js";
import type {AppConfig} from "../src/config.js";
import {basicAuth, createUpstreamFetch, createUpstreamState, FakeCommandRunner, fakeFetch, type FakeRunnerHandler, jsonResponse, makeTempDir, makeTestConfig, sampleModels, SCHEMA_URL, TEST_SCHEMA_TEXT, type UpstreamState, VALID_CONFIG} from "./helpers.js";

const GENERATED_CONFIG = {
	$schema: SCHEMA_URL,
	agents: {
		coder: {
			model: "opencode-go/model-c",
			fallback_models: ["opencode-go/model-b", "opencode-go/model-a", "opencode/free-1"],
		},
		reviewer: {
			model: "opencode-go/model-b",
			fallback_models: ["opencode-go/model-a", "opencode/free-2"],
		},
		explorer: {
			model: "opencode-go/model-a",
			fallback_models: ["opencode/free-1", "opencode/free-3"],
		},
	},
	max_iterations: 4,
	auto_select_architect: false,
};

const apps: FastifyInstance[] = [];

afterEach(async () => {
	await Promise.all(apps.splice(0).map((app) => app.close()));
});

interface SetupOptions {
	config?: Partial<AppConfig>;
	state?: Partial<UpstreamState>;
	runnerHandler?: FakeRunnerHandler;
	wrapFetch?: (inner: typeof fetch, state: UpstreamState) => typeof fetch;
	frontendDistDir?: string;
}

async function setup(options: SetupOptions = {}) {
	const config = await makeTestConfig(options.config);
	const state = createUpstreamState(options.state);

	const defaultRunner: FakeRunnerHandler = async (spec) => {
		const command = spec.args.join(" ");
		if (spec.file === "opencode" && command === "--version") {
			return {stdout: "opencode v1.2.3\n"};
		}
		if (spec.file === "opencode" && command === "plugin check") {
			return {stdout: "Server\n  opencode-swarm 3.4.5 (current)\n"};
		}
		if (spec.file === "opencode" && command === "update") {
			return {stdout: "updated"};
		}
		if (spec.file === "opencode" && command === `plugin update ${config.pluginName}`) {
			return {stdout: "plugin updated"};
		}
		if (spec.file === config.bunxBin && command === `${config.pluginName} install`) {
			await fs.mkdir(path.dirname(config.configFile), {recursive: true});
			await fs.writeFile(config.configFile, `${JSON.stringify(VALID_CONFIG, null, 2)}\n`, "utf8");
			return {stdout: "installed"};
		}
		if (spec.file === "sudo" || spec.file === "systemctl") {
			return {};
		}
		return {ok: false, stderr: `unexpected command: ${spec.file} ${command}`};
	};

	const runner = new FakeCommandRunner(options.runnerHandler ?? defaultRunner);
	const innerFetch = createUpstreamFetch(state);
	const fetchImpl = options.wrapFetch ? options.wrapFetch(innerFetch, state) : innerFetch;
	const app = await buildApp({
		config,
		runner,
		fetchImpl,
		logger: false,
		startScheduler: false,
		frontendDistDir: options.frontendDistDir,
	});
	apps.push(app);
	return {app, config, state, runner};
}

function errorBody(response: { json: () => unknown }): { error: { code: string; message: string; details?: unknown } } {
	return response.json() as { error: { code: string; message: string; details?: unknown } };
}

/* -------------------------------------------------------------------------- */
/* Health + dashboard auth                                                    */
/* -------------------------------------------------------------------------- */

describe("health and authentication", () => {
	it("serves /api/health without auth", async () => {
		const {app} = await setup({config: {dashboardAuthEnabled: true, dashboardUsername: "admin", dashboardPassword: "pw"}});
		const response = await app.inject({method: "GET", url: "/api/health"});
		expect(response.statusCode).toBe(200);
		expect(response.json()).toEqual({
			status: "ok",
			service: "opencode-swarm-helper",
			version: "0.1.0",
			time: expect.any(String),
			uptimeSeconds: expect.any(Number),
		});
	});

	it("requires dashboard Basic auth for API routes when enabled", async () => {
		const {app, config, state} = await setup({
			config: {dashboardAuthEnabled: true, dashboardUsername: "admin", dashboardPassword: "s3cret:withcolon"},
		});

		const missing = await app.inject({method: "GET", url: "/api/config"});
		expect(missing.statusCode).toBe(401);
		expect(missing.headers["www-authenticate"]).toContain("Basic realm=\"OpenCode Swarm Helper\"");
		expect(errorBody(missing)).toEqual({error: {code: "UNAUTHORIZED", message: expect.any(String)}});

		const wrong = await app.inject({
			method: "GET",
			url: "/api/config",
			headers: {authorization: basicAuth("admin", "wrong")},
		});
		expect(wrong.statusCode).toBe(401);

		// Route handlers (and therefore upstream calls) must not run when unauthorized.
		const modelsUnauthorized = await app.inject({method: "GET", url: "/api/models"});
		expect(modelsUnauthorized.statusCode).toBe(401);
		expect(state.modelRequests).toBe(0);

		const ok = await app.inject({
			method: "GET",
			url: "/api/config",
			headers: {authorization: basicAuth("admin", "s3cret:withcolon")},
		});
		expect(ok.statusCode).toBe(200);
		expect(ok.json()).toMatchObject({exists: false, path: config.configFile, content: null, validation: null, snapshots: []});
	});

	it("leaves the API open when dashboard auth is disabled", async () => {
		const {app} = await setup();
		const response = await app.inject({method: "GET", url: "/api/config"});
		expect(response.statusCode).toBe(200);
	});
});

/* -------------------------------------------------------------------------- */
/* Config reads / validation                                                  */
/* -------------------------------------------------------------------------- */

describe("GET /api/config and validation", () => {
	it("returns the current file, best-effort validation, and snapshots", async () => {
		const {app, config} = await setup();
		await fs.writeFile(config.configFile, "{\"agents\":", "utf8");
		const response = await app.inject({method: "GET", url: "/api/config"});
		expect(response.statusCode).toBe(200);
		expect(response.json()).toMatchObject({
			exists: true,
			path: config.configFile,
			content: "{\"agents\":",
			validation: {
				valid: false,
				errors: [{source: "json", message: expect.stringContaining("Invalid JSON")}],
				schemaUrl: config.schemaUrl,
				schemaFetchedAt: null,
				modelsFetchedAt: null,
			},
			snapshots: [],
		});
	});

	it("validates content against the live schema and model catalog", async () => {
		const {app, state} = await setup();

		const valid = await app.inject({
			method: "POST",
			url: "/api/config/validate",
			payload: {content: JSON.stringify(VALID_CONFIG, null, 2)},
		});
		expect(valid.statusCode).toBe(200);
		expect(valid.json()).toMatchObject({
			valid: true,
			errors: [],
			schemaUrl: "https://unpkg.com/opencode-swarm/opencode-swarm.schema.json",
			schemaFetchedAt: expect.any(String),
			modelsFetchedAt: expect.any(String),
		});
		expect(state.schemaRequests).toBe(1);
		expect(state.modelRequests).toBe(1);

		const invalid = await app.inject({
			method: "POST",
			url: "/api/config/validate",
			payload: {
				content: JSON.stringify({
					...VALID_CONFIG,
					bogus: true,
					agents: {coder: {model: "opencode-go/not-real"}},
				}),
			},
		});
		expect(invalid.statusCode).toBe(200);
		const body = invalid.json() as { valid: boolean; errors: Array<Record<string, unknown>> };
		expect(body.valid).toBe(false);
		expect(body.errors).toEqual(
			expect.arrayContaining([
				expect.objectContaining({source: "schema", path: "bogus", keyword: "additionalProperties"}),
				expect.objectContaining({source: "model", path: "agents.coder.model"}),
			]),
		);

		const malformed = await app.inject({
			method: "POST",
			url: "/api/config/validate",
			payload: {content: "{oops"},
		});
		expect(malformed.statusCode).toBe(200);
		expect(malformed.json()).toMatchObject({
			valid: false,
			errors: [expect.objectContaining({source: "json"})],
		});

		// Upstream content is cached across requests.
		expect(state.schemaRequests).toBe(1);
		expect(state.modelRequests).toBe(1);
	});

	it("rejects malformed request bodies with structured 400 errors", async () => {
		const {app} = await setup();
		const cases: Array<{ payload: unknown; code: string }> = [
			{payload: {}, code: "INVALID_REQUEST_BODY"},
			{payload: {content: 42}, code: "INVALID_REQUEST_BODY"},
			{payload: ["content"], code: "INVALID_REQUEST_BODY"},
		];
		for (const testCase of cases) {
			const response = await app.inject({method: "POST", url: "/api/config/validate", payload: testCase.payload as object});
			expect(response.statusCode).toBe(400);
			expect(errorBody(response).error.code).toBe(testCase.code);
		}

		const brokenJson = await app.inject({
			method: "PUT",
			url: "/api/config",
			headers: {"content-type": "application/json"},
			payload: "{\"content\": \"unterminated",
		});
		expect(brokenJson.statusCode).toBe(400);
		expect(errorBody(brokenJson)).toEqual({
			error: {code: "INVALID_JSON_BODY", message: expect.any(String)},
		});
	});
});

/* -------------------------------------------------------------------------- */
/* Saving configs + snapshots + restart                                       */
/* -------------------------------------------------------------------------- */

describe("PUT /api/config", () => {
	it("rejects invalid content without writing, snapshotting, or restarting", async () => {
		const {app, config, runner} = await setup();
		await fs.writeFile(config.configFile, "{\"old\":true}\n", "utf8");

		const invalid = await app.inject({
			method: "PUT",
			url: "/api/config",
			payload: {content: JSON.stringify({...VALID_CONFIG, max_iterations: 99, agents: {coder: {model: "opencode-go/nope"}}})},
		});
		expect(invalid.statusCode).toBe(422);
		const body = errorBody(invalid);
		expect(body.error.code).toBe("CONFIG_VALIDATION_FAILED");
		const validation = (body.error.details as { validation: { valid: boolean; errors: unknown[] } }).validation;
		expect(validation.valid).toBe(false);
		expect(validation.errors.length).toBeGreaterThanOrEqual(2);

		expect(await fs.readFile(config.configFile, "utf8")).toBe("{\"old\":true}\n");
		await expect(fs.readdir(config.snapshotDir)).rejects.toMatchObject({code: "ENOENT"});
		expect(runner.calls).toHaveLength(0);
	});

	it("snapshots the previous file, writes atomically, and restarts OpenCode", async () => {
		const {app, config, runner} = await setup();
		const previous = "{\"old\":true}\n";
		await fs.writeFile(config.configFile, previous, "utf8");
		const newContent = JSON.stringify(VALID_CONFIG, null, 2); // no trailing newline

		const response = await app.inject({method: "PUT", url: "/api/config", payload: {content: newContent}});
		expect(response.statusCode).toBe(200);
		const body = response.json();
		expect(body).toMatchObject({
			saved: true,
			path: config.configFile,
			content: `${newContent}\n`,
			modifiedAt: expect.any(String),
			validation: {valid: true, errors: []},
			snapshot: {
				name: expect.stringMatching(/^opencode-swarm-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/),
				size: Buffer.byteLength(previous, "utf8"),
				modifiedAt: expect.any(String),
			},
			restart: {
				ok: true,
				exitCode: 0,
				command: "sudo",
				args: ["-n", "systemctl", "restart", "opencode"],
				display: "sudo -n systemctl restart opencode",
			},
		});

		expect(await fs.readFile(config.configFile, "utf8")).toBe(`${newContent}\n`);
		expect(await fs.readFile(path.join(config.snapshotDir, body.snapshot.name), "utf8")).toBe(previous);

		// No temp files left beside the config.
		expect((await fs.readdir(path.dirname(config.configFile))).filter((name) => name.endsWith(".tmp"))).toEqual([]);

		expect(runner.calls).toHaveLength(1);
		expect(runner.calls[0]).toMatchObject({
			file: "sudo",
			args: ["-n", "systemctl", "restart", "opencode"],
			timeoutMs: config.commandTimeoutMs,
		});

		const after = await app.inject({method: "GET", url: "/api/config"});
		expect(after.statusCode).toBe(200);
		expect(after.json()).toMatchObject({
			exists: true,
			content: `${newContent}\n`,
			validation: {valid: true, errors: []},
			snapshots: [{name: body.snapshot.name, size: body.snapshot.size}],
		});
	});

	it("still returns the saved config and snapshot when the restart fails", async () => {
		const {app, config} = await setup({
			runnerHandler: (spec) => {
				if (spec.file === "sudo") {
					return {ok: false, exitCode: 3, stderr: "Failed to restart opencode.service"};
				}
				return {ok: false, stderr: "unexpected"};
			},
		});
		await fs.writeFile(config.configFile, "{\"old\":true}\n", "utf8");

		const response = await app.inject({
			method: "PUT",
			url: "/api/config",
			payload: {content: JSON.stringify(VALID_CONFIG)},
		});
		expect(response.statusCode).toBe(200);
		const body = response.json();
		expect(body).toMatchObject({
			saved: true,
			validation: {valid: true},
			restart: {
				ok: false,
				exitCode: 3,
				stderr: "Failed to restart opencode.service",
			},
		});
		expect(body.snapshot).not.toBeNull();
		expect(JSON.parse(await fs.readFile(config.configFile, "utf8"))).toMatchObject({max_iterations: 3});
	});

	it("keeps a maximum of 3 snapshots and serves retained snapshot contents", async () => {
		const {app, config} = await setup();
		await fs.writeFile(config.configFile, "{\"seed\":true}\n", "utf8");

		const snapshotNames: string[] = [];
		const contents: string[] = [];
		let lastContent = "";
		for (let iteration = 0; iteration < 5; iteration += 1) {
			const content = `${JSON.stringify({...VALID_CONFIG, max_iterations: 3 + iteration}, null, 2)}\n`;
			const response = await app.inject({method: "PUT", url: "/api/config", payload: {content}});
			expect(response.statusCode).toBe(200);
			const body = response.json();
			expect(body.saved).toBe(true);
			snapshotNames.push(body.snapshot.name);
			contents.push(content);
			lastContent = content;
			// Wait a millisecond so snapshot names stay strictly increasing.
			await new Promise((resolve) => setTimeout(resolve, 2));
		}

		// Saved snapshots are: [seed, C0, C1, C2, C3]; the newest three are C1, C2, C3.
		// (The snapshot taken before saving C4 is C3, so it does not equal the current file.)
		const listed = await app.inject({method: "GET", url: "/api/config"});
		const listedBody = listed.json() as { snapshots: Array<{ name: string; size: number }>; content: string };
		expect(listedBody.snapshots.map((entry) => entry.name)).toEqual([snapshotNames[4], snapshotNames[3], snapshotNames[2]]);
		expect(listedBody.content).toBe(lastContent);

		const newest = await app.inject({method: "GET", url: `/api/config/snapshots/${snapshotNames[4]}`});
		expect(newest.statusCode).toBe(200);
		expect(newest.json()).toMatchObject({
			info: {name: snapshotNames[4]},
			content: contents[3],
		});
		expect((newest.json() as { content: string }).content).toContain("\"max_iterations\": 6");

		const third = await app.inject({method: "GET", url: `/api/config/snapshots/${snapshotNames[2]}`});
		expect(third.statusCode).toBe(200);
		expect((third.json() as { content: string }).content).toContain("\"max_iterations\": 4");

		for (const pruned of [snapshotNames[0], snapshotNames[1]]) {
			const gone = await app.inject({method: "GET", url: `/api/config/snapshots/${pruned}`});
			expect(gone.statusCode).toBe(404);
			expect(errorBody(gone).error.code).toBe("SNAPSHOT_NOT_FOUND");
		}

		const invalidName = await app.inject({method: "GET", url: "/api/config/snapshots/not-a-snapshot.json"});
		expect(invalidName.statusCode).toBe(400);
		expect(errorBody(invalidName).error.code).toBe("INVALID_SNAPSHOT_NAME");
	});
});

/* -------------------------------------------------------------------------- */
/* Reset                                                                      */
/* -------------------------------------------------------------------------- */

describe("POST /api/config/reset", () => {
	it("snapshots and deletes the config, runs bunx opencode-swarm install, and restarts OpenCode", async () => {
		const {app, config, runner} = await setup();
		await fs.writeFile(config.configFile, "{\"old\":true}\n", "utf8");

		const response = await app.inject({method: "POST", url: "/api/config/reset"});
		expect(response.statusCode).toBe(200);
		const body = response.json();
		expect(body).toMatchObject({
			reset: true,
			snapshot: {name: expect.any(String), size: 13},
			install: {
				ok: true,
				command: "bunx",
				args: ["opencode-swarm", "install"],
				display: "bunx opencode-swarm install",
			},
			restart: {
				ok: true,
				command: "sudo",
				args: ["-n", "systemctl", "restart", "opencode"],
				display: "sudo -n systemctl restart opencode",
			},
			config: {
				exists: true,
				path: config.configFile,
				content: `${JSON.stringify(VALID_CONFIG, null, 2)}\n`,
				validation: {valid: true, errors: []},
			},
		});
		expect(body.config.snapshots.map((entry: { name: string }) => entry.name)).toEqual([body.snapshot.name]);
		expect(await fs.readFile(path.join(config.snapshotDir, body.snapshot.name), "utf8")).toBe("{\"old\":true}\n");

		expect(runner.calls).toHaveLength(2);
		expect(runner.calls[0]).toMatchObject({
			file: "bunx",
			args: ["opencode-swarm", "install"],
			cwd: config.homeDir,
			timeoutMs: config.installTimeoutMs,
		});
		expect(runner.calls[1]).toMatchObject({
			file: "sudo",
			args: ["-n", "systemctl", "restart", "opencode"],
			timeoutMs: config.commandTimeoutMs,
		});
	});

	it("uses configured bunx binary and plugin name, and handles a missing previous config", async () => {
		const {app, config, runner} = await setup({
			config: {bunxBin: "/opt/bun/bin/bunx", pluginName: "opencode-swarm"},
		});
		const response = await app.inject({method: "POST", url: "/api/config/reset"});
		expect(response.statusCode).toBe(200);
		const body = response.json();
		expect(body.snapshot).toBeNull();
		expect(body.install.display).toBe("/opt/bun/bin/bunx opencode-swarm install");
		expect(body.restart).toMatchObject({ok: true, command: "sudo", args: ["-n", "systemctl", "restart", "opencode"]});
		expect(runner.calls).toHaveLength(2);
		expect(runner.calls[0]).toMatchObject({file: "/opt/bun/bin/bunx", args: ["opencode-swarm", "install"]});
		expect(runner.calls[1]).toMatchObject({file: "sudo", args: ["-n", "systemctl", "restart", "opencode"]});
	});

	it("reports a failed install after deleting the config and restores it from the snapshot", async () => {
		const {app, config, runner} = await setup({
			runnerHandler: (spec) => {
				if (spec.file === "bunx") {
					return {ok: false, exitCode: 1, stderr: "install exploded"};
				}
				return {ok: false, stderr: "unexpected"};
			},
		});
		await fs.writeFile(config.configFile, "{\"precious\":true}\n", "utf8");

		const response = await app.inject({method: "POST", url: "/api/config/reset"});
		expect(response.statusCode).toBe(500);
		const body = errorBody(response);
		expect(body.error.code).toBe("RESET_INSTALL_FAILED");
		const details = body.error.details as {
			snapshot: { name: string };
			install: { ok: boolean; stderr: string };
			restored: boolean;
			restoreError?: string;
		};
		expect(details.install).toMatchObject({ok: false, stderr: "install exploded"});
		expect(details.snapshot.name).toEqual(expect.any(String));
		expect(details.restored).toBe(true);
		expect(details.restoreError).toBeUndefined();

		expect(await fs.readFile(config.configFile, "utf8")).toBe("{\"precious\":true}\n");
		expect(await fs.readFile(path.join(config.snapshotDir, details.snapshot.name), "utf8")).toBe("{\"precious\":true}\n");
		// A failed install never reaches the restart step.
		expect(runner.calls).toHaveLength(1);
		expect(runner.calls[0]).toMatchObject({file: "bunx", args: ["opencode-swarm", "install"]});
	});

	it("reports the restore failure when the snapshot cannot be read back after a failed install", async () => {
		const {app, config} = await setup({
			runnerHandler: async (spec) => {
				if (spec.file === "bunx") {
					for (const entry of await fs.readdir(config.snapshotDir)) {
						await fs.rm(path.join(config.snapshotDir, entry), {force: true});
					}
					return {ok: false, exitCode: 1, stderr: "install exploded"};
				}
				return {ok: false, stderr: "unexpected"};
			},
		});
		await fs.writeFile(config.configFile, "{\"precious\":true}\n", "utf8");

		const response = await app.inject({method: "POST", url: "/api/config/reset"});
		expect(response.statusCode).toBe(500);
		const body = errorBody(response);
		expect(body.error.code).toBe("RESET_INSTALL_FAILED");
		const details = body.error.details as {
			snapshot: { name: string };
			install: { ok: boolean; stderr: string };
			restored: boolean;
			restoreError?: string;
		};
		expect(details.install).toMatchObject({ok: false, stderr: "install exploded"});
		expect(details.snapshot.name).toEqual(expect.any(String));
		expect(details.restored).toBe(false);
		expect(details.restoreError).toEqual(expect.any(String));

		await expect(fs.access(config.configFile)).rejects.toMatchObject({code: "ENOENT"});
	});

	it("reports RESET_NO_CONFIG when install succeeds without creating opencode-swarm.json", async () => {
		const {app, config, runner} = await setup({
			runnerHandler: (spec) => {
				if (spec.file === "bunx") {
					return {ok: true, stdout: "done, no file written"};
				}
				return {ok: false, stderr: "unexpected"};
			},
		});
		await fs.writeFile(config.configFile, "{\"old\":true}\n", "utf8");
		const response = await app.inject({method: "POST", url: "/api/config/reset"});
		expect(response.statusCode).toBe(500);
		expect(errorBody(response).error.code).toBe("RESET_NO_CONFIG");
		await expect(fs.access(config.configFile)).rejects.toMatchObject({code: "ENOENT"});
		// No config means nothing to restart.
		expect(runner.calls).toHaveLength(1);
	});

	it("keeps the reset result and snapshot when restarting OpenCode fails", async () => {
		const {app, config, runner} = await setup({
			runnerHandler: async (spec) => {
				if (spec.file === "bunx") {
					await fs.mkdir(path.dirname(config.configFile), {recursive: true});
					await fs.writeFile(config.configFile, `${JSON.stringify(VALID_CONFIG, null, 2)}\n`, "utf8");
					return {stdout: "installed"};
				}
				if (spec.file === "sudo") {
					return {ok: false, exitCode: 3, stderr: "Failed to restart opencode.service"};
				}
				return {ok: false, stderr: `unexpected: ${spec.file} ${spec.args.join(" ")}`};
			},
		});
		await fs.writeFile(config.configFile, "{\"old\":true}\n", "utf8");

		const response = await app.inject({method: "POST", url: "/api/config/reset"});
		expect(response.statusCode).toBe(200);
		const body = response.json();
		expect(body).toMatchObject({
			reset: true,
			restart: {ok: false, exitCode: 3, stderr: "Failed to restart opencode.service"},
			config: {
				exists: true,
				content: `${JSON.stringify(VALID_CONFIG, null, 2)}\n`,
				validation: {valid: true, errors: []},
			},
		});
		expect(body.snapshot).not.toBeNull();
		expect(await fs.readFile(config.configFile, "utf8")).toBe(`${JSON.stringify(VALID_CONFIG, null, 2)}\n`);
		expect(await fs.readFile(path.join(config.snapshotDir, body.snapshot.name), "utf8")).toBe("{\"old\":true}\n");
		expect(runner.calls.map((call) => call.file)).toEqual(["bunx", "sudo"]);
	});
});

/* -------------------------------------------------------------------------- */
/* Models                                                                     */
/* -------------------------------------------------------------------------- */

describe("GET /api/models", () => {
	it("returns the ranked paid list and free groups, caches by TTL, and supports ?refresh=true", async () => {
		const authHeaders: Array<string | null> = [];
		const {app, config, state} = await setup({
			wrapFetch: (inner) =>
				(async (input: RequestInfo | URL, init?: RequestInit) => {
					if (String(input).includes("/api/model")) {
						authHeaders.push(new Headers(init?.headers).get("authorization"));
					}
					return inner(input, init);
				}) as typeof fetch,
		});

		const first = await app.inject({method: "GET", url: "/api/models"});
		expect(first.statusCode).toBe(200);
		const catalog = first.json();
		expect(catalog.paid.map((model: { ref: string }) => model.ref)).toEqual([
			"opencode-go/model-a",
			"opencode-go/model-b",
			"opencode-go/model-c",
			"opencode-go/model-d",
			"opencode-go/model-e",
			"opencode-go/model-f",
		]);
		expect(catalog.free.opencodeGo.map((model: { ref: string }) => model.ref)).toEqual([
			"opencode-go/go-free-1",
			"opencode-go/go-free-2",
		]);
		expect(catalog.free.opencode.map((model: { ref: string }) => model.ref)).toEqual([
			"opencode/free-1",
			"opencode/free-2",
			"opencode/free-3",
		]);
		expect(catalog.free.other).toHaveLength(1);
		expect(catalog.totalModels).toBe(12);
		expect(catalog.fetchedAt).toEqual(expect.any(String));
		expect(catalog.cacheTtlMs).toBe(config.modelCacheTtlMs);
		expect(catalog.scoring).toMatchObject({
			name: "workload-cost-effectiveness",
			inputWeight: 0.75,
			outputWeight: 0.25,
			profile: {
				name: "agentic-default",
				outputRatio: 1 / 3,
				cacheHitRatio: 0.7,
			},
		});
		expect(authHeaders).toEqual([basicAuth(config.opencodeUsername, config.opencodePassword)]);
		expect(authHeaders[0]).toBe(basicAuth("opencode", "secret-password"));
		expect(state.modelRequests).toBe(1);

		await app.inject({method: "GET", url: "/api/models"});
		expect(state.modelRequests).toBe(1);

		await app.inject({method: "GET", url: "/api/models?refresh=0"});
		expect(state.modelRequests).toBe(1);

		await app.inject({method: "GET", url: "/api/models?refresh=true"});
		expect(state.modelRequests).toBe(2);

		await app.inject({method: "GET", url: "/api/models?refresh=1"});
		expect(state.modelRequests).toBe(3);
	});

	it("returns structured upstream errors and retries after failures", async () => {
		const {app, state} = await setup({state: {modelsStatus: 500}});
		const failed = await app.inject({method: "GET", url: "/api/models"});
		expect(failed.statusCode).toBe(502);
		expect(errorBody(failed)).toEqual({
			error: {
				code: "OPENCODE_API_ERROR",
				message: "OpenCode API GET /api/model?type=chat returned HTTP 500: models unavailable.",
				details: {status: 500, body: expect.stringContaining("models unavailable")},
			},
		});

		state.modelsStatus = 401;
		const unauthorized = await app.inject({method: "GET", url: "/api/models"});
		expect(unauthorized.statusCode).toBe(502);
		expect(errorBody(unauthorized).error.code).toBe("OPENCODE_AUTH_FAILED");

		state.modelsStatus = 0;
		const recovered = await app.inject({method: "GET", url: "/api/models"});
		expect(recovered.statusCode).toBe(200);
		expect(recovered.json().paid).toHaveLength(6);
	});

	it("maps network failures to OPENCODE_UNAVAILABLE", async () => {
		const {app} = await setup({
			wrapFetch: () =>
				fakeFetch(async () => {
					throw new TypeError("fetch failed");
				}),
		});
		const response = await app.inject({method: "GET", url: "/api/models"});
		expect(response.statusCode).toBe(502);
		expect(errorBody(response)).toEqual({
			error: {
				code: "OPENCODE_UNAVAILABLE",
				message: "Could not reach OpenCode at http://127.0.0.1:4096: fetch failed",
			},
		});
	});
});

/* -------------------------------------------------------------------------- */
/* Generation                                                                 */
/* -------------------------------------------------------------------------- */

describe("POST /api/generate", () => {
	it("generates, parses, validates, and reports coverage and generator model", async () => {
		const {app, state} = await setup({
			state: {generationText: `\`\`\`json\n${JSON.stringify(GENERATED_CONFIG, null, 2)}\n\`\`\``},
		});

		const response = await app.inject({
			method: "POST",
			url: "/api/generate",
			payload: {selectedModel: "opencode-go/model-c", includeOpencodeGoFree: false, includeOpencodeFree: true},
		});
		expect(response.statusCode).toBe(200);
		const body = response.json();
		expect(body).toMatchObject({
			content: `${JSON.stringify(GENERATED_CONFIG, null, 2)}\n`,
			config: GENERATED_CONFIG,
			validation: {valid: true, errors: []},
			generatorModel: {
				providerID: "opencode",
				id: "free-1",
				ref: "opencode/free-1",
				strategy: "cheapest-paid",
			},
			usedModels: [
				"opencode-go/model-a",
				"opencode-go/model-b",
				"opencode-go/model-c",
				"opencode/free-1",
				"opencode/free-2",
				"opencode/free-3",
			],
			coverage: {
				missingFromConfig: [],
				outsideSelection: [],
			},
			generatedAt: expect.any(String),
		});
		expect(state.generationRequests).toHaveLength(1);
		expect(state.generationRequests[0]).toMatchObject({
			model: {providerID: "opencode", id: "free-1"},
			authorization: basicAuth("opencode", "secret-password"),
		});
		expect(state.generationRequests[0]!.prompt).toContain("use these models:\n- opencode-go/model-a\n");
		expect(body.usedModels).toHaveLength(6);
	});

	it("uses the selected paid model first when strategy is \"selected\" and no free models are included", async () => {
		const {app, state} = await setup({
			config: {generatorModelStrategy: "selected"},
			state: {generationText: JSON.stringify(GENERATED_CONFIG)},
		});
		const response = await app.inject({
			method: "POST",
			url: "/api/generate",
			payload: {selectedModel: "opencode-go/model-c"},
		});
		expect(response.statusCode).toBe(200);
		expect(response.json().generatorModel).toEqual({
			providerID: "opencode-go",
			id: "model-c",
			ref: "opencode-go/model-c",
			strategy: "selected",
		});
		expect(state.generationRequests[0]!.model).toEqual({providerID: "opencode-go", id: "model-c"});
		expect(state.generationRequests[0]!.prompt).not.toContain("- opencode/free-1");
	});

	it("validates the request and rejects unknown or free selected models", async () => {
		const {app, state} = await setup({state: {generationText: JSON.stringify(GENERATED_CONFIG)}});

		for (const payload of [{}, {selectedModel: ""}, {selectedModel: 1}, {selectedModel: "opencode-go/model-a", includeOpencodeFree: "yes"}]) {
			const response = await app.inject({method: "POST", url: "/api/generate", payload});
			expect(response.statusCode).toBe(400);
			expect(errorBody(response).error.code).toBe("INVALID_REQUEST_BODY");
		}

		const unknown = await app.inject({method: "POST", url: "/api/generate", payload: {selectedModel: "opencode-go/missing"}});
		expect(unknown.statusCode).toBe(422);
		expect(errorBody(unknown).error.code).toBe("MODEL_NOT_IN_CATALOG");

		const free = await app.inject({method: "POST", url: "/api/generate", payload: {selectedModel: "opencode/free-1"}});
		expect(free.statusCode).toBe(422);
		expect(errorBody(free).error.code).toBe("MODEL_NOT_IN_CATALOG");
		expect(state.generationRequests).toHaveLength(0);
	});

	it("rejects a region-limited selected paid model", async () => {
		const {app, state} = await setup({
			state: {generationText: JSON.stringify(GENERATED_CONFIG)},
			wrapFetch: (inner) => async (input, init) => {
				if (String(input).includes("/inference/go/v1/models")) {
					return jsonResponse({data: [{id: "model-c", go: {limited_regions: true}}]});
				}
				return inner(input, init);
			},
		});

		const response = await app.inject({
			method: "POST",
			url: "/api/generate",
			payload: {selectedModel: "opencode-go/model-c", includeOpencodeFree: true},
		});
		expect(response.statusCode).toBe(422);
		expect(errorBody(response).error.code).toBe("MODEL_NOT_IN_CATALOG");
		expect(errorBody(response).error.message).toContain("region-limited");
		expect(state.generationRequests).toHaveLength(0);
	});

	it("surfaces invalid model output and upstream failures as 502s", async () => {
		const {app, state} = await setup({state: {generationText: "Sorry, I cannot do that."}});
		const invalid = await app.inject({method: "POST", url: "/api/generate", payload: {selectedModel: "opencode-go/model-a"}});
		expect(invalid.statusCode).toBe(502);
		expect(errorBody(invalid).error.code).toBe("GENERATION_INVALID_JSON");
		expect((errorBody(invalid).error.details as { rawText: string }).rawText).toBe("Sorry, I cannot do that.");

		state.generationStatus = 500;
		const failed = await app.inject({method: "POST", url: "/api/generate", payload: {selectedModel: "opencode-go/model-a"}});
		expect(failed.statusCode).toBe(502);
		expect(errorBody(failed)).toEqual({
			error: {
				code: "OPENCODE_API_ERROR",
				message: "OpenCode API POST /api/experimental/generate/text returned HTTP 500: generation failed.",
				details: {status: 500, body: expect.stringContaining("generation failed")},
			},
		});
	});
});

/* -------------------------------------------------------------------------- */
/* Updates                                                                    */
/* -------------------------------------------------------------------------- */

describe("update routes", () => {
	it("serves status, manual checks, and applies updates", async () => {
		const {app, config, state, runner} = await setup({
			state: {releaseTag: "v1.2.4"},
			runnerHandler: async (spec) => {
				const command = spec.args.join(" ");
				if (spec.file === "opencode" && command === "--version") {
					return {stdout: "opencode v1.2.3\n"};
				}
				if (spec.file === "opencode" && command === "plugin check") {
					return {stdout: "Server\n  opencode-swarm 3.4.5 (update available: 3.5.1)\n"};
				}
				if (spec.file === "opencode" && command === "update") {
					return {stdout: "opencode updated"};
				}
				if (spec.file === "opencode" && command === "plugin update opencode-swarm") {
					return {stdout: "plugin updated"};
				}
				if (spec.file === "sudo") {
					return {};
				}
				return {ok: false, stderr: `unexpected: ${spec.file} ${command}`};
			},
		});

		const status = await app.inject({method: "GET", url: "/api/update"});
		expect(status.statusCode).toBe(200);
		expect(status.json()).toEqual({
			result: null,
			checking: false,
			lastAppliedAt: null,
			intervalMs: config.updateCheckIntervalMs,
		});

		const check = await app.inject({method: "POST", url: "/api/update/check"});
		expect(check.statusCode).toBe(200);
		const checked = check.json();
		expect(checked).toMatchObject({
			ok: true,
			hasUpdates: true,
			errors: [],
			opencode: {currentVersion: "1.2.3", latestVersion: "1.2.4", updateAvailable: true},
			plugin: {name: "opencode-swarm", currentVersion: "3.4.5", latestVersion: "3.5.1", updateAvailable: true},
		});
		expect(state.githubRequests).toBe(1);

		const statusAfterCheck = await app.inject({method: "GET", url: "/api/update"});
		expect(statusAfterCheck.json()).toMatchObject({result: checked, checking: false, lastAppliedAt: null});

		const apply = await app.inject({method: "POST", url: "/api/update/apply"});
		expect(apply.statusCode).toBe(200);
		const applied = apply.json();
		expect(applied).toMatchObject({
			ok: true,
			updated: true,
			before: {hasUpdates: true},
			appliedAt: expect.any(String),
			message: "Updates applied and OpenCode restarted.",
			restart: {ok: true},
			steps: [
				{ok: true, display: "opencode update"},
				{ok: true, display: "opencode plugin update opencode-swarm"},
				{ok: true, display: "sudo -n systemctl restart opencode"},
			],
		});
		expect(runner.callsFor("opencode", ["update"])).toHaveLength(1);
		expect(runner.callsFor("opencode", ["plugin", "update", "opencode-swarm"])).toHaveLength(1);
		expect(runner.callsFor("sudo", ["-n", "systemctl", "restart", "opencode"])).toHaveLength(1);

		const finalStatus = await app.inject({method: "GET", url: "/api/update"});
		expect(finalStatus.json()).toMatchObject({
			result: null,
			checking: false,
			lastAppliedAt: applied.appliedAt,
			intervalMs: config.updateCheckIntervalMs,
		});
	});

	it("reports no updates and performs no update commands when everything is current", async () => {
		const {app, runner} = await setup();
		const check = await app.inject({method: "POST", url: "/api/update/check"});
		expect(check.statusCode).toBe(200);
		expect(check.json()).toMatchObject({ok: true, hasUpdates: false, errors: []});
		expect(check.json().opencode.updateAvailable).toBe(false);
		expect(check.json().plugin.updateAvailable).toBe(false);

		const apply = await app.inject({method: "POST", url: "/api/update/apply"});
		expect(apply.statusCode).toBe(200);
		expect(apply.json()).toMatchObject({
			ok: true,
			updated: false,
			steps: [],
			restart: null,
			appliedAt: null,
			message: "OpenCode and opencode-swarm are already up to date.",
		});
		expect(runner.callsFor("opencode", ["update"])).toHaveLength(0);
		expect(runner.callsFor("opencode", ["plugin", "update", "opencode-swarm"])).toHaveLength(0);
		expect(runner.calls.filter((call) => call.file === "sudo")).toHaveLength(0);
	});

	it("reports failed update steps with a 200 result", async () => {
		const {app} = await setup({
			state: {releaseTag: "v1.2.4"},
			runnerHandler: (spec) => {
				const command = spec.args.join(" ");
				if (spec.file === "opencode" && command === "--version") {
					return {stdout: "opencode v1.2.3\n"};
				}
				if (spec.file === "opencode" && command === "plugin check") {
					return {stdout: "Server\n  opencode-swarm 3.4.5 (current)\n"};
				}
				if (spec.file === "opencode" && command === "update") {
					return {ok: false, exitCode: 2, stderr: "update failed"};
				}
				if (spec.file === "opencode" && command === "plugin update opencode-swarm") {
					return {stdout: "ok"};
				}
				if (spec.file === "sudo") {
					return {stdout: "restarted"};
				}
				return {ok: false, stderr: `unexpected: ${command}`};
			},
		});

		const apply = await app.inject({method: "POST", url: "/api/update/apply"});
		expect(apply.statusCode).toBe(200);
		expect(apply.json()).toMatchObject({
			ok: false,
			updated: false,
			appliedAt: null,
			steps: [{ok: false, exitCode: 2}, {ok: true}, {ok: true}],
		});
		expect(apply.json().message).toContain("opencode update");

		const status = await app.inject({method: "GET", url: "/api/update"});
		expect(status.json().lastAppliedAt).toBeNull();
		expect(status.json().result).not.toBeNull();
	});

	it("skips the restart when both update commands fail", async () => {
		const {app, runner} = await setup({
			state: {releaseTag: "v1.2.4"},
			runnerHandler: (spec) => {
				const command = spec.args.join(" ");
				if (spec.file === "opencode" && command === "--version") {
					return {stdout: "opencode v1.2.3\n"};
				}
				if (spec.file === "opencode" && command === "plugin check") {
					return {stdout: "Server\n  opencode-swarm 3.4.5 (update available: 3.5.1)\n"};
				}
				if (spec.file === "opencode" && command === "update") {
					return {ok: false, exitCode: 2, stderr: "update failed"};
				}
				if (spec.file === "opencode" && command === "plugin update opencode-swarm") {
					return {ok: false, exitCode: 2, stderr: "plugin update failed"};
				}
				if (spec.file === "sudo") {
					return {stdout: "restarted"};
				}
				return {ok: false, stderr: `unexpected: ${command}`};
			},
		});

		const apply = await app.inject({method: "POST", url: "/api/update/apply"});
		expect(apply.statusCode).toBe(200);
		expect(apply.json()).toMatchObject({
			ok: false,
			updated: false,
			appliedAt: null,
			restart: null,
			steps: [{ok: false, exitCode: 2}, {ok: false, exitCode: 2}],
		});
		expect(apply.json().message).toContain("restart was skipped");
		expect(runner.calls.filter((call) => call.file === "sudo")).toHaveLength(0);

		const status = await app.inject({method: "GET", url: "/api/update"});
		expect(status.json().lastAppliedAt).toBeNull();
	});
});

/* -------------------------------------------------------------------------- */
/* Static dashboard + 404s                                                    */
/* -------------------------------------------------------------------------- */

describe("static frontend hosting and 404 handling", () => {
	it("returns JSON 404s for API routes and when no frontend build exists", async () => {
		const {app} = await setup();
		const apiMissing = await app.inject({method: "GET", url: "/api/does-not-exist"});
		expect(apiMissing.statusCode).toBe(404);
		expect(errorBody(apiMissing)).toEqual({
			error: {code: "NOT_FOUND", message: "Route GET /api/does-not-exist was not found."},
		});

		const wrongMethod = await app.inject({method: "DELETE", url: "/api/config"});
		expect(wrongMethod.statusCode).toBe(404);
		expect(errorBody(wrongMethod).error.code).toBe("NOT_FOUND");

		const root = await app.inject({method: "GET", url: "/"});
		expect(root.statusCode).toBe(404);
		expect(root.headers["content-type"]).toContain("application/json");
	});

	it("serves the Angular build and falls back to index.html for client routes", async () => {
		const frontendDir = await makeTempDir("opencode-swarm-helper-frontend-");
		await fs.mkdir(path.join(frontendDir, "assets"), {recursive: true});
		await fs.writeFile(
			path.join(frontendDir, "index.html"),
			"<!doctype html><html><body><app-root>OpenCode Swarm Helper</app-root></body></html>",
			"utf8",
		);
		await fs.writeFile(path.join(frontendDir, "assets", "main.js"), "console.log(\"dashboard\");", "utf8");

		const {app} = await setup({frontendDistDir: frontendDir});

		const index = await app.inject({method: "GET", url: "/"});
		expect(index.statusCode).toBe(200);
		expect(index.headers["content-type"]).toContain("text/html");
		expect(index.body).toContain("<app-root>");

		const asset = await app.inject({method: "GET", url: "/assets/main.js"});
		expect(asset.statusCode).toBe(200);
		expect(asset.body).toContain("dashboard");

		const clientRoute = await app.inject({method: "GET", url: "/config/editor?tab=snapshots"});
		expect(clientRoute.statusCode).toBe(200);
		expect(clientRoute.headers["content-type"]).toContain("text/html");
		expect(clientRoute.body).toContain("<app-root>");

		const apiStillJson = await app.inject({method: "GET", url: "/api/nope"});
		expect(apiStillJson.statusCode).toBe(404);
		expect(apiStillJson.headers["content-type"]).toContain("application/json");

		const postToClientRoute = await app.inject({method: "POST", url: "/config"});
		expect(postToClientRoute.statusCode).toBe(404);
		expect(errorBody(postToClientRoute).error.code).toBe("NOT_FOUND");
	});

	it("serves the index.html cached at startup for SPA fallbacks without re-reading disk", async () => {
		const frontendDir = await makeTempDir("opencode-swarm-helper-frontend-");
		const indexFile = path.join(frontendDir, "index.html");
		const originalHtml = "<!doctype html><html><body><app-root>cached dashboard</app-root></body></html>";
		await fs.writeFile(indexFile, originalHtml, "utf8");

		const {app} = await setup({frontendDistDir: frontendDir});

		const first = await app.inject({method: "GET", url: "/config/editor"});
		expect(first.statusCode).toBe(200);
		expect(first.body).toBe(originalHtml);

		// Changing or removing the file after startup must not affect SPA fallbacks.
		await fs.writeFile(indexFile, "<html><body>updated</body></html>", "utf8");
		const second = await app.inject({method: "GET", url: "/other/client/route"});
		expect(second.statusCode).toBe(200);
		expect(second.body).toBe(originalHtml);

		await fs.rm(indexFile);
		const third = await app.inject({method: "GET", url: "/after/removal"});
		expect(third.statusCode).toBe(200);
		expect(third.body).toBe(originalHtml);
	});
});

/* -------------------------------------------------------------------------- */
/* Test schema sanity                                                         */
/* -------------------------------------------------------------------------- */

describe("test schema", () => {
	it("is a synthetic draft 2020-12 schema used by the validation tests", () => {
		const schema = JSON.parse(TEST_SCHEMA_TEXT) as { $schema?: string; title?: string };
		expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
		expect(schema.title).toBe("synthetic test config schema");
		expect(sampleModels.length).toBeGreaterThan(0);
	});
});
