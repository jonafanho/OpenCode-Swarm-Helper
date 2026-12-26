export interface ParsedVersion {
	major: number;
	minor: number;
	patch: number;
	prerelease: string[];
}

/**
 * Find the first semantic version in text, accepting an optional leading "v"
 * and ignoring build metadata. Example: "opencode v1.2.3" -> "1.2.3".
 */
export function extractVersion(input: string): string | null {
	const match = input.match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?\b/);
	return match?.[1] ?? null;
}

export function parseVersion(input: string): ParsedVersion | null {
	const normalized = extractVersion(input.trim());
	if (!normalized) {
		return null;
	}
	const hyphen = normalized.indexOf("-");
	const withoutPrerelease = hyphen === -1 ? normalized : normalized.slice(0, hyphen);
	const prereleaseText = hyphen === -1 ? "" : normalized.slice(hyphen + 1);
	const parts = withoutPrerelease.split(".").map((part) => Number.parseInt(part, 10));
	if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
		return null;
	}
	return {
		major: parts[0] ?? 0,
		minor: parts[1] ?? 0,
		patch: parts[2] ?? 0,
		prerelease: prereleaseText !== "" ? prereleaseText.split(".") : [],
	};
}

function comparePrerelease(a: string[], b: string[]): number {
	// A version without prerelease identifiers has higher precedence.
	if (a.length === 0 && b.length === 0) {
		return 0;
	}
	if (a.length === 0) {
		return 1;
	}
	if (b.length === 0) {
		return -1;
	}

	const length = Math.max(a.length, b.length);
	for (let index = 0; index < length; index += 1) {
		const left = a[index];
		const right = b[index];
		if (left === undefined) {
			return -1;
		}
		if (right === undefined) {
			return 1;
		}
		if (left === right) {
			continue;
		}

		const leftNumeric = /^\d+$/.test(left);
		const rightNumeric = /^\d+$/.test(right);
		if (leftNumeric && rightNumeric) {
			const diff = Number.parseInt(left, 10) - Number.parseInt(right, 10);
			if (diff !== 0) {
				return diff < 0 ? -1 : 1;
			}
			continue;
		}
		if (leftNumeric) {
			return -1;
		}
		if (rightNumeric) {
			return 1;
		}
		return left < right ? -1 : 1;
	}
	return 0;
}

/** Returns negative if a < b, zero if equal, positive if a > b. */
export function compareVersions(a: string, b: string): number {
	const left = parseVersion(a);
	const right = parseVersion(b);
	if (!left || !right) {
		throw new RangeError(`Cannot compare invalid versions: "${a}" and "${b}"`);
	}
	if (left.major !== right.major) {
		return left.major - right.major;
	}
	if (left.minor !== right.minor) {
		return left.minor - right.minor;
	}
	if (left.patch !== right.patch) {
		return left.patch - right.patch;
	}
	return comparePrerelease(left.prerelease, right.prerelease);
}
