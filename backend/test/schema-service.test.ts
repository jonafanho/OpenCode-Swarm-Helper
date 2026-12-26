import {describe, expect, it} from "vitest";
import {AppError} from "../src/errors.js";
import {SchemaService} from "../src/services/schema-service.js";
import {fakeFetch, SCHEMA_URL, TEST_SCHEMA_TEXT, VALID_CONFIG} from "./helpers.js";

async function expectAppError(promise: Promise<unknown>, statusCode: number, code: string): Promise<AppError> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(AppError);
		expect((error as AppError).statusCode).toBe(statusCode);
		expect((error as AppError).code).toBe(code);
		return error as AppError;
	}
	throw new Error("Expected AppError");
}

function serviceWith(fetchImpl: typeof fetch, now: () => Date = () => new Date(), ttlMs = 1_000): SchemaService {
	return new SchemaService({url: SCHEMA_URL, ttlMs, timeoutMs: 1_000, fetchImpl, now});
}

describe("SchemaService", () => {
	it("compiles the fetched schema, exposes its text, and caches it for the configured TTL", async () => {
		let clock = Date.parse("2026-12-26T10:00:00.000Z");
		let fetches = 0;
		const fetchImpl = fakeFetch(async () => {
			fetches += 1;
			return new Response(TEST_SCHEMA_TEXT, {status: 200, headers: {"Content-Type": "application/json"}});
		});
		const service = serviceWith(fetchImpl, () => new Date(clock), 1_000);

		const first = await service.get();
		expect(first.schemaUrl).toBe(SCHEMA_URL);
		expect(first.fetchedAt).toBe("2026-12-26T10:00:00.000Z");
		expect(first.schemaText).toBe(TEST_SCHEMA_TEXT);
		expect(first.validate(VALID_CONFIG)).toBe(true);
		expect(first.errors()).toBeNull();
		expect(fetches).toBe(1);

		await service.get();
		expect(fetches).toBe(1);

		clock += 500;
		await service.get();
		expect(fetches).toBe(1);

		clock += 501;
		const refreshed = await service.get();
		expect(fetches).toBe(2);
		expect(refreshed.fetchedAt).toBe(new Date(clock).toISOString());

		await service.get({force: true});
		expect(fetches).toBe(3);
		expect(service.peek()).toBeDefined();
	});

	it("reports AJV errors for unknown properties, out-of-range values, and array limits", async () => {
		const service = serviceWith(fakeFetch(async () => new Response(TEST_SCHEMA_TEXT, {status: 200})));
		const schema = await service.get();
		const invalid = {
			...VALID_CONFIG,
			max_iterations: 99,
			not_a_real_setting: true,
			agents: {
				...VALID_CONFIG.agents,
				coder: {
					...VALID_CONFIG.agents.coder,
					fallback_models: ["a/1", "a/2", "a/3", "a/4"],
				},
			},
		};

		expect(schema.validate(invalid)).toBe(false);
		const errors = schema.errors() ?? [];
		expect(errors.some((error) => error.keyword === "additionalProperties" && error.params?.additionalProperty === "not_a_real_setting")).toBe(true);
		expect(errors.some((error) => error.keyword === "maximum" && error.instancePath === "/max_iterations")).toBe(true);
		expect(errors.some((error) => error.keyword === "maxItems" && error.instancePath === "/agents/coder/fallback_models")).toBe(true);
	});

	it("surfaces HTTP, network, and invalid schema failures as AppError 502s and does not cache failures", async () => {
		let attempt = 0;
		const flaky = serviceWith(
			fakeFetch(async () => {
				attempt += 1;
				if (attempt === 1) {
					return new Response("service unavailable", {status: 503});
				}
				return new Response(TEST_SCHEMA_TEXT, {status: 200});
			}),
		);
		await expectAppError(flaky.get(), 502, "SCHEMA_FETCH_FAILED");
		// Failure was not cached: the next call retries immediately.
		expect((await flaky.get()).validate(VALID_CONFIG)).toBe(true);
		expect(attempt).toBe(2);

		const network = serviceWith(
			fakeFetch(async () => {
				throw new TypeError("fetch failed");
			}),
		);
		await expectAppError(network.get(), 502, "SCHEMA_FETCH_FAILED");

		const notJson = serviceWith(fakeFetch(async () => new Response("<html>nope</html>", {status: 200})));
		await expectAppError(notJson.get(), 502, "SCHEMA_INVALID");

		const notObject = serviceWith(fakeFetch(async () => new Response("[]", {status: 200})));
		await expectAppError(notObject.get(), 502, "SCHEMA_INVALID");

		const badSchema = serviceWith(fakeFetch(async () => new Response("{\"type\": 123}", {status: 200})));
		await expectAppError(badSchema.get(), 502, "SCHEMA_INVALID");
	});
});
