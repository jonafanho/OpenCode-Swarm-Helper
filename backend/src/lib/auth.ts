import {createHash, timingSafeEqual} from "node:crypto";

function safeEqual(left: string, right: string): boolean {
	const leftDigest = createHash("sha256").update(left, "utf8").digest();
	const rightDigest = createHash("sha256").update(right, "utf8").digest();
	return timingSafeEqual(leftDigest, rightDigest);
}

/** Check HTTP Basic credentials. Both fields are always compared. */
export function verifyBasicAuthorization(header: string | undefined, expectedUsername: string, expectedPassword: string): boolean {
	if (!header) {
		return false;
	}
	const match = /^Basic\s+(.+)$/i.exec(header.trim());
	if (!match?.[1]) {
		return false;
	}

	let decoded: string;
	try {
		decoded = Buffer.from(match[1], "base64").toString("utf8");
	} catch {
		return false;
	}
	const separator = decoded.indexOf(":");
	if (separator < 0) {
		return false;
	}
	const username = decoded.slice(0, separator);
	const password = decoded.slice(separator + 1);

	const usernameOk = safeEqual(username, expectedUsername);
	const passwordOk = safeEqual(password, expectedPassword);
	return usernameOk && passwordOk;
}

export function basicAuthHeader(username: string, password: string): string {
	return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}
