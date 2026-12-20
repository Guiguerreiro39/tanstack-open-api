# Agent Environment & Friction Notes (GEMINI.md)

## Recurring Friction & Guardrails

### 1. GitHub CLI GraphQL Warnings on Projects

- **Issue**: Standard `gh issue view <id>` and `gh pr edit <id>` commands fail with exit code 1 due to GitHub deprecating classic Project Cards GraphQL endpoints (`repository.pullRequest.projectCards`).
- **Remedy**: Always pass explicit JSON fields (e.g. `gh issue view <id> --json number,title,body`) or use REST calls via `gh api -X PATCH repos/:owner/:repo/pulls/<id> -f body=...`.

### 2. Cross-Layer Session Access in Feature-Sliced Design

- **Issue**: Components in `src/shared/ui/` (such as `<Can />`) cannot import `authSessionQueryOptions` from `src/features/auth/api/session.ts` without violating Biome's `style/noRestrictedImports` rule. Defining a local in-memory `queryFn` clobbers React Query's default network query function on `["auth", "session"]`.
- **Remedy**: Use the bridge pattern in `src/shared/lib/auth-session-bridge.ts`. The feature layer registers query options on module load, and shared components subscribe via the bridge or `useSyncExternalStore`.

### 3. TanStack Form Concurrent Submission Race

- **Issue**: TanStack Form does not prevent concurrent `handleSubmit()` triggers if double-clicked or submitted via rapid Enter keypresses before `isSubmitting` disables the button.
- **Remedy**: `useAppForm` in `src/shared/ui/form.tsx` wraps `handleSubmit` and `onSubmit` with a submission ref to drop reentrant submissions while one is in flight.

### 4. Realtime Mutation Buffer Settle Timing

- **Issue**: React Query's `mutationCache.subscribe` emits a success event synchronously when the mutation promise resolves, immediately before hook-level `onSuccess` updates the query cache. If the buffered SSE snapshot is flushed synchronously, it overwrites the cache before `onSuccess` can swap the optimistic ID for the server ID.
- **Remedy**: Flush buffered SSE snapshots inside a `queueMicrotask` callback so `onSuccess` runs first, and preserve non-optimistic items present in the cache that are not yet in the incoming snapshot.

### 5. Client Hydration Entry for React 19 Error Hooks

- **Issue**: TanStack Start uses a default internal hydration script when `src/client.tsx` is missing, which silently bypasses React 19's `onUncaughtError`, `onCaughtError`, and `onRecoverableError` hooks.
- **Remedy**: Maintain `src/client.tsx` with `hydrateRoot(document, <StartClient />, { onUncaughtError, onCaughtError, onRecoverableError })` wired to `observability.captureReactError`.

### 6. Git Hooks in Containerized Environments & Worktrees (`lefthook install` in `prepare`)

- **Issue**: Running `lefthook install` directly in `package.json#scripts.prepare` fails inside Docker builds (`node:24-slim` during `pnpm install --frozen-lockfile`) because `.git` is omitted via `.dockerignore` and the `git` binary is not installed, causing `Error: exec: "git": executable file not found in $PATH`. Conversely, guarding with a directory-only check skips Git worktrees because `.git` is a pointer file there.
- **Remedy**: Guard `lefthook install` with `(test -e .git && lefthook install || true)` in `package.json#scripts.prepare` so hooks install automatically in both standard clones and Git worktrees while gracefully skipping in Docker builds and headless non-git environments.

### 7. Release-Please `CHANGELOG.md` vs Biome CI

- **Issue**: Google Release-Please generates and updates `CHANGELOG.md` with Markdown list syntax (`* **scope:**`) that Biome's formatter flags as formatting/lint errors, breaking automated Release PR checks when CI runs `pnpm biome ci --error-on-warnings .`.
- **Remedy**: Keep `"!!CHANGELOG.md"` in `biome.json#files.includes` so Biome ignores the generated changelog while continuing to enforce `--error-on-warnings` across all source and config files.

### 8. Regenerating TanStack Router `src/routeTree.gen.ts`

- **Issue**: Running the standalone `tsr generate` CLI (`@tanstack/router-cli`) instead of Vite's `@tanstack/router-plugin` can emit route tree output that diverges from `vite.config.ts` formatting/options and fails CI's `git diff --exit-code src/routeTree.gen.ts` check.
- **Remedy**: Always regenerate `src/routeTree.gen.ts` by running `pnpm build` (or `pnpm dev`), never standalone `tsr generate`, and verify `git diff --exit-code src/routeTree.gen.ts` is clean before committing.

### 9. Offline & Sandboxed Corepack Fallbacks

- **Issue**: `package.json#packageManager` pins `pnpm@10.19.0`. In offline or network-restricted agent sandboxes where Corepack has not cached that exact tarball, running `pnpm` via a Corepack shim can hang or fail attempting to contact `registry.npmjs.org`.
- **Remedy**: Use the locally installed `pnpm` binary directly (or ensure the `pnpm@10.19.0` Corepack cache is populated ahead of time and set `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`), and avoid modifying `packageManager` to work around local sandbox restrictions.
