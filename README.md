# OpenCode Swarm Helper

Backend service for managing an [OpenCode](https://opencode.ai) + `opencode-swarm` installation from a web dashboard. The repository contains the Fastify backend, the shared TypeScript package, and an Angular/PrimeNG dashboard served by the backend.

## Repository layout

| Path        | Purpose                                                                                                                                                                                 |
|-------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `shared/`   | `@opencode-swarm-helper/shared`: API request/response types, model pricing and ranking, budget model selection, semver comparison helpers. Node-free so Angular can import it directly. |
| `backend/`  | Fastify (v5) HTTP API, OpenCode HTTP client, schema/model validation, config service, generation service, update checker, and tests.                                                    |
| `frontend/` | Angular 22 + PrimeNG dashboard (Config, Generate, Updates). Build output is `frontend/dist/browser`, which the backend serves with SPA fallback.                                        |
| `deploy/`   | Sample systemd unit and sudoers drop-in for the Linux host.                                                                                                                             |

## Requirements

- Node.js **>= 22.13** (developed and tested on Node 26; needed for `process.loadEnvFile` and current Fastify 5 / `@fastify/static`).
- Target Linux host: `opencode` server running under systemd on port 4096, `opencode-swarm` installed, Bun (`bunx`) on the service user's `PATH`, and `sudo` access to restart the OpenCode service.
- `opencode` API access uses HTTP Basic auth with `OPENCODE_USERNAME` / `OPENCODE_PASSWORD`.

## Quick start (development)

```bash
npm install
cp .env.example .env    # then edit OPENCODE_PASSWORD (required)
npm run build
npm run start:backend   # or: node backend/dist/server.js
```

For watch-mode dev servers:

```bash
npm run dev:backend    # Fastify backend on 127.0.0.1:3000
npm run dev:frontend   # Angular dev server (configure API proxy/origin as needed)
```

Useful frontend commands:

```bash
npm run build:frontend
npm run typecheck
```

The server loads `.env` from the current working directory first, then from the repository root; real process environment variables always win. It binds to `127.0.0.1:3000` by default.

Useful checks before opening the UI:

```bash
curl http://127.0.0.1:3000/api/health
curl -u opencode:change-me http://127.0.0.1:3000/api/config
curl -u opencode:change-me http://127.0.0.1:3000/api/models
```

(`DASHBOARD_USERNAME` defaults to `OPENCODE_USERNAME` and `DASHBOARD_PASSWORD` defaults to `OPENCODE_PASSWORD`.)

## Deploying on the Linux host

The service must run as the OS user that owns `~/.config/opencode` and runs `opencode`/`bunx` (the sample unit uses `opencode`).

```bash
# as the service user / deployment location
cd /opt/opencode-swarm-helper
npm ci
npm run build
npm prune --omit=dev   # optional: keeps runtime dependencies only

# configuration
sudo cp .env.example /etc/opencode-swarm-helper.env
sudo chmod 600 /etc/opencode-swarm-helper.env
sudo editor /etc/opencode-swarm-helper.env   # set OPENCODE_PASSWORD, GITHUB_TOKEN, etc.

# service + restart permission
sudo cp deploy/opencode-swarm-helper.service /etc/systemd/system/
sudo visudo -f /etc/sudoers.d/opencode-swarm-helper   # contents modeled by deploy/opencode-swarm-helper.sudoers
sudo systemctl daemon-reload
sudo systemctl enable --now opencode-swarm-helper
```

Adjust `User`/`Group`, `WorkingDirectory`, `/usr/bin/node`, and `PATH` in the unit for your server. Saving or resetting a config and applying updates all run:

```bash
sudo -n systemctl restart opencode
```

so the sudoers rule must allow exactly that command for the service user, or set `SYSTEMCTL_USE_SUDO=false` (or `OPENCODE_SERVICE_NAME=...`) if the service runs with permission to call `systemctl` directly. Verify with:

```bash
sudo -n systemctl restart opencode
```

The Angular build is served from `<repo>/frontend/dist/browser` by default (or `FRONTEND_DIST_DIR`). The backend serves it on `/` and falls back to `index.html` for non-API GET routes; `/api/*` stays JSON.

If the service is exposed beyond loopback, terminate TLS at a reverse proxy and keep dashboard auth enabled. The app is same-origin and does not send CORS headers.

## Configuration

All settings are environment variables (see `.env.example` for the full annotated list).

| Variable                                    | Default                                                       | Notes                                                            |
|---------------------------------------------|---------------------------------------------------------------|------------------------------------------------------------------|
| `HOST` / `PORT`                             | `127.0.0.1` / `3000`                                          | HTTP bind address for the backend.                               |
| `LOG_LEVEL`                                 | `info`                                                        | Fastify/pino log level.                                          |
| `OPENCODE_URL`                              | `http://127.0.0.1:4096`                                       | OpenCode server for API calls.                                   |
| `OPENCODE_USERNAME` / `OPENCODE_PASSWORD`   | `opencode` / **required**                                     | HTTP Basic credentials for OpenCode.                             |
| `DASHBOARD_AUTH_ENABLED`                    | `true`                                                        | Require HTTP Basic auth on `/api/*` except `/api/health`.        |
| `DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD` | `OPENCODE_USERNAME` / `OPENCODE_PASSWORD`                     | Dashboard/API login.                                             |
| `OPENCODE_CONFIG_DIR`                       | `$HOME/.config/opencode`                                      | Directory holding OpenCode config.                               |
| `OPENCODE_SWARM_CONFIG_PATH`                | `$OPENCODE_CONFIG_DIR/opencode-swarm.json`                    | Config file read/written by the backend.                         |
| `OPENCODE_SWARM_SNAPSHOT_DIR`               | `$OPENCODE_CONFIG_DIR/opencode-swarm-config-snapshots`        | Timestamped snapshots.                                           |
| `CONFIG_SNAPSHOT_RETENTION`                 | `3`                                                           | Maximum snapshots kept.                                          |
| `OPENCODE_SWARM_SCHEMA_URL`                 | `https://unpkg.com/opencode-swarm/opencode-swarm.schema.json` | JSON Schema (draft 2020-12) fetched and compiled with Ajv.       |
| `SCHEMA_CACHE_TTL_MS`                       | `3600000` (1 h)                                               | Schema cache TTL (single-flight).                                |
| `MODEL_CACHE_TTL_MS`                        | `300000` (5 min)                                              | `GET /api/model?type=chat` cache TTL (single-flight).            |
| `OPENCODE_API_TIMEOUT_MS`                   | `20000`                                                       | Timeout for model/schema/release/version API calls.              |
| `GENERATION_TIMEOUT_MS`                     | `180000`                                                      | Timeout for `POST /api/experimental/generate/text`.              |
| `GENERATOR_MODEL_STRATEGY`                  | `cheapest-paid`                                               | `cheapest-paid` or `selected` (see below).                       |
| `OPENCODE_BIN` / `BUNX_BIN`                 | `opencode` / `bunx`                                           | Executables invoked without a shell.                             |
| `OPENCODE_SWARM_PLUGIN_NAME`                | `opencode-swarm`                                              | Plugin name used for install/update/check parsing.               |
| `COMMAND_TIMEOUT_MS`                        | `120000`                                                      | Timeout for `--version`, `plugin check`, and restart commands.   |
| `INSTALL_TIMEOUT_MS`                        | `300000`                                                      | Timeout for `bunx opencode-swarm install`.                       |
| `UPDATE_TIMEOUT_MS`                         | `600000`                                                      | Timeout for `opencode update` and `opencode plugin update`.      |
| `SYSTEMCTL_USE_SUDO`                        | `true`                                                        | Use `sudo -n systemctl ...`; `false` calls `systemctl` directly. |
| `OPENCODE_SERVICE_NAME`                     | `opencode`                                                    | systemd unit restarted after save/reset/update.                  |
| `UPDATE_CHECK_ENABLED`                      | `true`                                                        | Enable the startup + periodic update check.                      |
| `UPDATE_CHECK_INTERVAL_MS`                  | `600000` (10 min)                                             | Polling interval (minimum 1000).                                 |
| `OPENCODE_GITHUB_REPO`                      | `anomalyco/opencode`                                          | Repo queried for latest release tag.                             |
| `GITHUB_TOKEN`                              | unset                                                         | Optional bearer token for GitHub API rate limits.                |
| `RELEASE_CACHE_TTL_MS`                      | `600000` (10 min)                                             | GitHub latest-release cache TTL.                                 |
| `NPM_REGISTRY_URL`                          | `https://registry.npmjs.org`                                  | Registry used when plugin-check output is ambiguous.             |
| `FRONTEND_DIST_DIR`                         | `<repo>/frontend/dist/browser`                                | Static dashboard build directory.                                |

## What the backend does

### Config editing, validation, snapshots, and reset

- **Read:** `GET /api/config` returns the file content, best-effort validation of the current file, and the snapshot list. A missing file is not an error (`exists: false`).
- **Validate:** validation runs JSON syntax, then the fetched JSON Schema with Ajv 2020-12, then checks every OpenCode model reference against `GET /api/model?type=chat`. Unknown refs produce `source: "model"` issues with a readable path such as `agents.coder.model` or `agents.coder.fallback_models[1]`. Upstream failures become `source: "upstream"` issues rather than exceptions.
- **Model reference fields checked:** `agents.*.model`, `agents.*.fallback_models[]`, `swarms.*.agents.*.model`, `swarms.*.agents.*.fallback_models[]`, `skill_improver.model/fallback_models`, `spec_writer.model/fallback_models`, `council.general.members[].model`, `council.general.presets.*[].model`, `council.general.moderatorModel`, `full_auto.critic_model`, `auto_review.validation_model`, `auto_review.final_review.model`, and `architectural_supervision.summary_model`. Non-OpenCode `model` fields such as `memory.embeddings.model`, `memory.retrieval.rerank.model`, and pricing/context-budget keys are intentionally not checked.
- **Save (`PUT /api/config`):** validation runs first; invalid configs are rejected with `422 CONFIG_VALIDATION_FAILED` and nothing is written, snapshotted, or restarted. A valid config causes the current file (if present) to be snapshotted, the new content to be written atomically with a trailing newline, and `sudo -n systemctl restart opencode` to run. The response includes the full `restart` command result. If the restart fails, the config is still saved and the endpoint still returns `200` with `restart.ok: false` and the command output.
- **Reset (`POST /api/config/reset`):** snapshots the current file, deletes it, runs `bunx opencode-swarm install` in `$HOME`, and restarts OpenCode via `sudo -n systemctl restart opencode` (or `systemctl` when sudo is disabled). The response returns the newly written config with validation, the snapshot, `install`, and `restart` command results. If install fails, the backend makes a best-effort attempt to restore the previous config from the snapshot before returning `500 RESET_INSTALL_FAILED` (details include `restored` and `restoreError` when restore fails) and never reaches the restart; if install succeeds without creating the file it returns `500 RESET_NO_CONFIG`. If the restart fails, the reset still returns `200` with `restart.ok: false` and the command output, matching save behavior.
- **Snapshots:** before each save and reset, the existing file is copied to `OPENCODE_SWARM_SNAPSHOT_DIR` as `opencode-swarm-<timestamp>.json` (ISO timestamp with `:` and `.` replaced by `-`, e.g. `opencode-swarm-2026-12-26T10-15-30-123Z.json`). Names are kept strictly increasing even for same-millisecond operations, and only the newest `CONFIG_SNAPSHOT_RETENTION` (default 3) are kept. `GET /api/config/snapshots/:name` returns one retained snapshot's content and metadata.
- **Concurrency:** saves, resets, and update application share one mutex; a second mutating operation while one is running gets `409`. Validation/reads are not blocked.

### Model catalog and cost-effectiveness

`GET /api/models` fetches `GET {OPENCODE_URL}/api/model?type=chat` with Basic auth, caches the raw list for `MODEL_CACHE_TTL_MS` with single-flight loading (concurrent requests share one upstream call; failures are not cached), and adds ranking data via `@opencode-swarm-helper/shared`. Add `?refresh=true` (or `?refresh=1`) to bypass a fresh cache entry. Only `type: "chat"` (or untyped) models that are not `enabled: false` are included; duplicate `<providerID>/<id>` refs are collapsed.

**Paid vs free**

- Costs in `/api/model` are treated as USD per 1M tokens. A model is **free** only when none of its cost tiers has a positive input/output price. All-free models go into `free.opencodeGo` (`providerID === "opencode-go"`), `free.opencode` (`providerID === "opencode"`), or `free.other`. Free models are never ranked in `paid`.
- A model with any positive price is **paid** in this extension even if another tier is zero (for example a free tier followed by a paid tier); it is priced from the cheapest positive tier.

**Paid ranking formula** (`shared/src/pricing.ts`, exposed as `scoring` on the response):

1. Pick the base cost entry: the first cost tier without a `tier` object, otherwise the first cost entry. (Tier entries beyond the base are not blended into the ranking.)
2. `blendedPerMillion = 0.75 × inputPerMillion + 0.25 × outputPerMillion` (75/25 input/output token mix).
3. `contextLimit = limit.context`, falling back to `limit.input` if absent/zero.
4. `costToFillContextUsd = blendedPerMillion × (contextLimit / 1,000,000)` — the blended cost of passing one full context window of tokens.
5. `valueScore = 1 / costToFillContextUsd` (0 when cost or context is unknown). Higher is more cost-effective.
6. Sort by `valueScore` descending (equivalently `costToFillContextUsd` ascending); ties break on lower `blendedPerMillion`, then larger `contextLimit`, then `<providerID>/<id>` lexicographically. Ranks are 1-based.

The contract returns `inputPerMillion`, `outputPerMillion`, cache read/write prices, `blendedPerMillion`, `costToFillContextUsd`, and `valueScore` per model, plus the formula description in `scoring`.

### AI config generation

`POST /api/generate` body:

```json
{
	"selectedModel": "<providerID>/<modelID>",
	"includeOpencodeGoFree": false,
	"includeOpencodeFree": true
}
```

- `selectedModel` must be a ref from the paid list returned by `GET /api/models`. Selecting a free/unknown ref returns `422 MODEL_NOT_IN_CATALOG`; a region-limited paid model is also rejected with `422 MODEL_NOT_IN_CATALOG`.
- **Budget selection:** the chosen paid model plus every paid model ranked ahead of it (all models with rank <= the chosen rank), excluding region-limited paid models, then all free models from checked providers (`free.opencodeGo` / `free.opencode`). `free.other` is not selectable. Order is paid by rank then free by name/context, with duplicates removed.
- The prompt lists these exact refs under `use these models:` and embeds the JSON Schema fetched live from `OPENCODE_SWARM_SCHEMA_URL`, so it does not depend on a hardcoded example config or pinned schema version. Models outside the selection are not offered to the generator.
- **Generator model (resolution of the brief's ambiguity):** the request may specify a selected radio model while also optimizing cost. Default `GENERATOR_MODEL_STRATEGY=cheapest-paid` sends the request with the most cost-effective **eligible** model (rank 1 of the selected budget). Set `GENERATOR_MODEL_STRATEGY=selected` to use the user-selected radio model instead.
- Calls `POST {OPENCODE_URL}/api/experimental/generate/text` with Basic auth and body `{"prompt": "...", "model": {"providerID": "<provider>", "id": "<model id>"}}` and expects `{"data": {"text": "..."}}`.
- Parses raw JSON, Markdown-fenced JSON, or JSON surrounded by prose. Unparseable output returns `502 GENERATION_INVALID_JSON` with `details.rawText`.
- The parsed config is validated (schema + model refs) and returned pretty-printed in `content`, along with `validation`, `generatorModel`, `usedModels`, and `coverage` (`modelsInConfig`, `missingFromConfig`, `outsideSelection`). If the generated config fails validation the endpoint still returns `200` with `validation.valid: false` and errors so the editor can show them; it does not save anything.

### Update checks and applying updates

- `GET /api/update` returns `{ result, checking, lastAppliedAt, intervalMs }`. With `UPDATE_CHECK_ENABLED=true` the service runs an immediate background check at startup and then every `UPDATE_CHECK_INTERVAL_MS` (default 10 minutes). `POST /api/update/check` runs a manual check (forcing a fresh GitHub release lookup) and also stores it as the latest result.
- **OpenCode version:** runs `opencode --version` (e.g. `opencode v1.2.3`), extracts the semver, and compares it with `tag_name` from `https://api.github.com/repos/<OPENCODE_GITHUB_REPO>/releases/latest`. Update available when latest > current.
- **Plugin version:** runs `opencode plugin check`. Output lines such as `opencode-swarm 3.4.5 (current)` show the current version and no update. Lines containing update markers (`update available`, `outdated`, `available`, `newer`, `behind`, `update`, `->`, `→`) mark an update available and a second version on the line (e.g. `3.4.5 -> 3.5.0` or `(update available: 3.5.0)`) is read as latest. If the output is ambiguous (no marker/current indicator or no latest version), the backend falls back to `<NPM_REGISTRY_URL>/<plugin>/latest` for the latest version and determines availability by semver comparison. If the check says `(current)`, its answer is trusted (npm only fills in the displayed latest version).
- Both checks run in parallel; each problem is collected into `errors` and `ok` is `errors.length === 0`. A failed command/API does not prevent the other check from reporting.
- **Apply (`POST /api/update/apply`):** runs a fresh check first. If everything is current and the check had no errors, no commands run and the response says so (`updated: false`, `steps: []`, `restart: null`). Otherwise it runs `opencode update` and `opencode plugin update opencode-swarm` (always attempting both) and reports each `CommandResult` in `steps`. OpenCode is restarted via `sudo -n systemctl restart opencode` (or `systemctl` without sudo when disabled) only when at least one update command succeeded; if both update commands fail, the restart is skipped (`restart: null`) and the response explains why. `ok`/`updated` are true only when every attempted step succeeded; on success the stored update status is cleared so the next status poll reflects the new state.
- Result and `lastAppliedAt` are in-memory only and reset when the backend restarts. Manual check and apply share the global mutex with config saves/resets (`409 UPDATE_IN_PROGRESS` if another mutation is running).

### Auth, errors, and static hosting

- `/api/health` is public. When `DASHBOARD_AUTH_ENABLED=true`, all other `/api/*` routes require HTTP Basic auth (`DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD`); failures return `401` with `WWW-Authenticate: Basic realm="OpenCode Swarm Helper"`. Credentials are compared in constant time. The static dashboard files are not themselves protected; they contain no secrets, and every API call they make is protected.
- Errors use `{ "error": { "code": "STRING_CODE", "message": "Human readable", "details": ... } }`. Validation failures on save include the full validation result in `details.validation`; upstream OpenCode failures use `502` with codes such as `OPENCODE_UNAVAILABLE`, `OPENCODE_AUTH_FAILED`, `OPENCODE_API_ERROR`, `OPENCODE_INVALID_RESPONSE`, `SCHEMA_FETCH_FAILED`, `SCHEMA_INVALID`, `GENERATION_INVALID_JSON`. Malformed JSON request bodies return `400 INVALID_JSON_BODY`.
- No request executes through a shell: `spawn(file, args)` is used with literal arguments, timeouts, and output capture/truncation. Commands derive only from validated config and fixed argument lists; snapshot names are strictly pattern-checked before path use; config path is fixed by environment configuration.

## API summary

Request/response shapes are defined in `shared/src/types.ts` and used by both backend and future frontend.

| Method | Path                          | Body / query             | Returns                                                    |
|--------|-------------------------------|--------------------------|------------------------------------------------------------|
| `GET`  | `/api/health`                 | —                        | `HealthResponse` (public)                                  |
| `GET`  | `/api/config`                 | —                        | `ConfigContentResponse`                                    |
| `POST` | `/api/config/validate`        | `{ "content": string }`  | `ConfigValidationResult` (200 even when invalid)           |
| `PUT`  | `/api/config`                 | `{ "content": string }`  | `ConfigSaveResponse` (422 + validation on invalid content) |
| `POST` | `/api/config/reset`           | —                        | `ConfigResetResponse`                                      |
| `GET`  | `/api/config/snapshots/:name` | —                        | `SnapshotDetail`                                           |
| `GET`  | `/api/models`                 | `?refresh=true` optional | `ModelCatalogResponse`                                     |
| `POST` | `/api/generate`               | `GenerateConfigRequest`  | `GenerateConfigResponse`                                   |
| `GET`  | `/api/update`                 | —                        | `UpdateStatusResponse`                                     |
| `POST` | `/api/update/check`           | —                        | `UpdateCheckResult`                                        |
| `POST` | `/api/update/apply`           | —                        | `UpdateApplyResponse`                                      |

`shared` also exports `buildModelCatalog`, `analyzeModel`, `selectModelsForBudget`, `chooseGeneratorModel`, `extractVersion`, `compareVersions`, and `MODEL_SCORING` so the Angular dashboard can display the same math and selection semantics.

## Development and tests

```bash
npm run build      # shared -> dist, backend -> dist
npm run typecheck
npm test           # builds shared, runs Vitest in backend
```

The test suite covers pricing/ranking, budget selection, semver comparison, snapshot retention, model-reference extraction, auth, schema loading/caching against an in-repo synthetic draft 2020-12 test schema (`TEST_SCHEMA` in `backend/test/helpers.ts`; production always fetches the live schema from `OPENCODE_SWARM_SCHEMA_URL`), config validation, generation, update checks/apply/scheduler, config loading, command running, and end-to-end Fastify routes with a fake fetch/runner (no real OpenCode, systemd, or network needed).

## Assumptions and deliberate choices

- **Save and reset return 200 if only the restart failed** (the file is already saved or regenerated and snapshotted); check `restart.ok` in the response. Restart output is also logged as a warning. If reset's install fails, it returns `500` and does not attempt to restart.
- **Schema and version awareness are dynamic.** The schema is always fetched from `OPENCODE_SWARM_SCHEMA_URL` (default is the unversioned `https://unpkg.com/opencode-swarm/opencode-swarm.schema.json`), and the generation prompt embeds that live schema text rather than any checked-in example config or pinned version, so `opencode-swarm` schema changes do not require code edits.
- **Generation model strategy** defaults to the most cost-effective eligible model (`cheapest-paid`); `GENERATOR_MODEL_STRATEGY=selected` honors the UI radio selection instead.
- **Cost ranking** is a transparent heuristic (blended 75/25 input/output price × full context window, inverse score). It treats API `cost` values as USD per 1M tokens, uses the base tier, ignores cache discounts and tiered long-context upcharges, and assumes a model with no positive price is free. Adjust `shared/src/pricing.ts` if your cost model differs.
- **Free model selection** offers only `opencode-go` and `opencode` providers as specified; free models under other providers are returned in `free.other` but not offered to generation.
- **Update polling** lives in-process (single backend instance expected); the latest result is not persisted. If the check cannot determine versions it reports errors; apply still attempts the two update commands when the check is inconclusive (and restarts OpenCode only if an update command succeeds), but does nothing when the check confirms everything is current.
- **`opencode plugin check` parsing** is tolerant of formatting variation and falls back to npm when ambiguous; if your OpenCode version prints a very different format, adjust `parsePluginCheckOutput` in `backend/src/services/update-service.ts`.
- **No restore-snapshot endpoint** is exposed; snapshots are read-only history (retention 3). Generation never writes the config file itself.
- **No Angular frontend yet.** Static hosting and SPA fallback are implemented and tested with a fixture; the frontend can be added under `frontend/` and import `@opencode-swarm-helper/shared`.

## Troubleshooting

- **`sudo: a password is required` / restart fails:** install the sudoers rule (see `deploy/opencode-swarm-helper.sudoers`), confirm `sudo -n systemctl restart opencode` works as the service user, or set `SYSTEMCTL_USE_SUDO=false` if running as root/capable user.
- **Wrong service restarted:** set `OPENCODE_SERVICE_NAME` to the actual unit name (e.g. `opencode-server`).
- **`bunx` or `opencode` not found in the systemd service:** add their directories to `Environment=PATH=...` in the unit and set `BUNX_BIN` / `OPENCODE_BIN` if needed.
- **Validation fails with `source: "upstream"`:** schema compilation needs the schema host on first use (then cached for `SCHEMA_CACHE_TTL_MS`) and model validation needs OpenCode reachable with correct `OPENCODE_USERNAME`/`OPENCODE_PASSWORD` (cached for `MODEL_CACHE_TTL_MS`). Saving refuses configs that cannot be validated; reads still return the file with the validation issues.
- **GitHub rate limit (HTTP 403) in update checks:** set `GITHUB_TOKEN`; release info is cached for `RELEASE_CACHE_TTL_MS`.
- **Port already in use / remote access:** change `PORT`; bind to `0.0.0.0` only behind a TLS reverse proxy and keep dashboard auth enabled.
