import {describe, expect, it} from "vitest";
import {compareVersions, extractVersion, parseVersion} from "@opencode-swarm-helper/shared";

describe("extractVersion", () => {
	it("reads versions from CLI output and tags", () => {
		expect(extractVersion("opencode v1.2.3")).toBe("1.2.3");
		expect(extractVersion("v1.2.3")).toBe("1.2.3");
		expect(extractVersion("opencode version 1.2.3-beta.1+build.5")).toBe("1.2.3-beta.1");
		expect(extractVersion("Server\n  opencode-swarm 3.4.5 (current)")).toBe("3.4.5");
		expect(extractVersion("opencode-swarm (current)")).toBeNull();
		expect(extractVersion("no version here")).toBeNull();
	});
});

describe("parseVersion", () => {
	it("splits semantic versions including prerelease identifiers", () => {
		expect(parseVersion("v1.2.3-rc.1")).toEqual({major: 1, minor: 2, patch: 3, prerelease: ["rc", "1"]});
		expect(parseVersion("nope")).toBeNull();
	});
});

describe("compareVersions", () => {
	it("orders release versions numerically", () => {
		expect(compareVersions("1.2.3", "1.2.2")).toBeGreaterThan(0);
		expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
		expect(compareVersions("1.2.3", "1.2.10")).toBeLessThan(0);
		expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
		expect(compareVersions("v4.5.6", "4.5.7")).toBeLessThan(0);
	});

	it("treats prereleases as lower than the matching release", () => {
		expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
		expect(compareVersions("1.0.0-alpha.1", "1.0.0-alpha.2")).toBeLessThan(0);
		expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.11")).toBeLessThan(0);
		expect(compareVersions("1.0.0-alpha", "1.0.0-beta")).toBeLessThan(0);
		expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
	});

	it("throws on invalid input instead of guessing", () => {
		expect(() => compareVersions("abc", "1.0.0")).toThrow(RangeError);
	});
});
