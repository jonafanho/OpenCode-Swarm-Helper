import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {buildApp} from "./app.js";
import {loadConfig} from "./config.js";
import {errorMessage} from "./errors.js";

function loadDotEnvFiles(): void {
	const moduleDir = path.dirname(fileURLToPath(import.meta.url));
	// Support both `cd backend && npm start` and running from the repository root.
	const candidates = [
		path.resolve(process.cwd(), ".env"),
		path.resolve(moduleDir, "..", "..", ".env"),
	];
	const seen = new Set<string>();
	for (const candidate of candidates) {
		if (seen.has(candidate) || !fs.existsSync(candidate)) {
			continue;
		}
		seen.add(candidate);
		// Existing process environment variables take precedence over .env files.
		process.loadEnvFile(candidate);
	}
}

async function main(): Promise<void> {
	try {
		loadDotEnvFiles();
	} catch (error) {
		console.error(`Could not load .env file: ${errorMessage(error)}`);
		process.exitCode = 1;
		return;
	}

	const config = loadConfig();
	const app = await buildApp({config});

	let shuttingDown = false;
	const shutdown = (signal: string): void => {
		if (shuttingDown) {
			return;
		}
		shuttingDown = true;
		app.log.info({signal}, "Shutting down");
		app.close().then(
			() => {
				process.exit(0);
			},
			(error: unknown) => {
				app.log.error({err: errorMessage(error)}, "Error during shutdown");
				process.exit(1);
			},
		);
	};
	process.on("SIGINT", () => shutdown("SIGINT"));
	process.on("SIGTERM", () => shutdown("SIGTERM"));

	await app.listen({host: config.host, port: config.port});
	app.log.info(
		{
			opencodeUrl: config.opencodeUrl,
			configFile: config.configFile,
			snapshotDir: config.snapshotDir,
			dashboardAuthEnabled: config.dashboardAuthEnabled,
			updateCheckIntervalMs: config.updateCheckEnabled ? config.updateCheckIntervalMs : null,
			frontendDistDir: config.frontendDistDir,
		},
		"OpenCode Swarm Helper backend is ready",
	);
}

main().catch((error: unknown) => {
	console.error(`Failed to start OpenCode Swarm Helper backend: ${errorMessage(error)}`);
	process.exitCode = 1;
});
