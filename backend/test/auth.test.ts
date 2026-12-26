import {describe, expect, it} from "vitest";
import {basicAuthHeader, verifyBasicAuthorization} from "../src/lib/auth.js";

describe("verifyBasicAuthorization", () => {
	const header = (value: string): string => `Basic ${Buffer.from(value, "utf8").toString("base64")}`;

	it("accepts matching credentials (scheme is case-insensitive and passwords may contain colons)", () => {
		expect(verifyBasicAuthorization(header("opencode:secret"), "opencode", "secret")).toBe(true);
		expect(verifyBasicAuthorization(header("opencode:pa:ss:word"), "opencode", "pa:ss:word")).toBe(true);
		expect(verifyBasicAuthorization(`basic ${Buffer.from("u:pässwörd", "utf8").toString("base64")}`, "u", "pässwörd")).toBe(true);
		expect(verifyBasicAuthorization(basicAuthHeader("opencode", "secret"), "opencode", "secret")).toBe(true);
	});

	it("rejects wrong, empty, malformed, or missing credentials", () => {
		expect(verifyBasicAuthorization(undefined, "opencode", "secret")).toBe(false);
		expect(verifyBasicAuthorization("", "opencode", "secret")).toBe(false);
		expect(verifyBasicAuthorization("Bearer abc", "opencode", "secret")).toBe(false);
		expect(verifyBasicAuthorization("Basic !!!not-base64!!!", "opencode", "secret")).toBe(false);
		expect(verifyBasicAuthorization(header("opencode"), "opencode", "secret")).toBe(false);
		expect(verifyBasicAuthorization(header("opencode:wrong"), "opencode", "secret")).toBe(false);
		expect(verifyBasicAuthorization(header("other:secret"), "opencode", "secret")).toBe(false);
		expect(verifyBasicAuthorization(header("opencode:secret"), "opencode", "other")).toBe(false);
	});
});
