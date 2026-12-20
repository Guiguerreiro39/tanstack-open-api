---

name: verify-tanstack-open-api
description: Automated runtime verification skill for tanstack-open-api across all core user journeys, SSE streams, SSR guards, and telemetry headers.
---

# Runtime Verification: `tanstack-open-api`

This skill defines the canonical 5-phase runtime verification loop (`Launch`, `Doctor`, `Drive`, `Evidence`, `Cleanup`) powered by the Bash 3.2-compatible **Verification Harness** at `.agents/skills/verify-tanstack-open-api/verify.sh`. Execute it against a running `node server.mjs` instance paired with `hono-open-api` before opening a PR or claiming a user-facing feature is complete.

---

## The Verification Loop

```mermaid
flowchart LR
    L[1. Launch] --> D[2. Doctor]
    D --> Dr[3. Drive]
    Dr --> E[4. Evidence]
    E --> C[5. Cleanup]
```

### Configuration (Optional Environment Overrides)

| Variable               | Default                 | Purpose                                                   |
| :--------------------- | :---------------------- | :-------------------------------------------------------- |
| `VERIFY_PORT` / `PORT` | `3000`                  | Loopback port bound by `node server.mjs`                  |
| `VERIFY_HOST`          | `127.0.0.1`             | Loopback bind host                                        |
| `API_INTERNAL_URL`     | `http://127.0.0.1:9999` | Upstream `hono-open-api` base URL for SSR + reverse proxy |
| `VERIFY_EMAIL`         | `member@example.com`    | Test account email for authenticated feature flows        |
| `VERIFY_PASSWORD`      | `password123`           | Test account password for authenticated feature flows     |
| `VERIFY_READY_TIMEOUT` | `30`                    | Startup readiness wait timeout in seconds                 |

---

### Phase 1: Launch

Refuses double-driving if a recorded verification PID is already alive or the target port is occupied, builds `dist/server/server.js` via `pnpm build` when missing (or when `--build` is passed), launches `node server.mjs` in an isolated detached process group, records PID/PGID inside private state storage (`chmod 700`), and waits for `/health` and SSR HTML readiness (printing log tails on startup failure or timeout):

```bash
./.agents/skills/verify-tanstack-open-api/verify.sh launch
# Pass --build to force a fresh production build before starting:
./.agents/skills/verify-tanstack-open-api/verify.sh launch --build
```

### Phase 2: Doctor

Runs strictly read-only pre-flight checks (recorded PID liveness, `GET /health`, SSR HTML smoke check on `/showcase`, and read-only reverse-proxy connectivity to `GET /api/auth/get-session`) with zero mutating requests or application state writes:

```bash
./.agents/skills/verify-tanstack-open-api/verify.sh doctor
```

### Phase 3: Drive (5 Core Feature Flows)

Drives any single feature flow or `all` 5 flows documented under `features/`, storing session cookies strictly inside the private state directory (`chmod 600`, never copied into evidence bundles) and redacting sensitive headers/tokens from all logs:

```bash
./.agents/skills/verify-tanstack-open-api/verify.sh drive all
# Or drive a single feature flow:
./.agents/skills/verify-tanstack-open-api/verify.sh drive showcase-and-theming
```

1. **`showcase-and-theming`** (`features/showcase-and-theming.md`):
   - Verifies SSR render on `/showcase` (`<!DOCTYPE html>`, `Design System Showcase`, `theme-color` & `color-scheme` meta tags, synchronous anti-FOUC theme script).
   - Fetches the hashed `/assets/*.css` bundle and verifies `Cache-Control: ... immutable` plus theme preset and tactile tokens (`editorial-slate`, `neo-brutalist`, `shadow-tactile`).
2. **`auth-and-rbac`** (`features/auth-and-rbac.md`):
   - Verifies unauthenticated `GET /tasks` is intercepted by `src/routes/_app.tsx` and redirects to `/login?redirect=...`.
   - Verifies unauthenticated `GET /api/v1/me` returns `401`.
   - Authenticates via `/api/auth/sign-in/email` (with `/api/auth/sign-up/email` fallback), verifies `/api/auth/get-session` and `/api/v1/me`, and confirms authenticated SSR `GET /tasks` forwards the `cookie` header and renders HTTP 200 without redirect.
3. **`live-tasks`** (`features/live-tasks.md`):
   - Creates a task (`POST /api/v1/tasks`), lists tasks (`GET /api/v1/tasks`), probes `/api/v1/tasks/live` confirming `text/event-stream`, `X-Accel-Buffering: no`, and `init`/data frames, toggles completion (`PATCH /api/v1/tasks/{id}`), and deletes the test task (`DELETE /api/v1/tasks/{id}`).
4. **`files-upload-and-download`** (`features/files-upload-and-download.md`):
   - Exercises direct multipart upload (`POST /api/v1/files`), listing (`GET /api/v1/files`), byte-exact authenticated download (`GET /api/v1/files/{id}/download`), and cleanup (`DELETE /api/v1/files/{id}`).
   - Exercises 3-step presigned upload (`POST /api/v1/files/presign` -> direct cookie-free `PUT` to signed storage URL -> `POST /api/v1/files/{id}/complete`), byte-exact authenticated download, and cleanup.
5. **`observability-and-headers`** (`features/observability-and-headers.md`):
   - Verifies `/health` liveness and sends fresh `X-Request-Id` + W3C `traceparent` headers through the `/api/*` proxy, confirming structured `4xx` error envelopes and correlation ID propagation.

### Phase 4: Evidence

Each `drive` run writes a timestamped, gitignored evidence bundle under `.verification/<timestamp>/`:

- `.verification/<timestamp>/summary.md`: human-readable Markdown summary table across executed features.
- `.verification/<timestamp>/summary.tsv`: machine-parseable tab-separated status, duration, and notes rows.
- `.verification/<timestamp>/<feature>.log`: per-feature sanitized request/response trace (with `Set-Cookie`, `Cookie`, `Authorization`, and session tokens redacted).

Cookie jars remain isolated in `.verification/.state/cookies.jar` (`chmod 600`) and are never copied into evidence directories.

### Phase 5: Cleanup

Terminates **only** the recorded server process group (`SIGTERM` with graceful drain followed by `SIGKILL` fallback — never `pkill` or `killall` by process name), deletes private state and cookie jars, and preserves `.verification/<timestamp>/` evidence bundles:

```bash
./.agents/skills/verify-tanstack-open-api/verify.sh cleanup
```
