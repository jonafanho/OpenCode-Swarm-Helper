/** Remove ANSI escape sequences from CLI output before parsing or displaying. */
export function stripAnsi(input: string): string {
	// eslint-disable-next-line no-control-regex
	return input.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "");
}

export function truncateText(input: string, maxChars: number): string {
	if (input.length <= maxChars) {
		return input;
	}
	return `${input.slice(0, Math.max(0, maxChars))}\n[truncated]`;
}
