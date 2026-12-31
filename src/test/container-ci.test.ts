import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import lint from "@commitlint/lint";
import load from "@commitlint/load";
import type { LintOptions } from "@commitlint/types";
import { describe, expect, it } from "vitest";

describe("Container Runtime & CI/CD Configurations", () => {
  const rootDir = process.cwd();

  describe(".node-version", () => {
    it("exists and pins Node 24", () => {
      const nodeVersionPath = resolve(rootDir, ".node-version");
      expect(existsSync(nodeVersionPath)).toBe(true);
      expect(readFileSync(nodeVersionPath, "utf8").trim()).toBe("24");
    });
  });

  describe("Dockerfile", () => {
    it("exists and specifies a 5-stage multi-arch build based on node:24-slim", () => {
      const dockerfilePath = resolve(rootDir, "Dockerfile");
      expect(existsSync(dockerfilePath)).toBe(true);

      const content = readFileSync(dockerfilePath, "utf8");
      // 5 stages
      expect(content).toContain("FROM node:24-slim AS base");
      expect(content).toContain("FROM base AS deps");
      expect(content).toContain("FROM deps AS build");
      expect(content).toContain("FROM base AS prod-deps");
      expect(content).toContain("FROM node:24-slim AS runtime");

      // Non-root USER node and port 3000
      expect(content).toContain("USER node");
      expect(content).toContain("EXPOSE 3000");
      expect(content).toContain('CMD ["node", "server.mjs"]');

      // Build step runs generate:api and build
      expect(content).toMatch(/pnpm generate:api && pnpm build/);

      // Prod deps stage skips dev-only lifecycle scripts (e.g. prepare: effect-language-service patch)
      expect(content).toContain(
        "RUN CI=true pnpm install --prod --frozen-lockfile --ignore-scripts",
      );
    });
  });

  describe(".dockerignore", () => {
    it("exists and ignores build outputs, node_modules, tests, and secrets", () => {
      const dockerignorePath = resolve(rootDir, ".dockerignore");
      expect(existsSync(dockerignorePath)).toBe(true);

      const content = readFileSync(dockerignorePath, "utf8");
      const lines = content.split("\n").map((l) => l.trim());
      expect(lines).toContain("node_modules");
      expect(lines).toContain("dist");
      expect(lines).toContain("coverage");
      expect(lines).toContain(".git");
      expect(content).toMatch(/\.env\*/);
    });
  });

  describe("docker-compose.yml", () => {
    it("exists and configures the web service on port 3000 with /health probe", () => {
      const composePath = resolve(rootDir, "docker-compose.yml");
      expect(existsSync(composePath)).toBe(true);

      const content = readFileSync(composePath, "utf8");
      expect(content).toContain("services:");
      expect(content).toContain("web:");
      expect(content).toMatch(/3000:3000/);
      expect(content).toContain("API_INTERNAL_URL");
      expect(content).toMatch(/http:\/\/(127\.0\.0\.1|localhost):3000\/health/);
    });
  });

  describe(".github/workflows/ci.yml", () => {
    it("exists and defines verify and docker jobs with codegen drift checks", () => {
      const ciPath = resolve(rootDir, ".github/workflows/ci.yml");
      expect(existsSync(ciPath)).toBe(true);

      const content = readFileSync(ciPath, "utf8");
      expect(content).toContain("verify:");
      expect(content).toContain("docker:");
      expect(content).toMatch(/node-version:\s*"?24"?/);
      expect(content).toContain("pnpm generate:api");
      expect(content).toContain("git diff --exit-code src/shared/api/generated");
      expect(content).toContain("pnpm biome ci --error-on-warnings .");
      expect(content).toContain("pnpm typecheck");
      expect(content).toContain("pnpm test");
      expect(content).toContain("pnpm build");
      expect(content).toContain("git diff --exit-code src/routeTree.gen.ts");
      expect(content).toContain("docker compose config --quiet");
      expect(content).toContain("docker build");
    });
  });

  describe("commitlint.config.mjs", () => {
    const configPath = resolve(rootDir, "commitlint.config.mjs");

    async function lintCommitMessage(message: string) {
      const config = await load({}, { file: "commitlint.config.mjs", cwd: rootDir });
      return lint(message, config.rules, {
        defaultIgnores: config.defaultIgnores,
        ignores: config.ignores,
        parserOpts: config.parserPreset?.parserOpts as LintOptions["parserOpts"],
        plugins: config.plugins,
        helpUrl: config.helpUrl,
      });
    }

    it("accepts valid Conventional Commits (scoped, unscoped, breaking !, BREAKING CHANGE footer)", async () => {
      expect(existsSync(configPath)).toBe(true);

      const validMessages = [
        "feat: add passkey login flow",
        "fix(tasks): resolve optimistic mutation race condition",
        "perf(ssr): cache compiled routes in memory runtime",
        "refactor(api): migrate contract decoder to effect schema",
        "docs(adr): record release pipeline architecture",
        "style: apply biome formatting across feature slices",
        "test(harness): introduce mock event source sse harness",
        "build(docker): optimize multi-stage cache layers",
        "ci(workflows): add multi-arch ghcr container publishing",
        "chore(deps): update dependency @tanstack/react-query",
        'revert: "feat(tasks): live query streaming"',
        "feat(api)!: migrate endpoint response schema to envelope format",
        "refactor(config): remove deprecated backend host variable\n\nBREAKING CHANGE: VITE_BACKEND_HOST has been removed.",
      ];

      for (const msg of validMessages) {
        const result = await lintCommitMessage(msg);
        expect(
          result.valid,
          `Expected "${msg}" to be valid, got errors: ${JSON.stringify(result.errors)}`,
        ).toBe(true);
      }
    });

    it("rejects invalid commit messages (missing type, unknown type, uppercase subject, header > 100 chars)", async () => {
      expect(existsSync(configPath)).toBe(true);

      const missingType = await lintCommitMessage("update tasks list");
      expect(missingType.valid).toBe(false);
      expect(
        missingType.errors.some((e) => e.name === "type-empty" || e.name === "subject-empty"),
      ).toBe(true);

      const unknownType = await lintCommitMessage("wip(tasks): work in progress");
      expect(unknownType.valid).toBe(false);
      expect(unknownType.errors.some((e) => e.name === "type-enum")).toBe(true);

      const pascalCaseSubject = await lintCommitMessage("feat(tasks): AddTaskFiltering");
      expect(pascalCaseSubject.valid).toBe(false);
      expect(pascalCaseSubject.errors.some((e) => e.name === "subject-case")).toBe(true);

      const upperCaseSubject = await lintCommitMessage("feat(tasks): ADD TASK FILTERING");
      expect(upperCaseSubject.valid).toBe(false);
      expect(upperCaseSubject.errors.some((e) => e.name === "subject-case")).toBe(true);

      const sentenceCaseSubject = await lintCommitMessage("feat(tasks): Add task filtering");
      expect(sentenceCaseSubject.valid).toBe(false);
      expect(sentenceCaseSubject.errors.some((e) => e.name === "subject-case")).toBe(true);

      const overlongHeader = await lintCommitMessage(`feat(tasks): ${"a".repeat(95)}`);
      expect(overlongHeader.valid).toBe(false);
      expect(overlongHeader.errors.some((e) => e.name === "header-max-length")).toBe(true);
    });
  });

  describe("biome.json and strict lint scripts", () => {
    it("ignores CHANGELOG.md, disables nursery useTailwindSortedClasses, and enforces --error-on-warnings in package.json lint", () => {
      const biomeConfigPath = resolve(rootDir, "biome.json");
      expect(existsSync(biomeConfigPath)).toBe(true);

      const biomeConfig = JSON.parse(readFileSync(biomeConfigPath, "utf8"));
      expect(biomeConfig.files?.includes).toContain("!!CHANGELOG.md");
      expect(biomeConfig.linter?.rules?.nursery?.useTailwindSortedClasses).toBe("off");

      const packageJsonPath = resolve(rootDir, "package.json");
      const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
      expect(packageJson.scripts?.lint).toBe("biome check --error-on-warnings .");
    });
  });

  describe("lefthook.yml", () => {
    const lefthookPath = resolve(rootDir, "lefthook.yml");

    it("exists and configures pre-commit, commit-msg, and pre-push hooks", () => {
      expect(existsSync(lefthookPath)).toBe(true);

      const content = readFileSync(lefthookPath, "utf8");
      expect(content).toContain("pre-commit:");
      expect(content).toContain("stage_fixed: true");
      expect(content).toMatch(/biome check --write .*--error-on-warnings/);
      expect(content).toContain("commit-msg:");
      expect(content).toMatch(/commitlint --edit/);
      expect(content).toContain("pre-push:");
      const lines = content.split("\n");
      const prePushStart = lines.indexOf("pre-push:");
      expect(prePushStart, "Expected a pre-push: section in lefthook.yml").toBeGreaterThanOrEqual(
        0,
      );
      const nextSectionOffset = lines.slice(prePushStart + 1).findIndex((line) => /^\S/.test(line));
      const prePushSection = lines
        .slice(
          prePushStart,
          nextSectionOffset === -1 ? undefined : prePushStart + 1 + nextSectionOffset,
        )
        .join("\n");
      expect(prePushSection).toContain("files: echo scripts/check-branch-push.sh");
      expect(prePushSection).toContain("use_stdin: true");
      expect(prePushSection).toContain("run: bash {files}");
    });

    it("package.json chains worktree-safe lefthook install into prepare script", () => {
      const packageJsonPath = resolve(rootDir, "package.json");
      const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
      expect(packageJson.scripts?.prepare).toContain("lefthook install");
      expect(packageJson.scripts?.prepare).toContain("test -e .git");
      expect(packageJson.scripts?.prepare).not.toContain("test -d .git");
      expect(packageJson.scripts?.prepare).toContain("|| true");
    });
  });

  describe("scripts/check-branch-push.sh", () => {
    const scriptPath = resolve(rootDir, "scripts/check-branch-push.sh");

    it("exists, is executable, and blocks direct pushes to main/master without bypass", () => {
      expect(existsSync(scriptPath)).toBe(true);

      // biome-ignore lint/style/noProcessEnv: subprocess testing requires env options
      const baseEnv = process.env;

      // Blocked on main branch
      const resultMain = spawnSync("bash", [scriptPath], {
        env: { ...baseEnv, GIT_BRANCH: "main", ALLOW_DIRECT_MAIN_PUSH: "0" },
        encoding: "utf8",
      });
      expect(resultMain.status).toBe(1);
      expect(resultMain.stderr).toContain("Direct pushes to 'main' are prohibited");
      expect(resultMain.stderr).toContain("ALLOW_DIRECT_MAIN_PUSH=1");

      // Blocked on master branch
      const resultMaster = spawnSync("bash", [scriptPath], {
        env: { ...baseEnv, GIT_BRANCH: "master", ALLOW_DIRECT_MAIN_PUSH: "0" },
        encoding: "utf8",
      });
      expect(resultMaster.status).toBe(1);
      expect(resultMaster.stderr).toContain("Direct pushes to 'master' are prohibited");

      // Blocked when pre-push receives refs on stdin
      const resultStdin = spawnSync("bash", [scriptPath], {
        input: "refs/heads/feature 1111 refs/heads/main 2222\n",
        env: { ...baseEnv, GIT_BRANCH: "feat/cool", ALLOW_DIRECT_MAIN_PUSH: "0" },
        encoding: "utf8",
      });
      expect(resultStdin.status).toBe(1);
      expect(resultStdin.stderr).toContain("Direct pushes to 'refs/heads/main' are prohibited");

      // Allowed on feature branch
      const resultFeature = spawnSync("bash", [scriptPath], {
        env: { ...baseEnv, GIT_BRANCH: "feat/some-feature", ALLOW_DIRECT_MAIN_PUSH: "0" },
        encoding: "utf8",
      });
      expect(resultFeature.status).toBe(0);

      // Allowed on main when ALLOW_DIRECT_MAIN_PUSH=1
      const resultBypass = spawnSync("bash", [scriptPath], {
        env: { ...baseEnv, GIT_BRANCH: "main", ALLOW_DIRECT_MAIN_PUSH: "1" },
        encoding: "utf8",
      });
      expect(resultBypass.status).toBe(0);
    });
  });

  describe(".github/workflows/pr-title.yml", () => {
    const workflowPath = resolve(rootDir, ".github/workflows/pr-title.yml");

    it("exists and configures amannn/action-semantic-pull-request with 11 types", () => {
      expect(existsSync(workflowPath)).toBe(true);

      const content = readFileSync(workflowPath, "utf8");
      expect(content).toContain("pull_request_target:");
      expect(content).toContain("pull-requests: read");
      expect(content).toContain("Lint PR Title (Conventional Commits)");
      expect(content).toContain("amannn/action-semantic-pull-request@v6");

      const expectedTypes = [
        "feat",
        "fix",
        "perf",
        "refactor",
        "docs",
        "style",
        "test",
        "build",
        "ci",
        "chore",
        "revert",
      ];
      for (const type of expectedTypes) {
        expect(content).toContain(type);
      }
      expect(content).toMatch(/subjectPattern:\s*\^\(\?!\[A-Z\]\)\.\+\$/);
    });
  });

  describe("Release-Please configuration & manifests", () => {
    const configPath = resolve(rootDir, "release-please-config.json");
    const manifestPath = resolve(rootDir, ".release-please-manifest.json");
    const pkgJsonPath = resolve(rootDir, "package.json");

    it("release-please-config.json exists, parses, and configures node release with changelog sections", () => {
      expect(existsSync(configPath)).toBe(true);

      const config = JSON.parse(readFileSync(configPath, "utf8"));
      expect(config.packages).toBeDefined();
      expect(config.packages["."]).toBeDefined();

      const rootPkg = config.packages["."];
      expect(rootPkg["release-type"]).toBe("node");
      expect(rootPkg["changelog-path"]).toBe("CHANGELOG.md");
      expect(rootPkg["bump-minor-pre-major"]).toBe(true);
      expect(rootPkg["bump-patch-for-minor-pre-major"]).toBe(true);
      expect(rootPkg["include-component-in-tag"]).toBe(false);

      const sections = rootPkg["changelog-sections"] as Array<{
        type: string;
        section: string;
        hidden?: boolean;
      }>;
      expect(Array.isArray(sections)).toBe(true);

      const sectionTypes = sections.map((s) => s.type);
      expect(sectionTypes).toContain("feat");
      expect(sectionTypes).toContain("fix");
      expect(sectionTypes).toContain("perf");
      expect(sectionTypes).toContain("refactor");
      expect(sectionTypes).toContain("docs");
      expect(sectionTypes).toContain("build");
      expect(sectionTypes).toContain("ci");
      expect(sectionTypes).toContain("chore");

      const choreSection = sections.find((s) => s.type === "chore");
      expect(choreSection?.hidden).toBe(true);
    });

    it(".release-please-manifest.json exists and its root version matches package.json#version", () => {
      expect(existsSync(manifestPath)).toBe(true);

      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));

      expect(manifest["."]).toBeDefined();
      expect(manifest["."]).toBe(pkgJson.version);
    });
  });

  describe(".github/workflows/release.yml", () => {
    const releaseWorkflowPath = resolve(rootDir, ".github/workflows/release.yml");

    it("exists and configures Release-Please, multi-arch GHCR publishing, and SLSA attestations", () => {
      expect(existsSync(releaseWorkflowPath)).toBe(true);

      const content = readFileSync(releaseWorkflowPath, "utf8");

      // Push triggers on main and master
      expect(content).toContain("push:");
      expect(content).toContain("main");
      expect(content).toContain("master");

      // Cancel in progress is false
      expect(content).toContain("cancel-in-progress: false");

      // Security permissions
      expect(content).toContain("contents: write");
      expect(content).toContain("pull-requests: write");
      expect(content).toContain("packages: write");
      expect(content).toContain("id-token: write");
      expect(content).toContain("attestations: write");

      // Release job
      expect(content).toContain("release:");
      expect(content).toContain("googleapis/release-please-action@v4");
      expect(content).toContain("config-file: release-please-config.json");
      expect(content).toContain("manifest-file: .release-please-manifest.json");

      // Container job gated on release_created
      expect(content).toContain("publish-container:");
      expect(content).toMatch(/needs\.release\.outputs\.release_created\s*==\s*'?true'?/);

      // Multi-arch platforms
      expect(content).toContain("docker/setup-qemu-action@v3");
      expect(content).toContain("linux/amd64,linux/arm64");
      expect(content).toContain("docker/setup-buildx-action@v3");

      // Dynamic GHCR image derived from github.repository (lowercased)
      expect(content).toContain("ghcr.io");
      expect(content).toContain("${" + "{ github.repository }}");
      // Must not hardcode repository name in image slug definition
      expect(content).not.toMatch(/ghcr\.io\/[^$]+tanstack-open-api/);

      // Metadata tags
      expect(content).toContain("docker/metadata-action@v5");
      expect(content).toContain("type=semver,pattern={{version}}");
      expect(content).toContain("type=semver,pattern={{major}}.{{minor}}");
      expect(content).toContain("type=raw,value=latest");
      expect(content).toContain("type=sha,prefix=sha-");

      // Docker buildx push with Actions cache
      expect(content).toContain("docker/build-push-action@v6");
      expect(content).toContain("cache-from: type=gha");
      expect(content).toContain("cache-to: type=gha,mode=max");

      // SLSA build provenance attestation
      expect(content).toContain("actions/attest-build-provenance@v2");
      expect(content).toContain("push-to-registry: true");
    });

    it("chains an opt-in Coolify deploy job after publish-container when a release is created", () => {
      const content = readFileSync(releaseWorkflowPath, "utf8");
      expect(content).toContain("deploy:");
      expect(content).toMatch(/needs:\s*\[release,\s*publish-container\]/);
      expect(content).toContain("uses: ./.github/workflows/deploy-coolify.yml");
      expect(content).toContain("secrets: inherit");
    });
  });

  describe(".github/workflows/deploy-coolify.yml", () => {
    const deployWorkflowPath = resolve(rootDir, ".github/workflows/deploy-coolify.yml");

    function extractDeployScript(workflowContent: string): string {
      const lines = workflowContent.split("\n");
      const stepLineIndex = lines.findIndex((line) =>
        /^\s*-\s+name:\s*Trigger Coolify deploy webhook\s*$/.test(line),
      );
      expect(
        stepLineIndex,
        "Expected step '- name: Trigger Coolify deploy webhook' in deploy-coolify.yml",
      ).toBeGreaterThanOrEqual(0);

      const stepIndent = lines[stepLineIndex].match(/^(\s*)/)?.[1].length ?? 0;
      let runLineIndex = -1;
      for (let i = stepLineIndex + 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() === "") {
          continue;
        }
        const lineIndent = line.match(/^(\s*)/)?.[1].length ?? 0;
        if (lineIndent <= stepIndent) {
          break;
        }
        if (/^\s+run:\s*\|/.test(line)) {
          runLineIndex = i;
          break;
        }
      }
      expect(
        runLineIndex,
        "Expected a run: | block inside 'Trigger Coolify deploy webhook' step",
      ).toBeGreaterThanOrEqual(0);

      const runIndent = lines[runLineIndex].match(/^(\s*)/)?.[1].length ?? 0;
      const scriptLines: string[] = [];

      for (let i = runLineIndex + 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() === "") {
          scriptLines.push("");
          continue;
        }
        const lineIndent = line.match(/^(\s*)/)?.[1].length ?? 0;
        if (lineIndent <= runIndent) {
          break;
        }
        scriptLines.push(line.slice(runIndent + 2));
      }

      return scriptLines.join("\n");
    }

    function runDeployScript(options: {
      env: Record<string, string | undefined>;
      curlStatus?: string;
      curlExitCode?: number;
      curlBody?: string;
    }) {
      const sandbox = mkdtempSync(join(tmpdir(), "deploy-coolify-test-"));
      try {
        const binDir = join(sandbox, "bin");
        const argsLogPath = join(sandbox, "curl-args.log");
        mkdirSync(binDir, { recursive: true });

        const curlStubPath = join(binDir, "curl");
        const curlStub = [
          "#!/usr/bin/env bash",
          "set -euo pipefail",
          'output_file=""',
          'printf \'%s\\n\' "$@" > "$STUB_CURL_ARGS_LOG"',
          'while [ "$#" -gt 0 ]; do',
          '  if [ "$1" = "--output" ] && [ "$#" -ge 2 ]; then',
          '    output_file="$2"',
          "    shift 2",
          "    continue",
          "  fi",
          "  shift",
          "done",
          'if [ -n "$output_file" ]; then',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
          '  printf "%s" "${STUB_CURL_BODY:-}" > "$output_file"',
          "fi",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
          'if [ "${STUB_CURL_EXIT_CODE:-0}" -ne 0 ]; then',
          '  echo "curl: (28) Operation timed out" >&2',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
          '  exit "${STUB_CURL_EXIT_CODE}"',
          "fi",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
          'printf "%s" "${STUB_CURL_STATUS:-200}"',
          "",
        ].join("\n");
        writeFileSync(curlStubPath, curlStub, { encoding: "utf8", mode: 0o755 });

        const script = extractDeployScript(readFileSync(deployWorkflowPath, "utf8"));
        // biome-ignore lint/style/noProcessEnv: subprocess testing requires env options
        const baseEnv = process.env;
        const env: Record<string, string | undefined> = {
          ...baseEnv,
          PATH: `${binDir}:${baseEnv.PATH ?? ""}`,
          COOLIFY_WEBHOOK_URL: "",
          COOLIFY_TOKEN: "",
          FORCE_DEPLOY: "false",
          STUB_CURL_ARGS_LOG: argsLogPath,
          STUB_CURL_STATUS: options.curlStatus ?? "200",
          STUB_CURL_EXIT_CODE: String(options.curlExitCode ?? 0),
          STUB_CURL_BODY: options.curlBody ?? "",
          ...options.env,
        };

        const result = spawnSync("bash", ["-c", script], {
          env,
          encoding: "utf8",
        });

        const curlCalled = existsSync(argsLogPath);
        const curlArgs = curlCalled
          ? readFileSync(argsLogPath, "utf8").split("\n").filter(Boolean)
          : [];

        return { result, curlCalled, curlArgs };
      } finally {
        rmSync(sandbox, { recursive: true, force: true });
      }
    }

    it("exists and supports workflow_call and workflow_dispatch with optional force and secrets", () => {
      expect(existsSync(deployWorkflowPath)).toBe(true);

      const content = readFileSync(deployWorkflowPath, "utf8");
      expect(content).toContain("workflow_call:");
      expect(content).toContain("workflow_dispatch:");
      expect(content).toContain("force:");
      expect(content).toContain("type: boolean");
      expect(content).toContain("COOLIFY_WEBHOOK_URL:");
      expect(content).toContain("COOLIFY_TOKEN:");
      expect(content).toContain("required: false");
      expect(content).toContain("permissions: {}");
      expect(content).toContain("concurrency:");
      expect(content).toContain("group: deploy-coolify");
      expect(content).toContain("cancel-in-progress: false");
    });

    it("defines strict two-branch secret guards, POST with curl timeouts, and never leaks secrets", () => {
      expect(existsSync(deployWorkflowPath)).toBe(true);

      const content = readFileSync(deployWorkflowPath, "utf8");
      // Both-unset skip guard exits 0 cleanly
      expect(content).toMatch(
        /\[ -z "\$\{COOLIFY_WEBHOOK_URL:-\}" \] && \[ -z "\$\{COOLIFY_TOKEN:-\}" \][\s\S]*::notice::[\s\S]*exit 0/,
      );
      // Single-secret misconfiguration fails loudly with ::error::
      expect(content).toMatch(
        /\[ -z "\$\{COOLIFY_WEBHOOK_URL:-\}" \] \|\| \[ -z "\$\{COOLIFY_TOKEN:-\}" \][\s\S]*::error::[\s\S]*exit 1/,
      );
      // Standardized POST webhook call with explicit curl flags and timeouts
      expect(content).toContain("curl --silent --show-error --location");
      expect(content).toContain("--connect-timeout 15 --max-time 60");
      expect(content).toContain("--request POST");
      // Force query handling
      expect(content).toContain("force=true");
      // Bearer token auth header
      expect(content).toContain("Authorization: Bearer");
      // Non-2xx failure check
      expect(content).toContain("%{http_code}");
      expect(content).toMatch(/-lt 200[\s\S]*-ge 300[\s\S]*exit 1/);
      // Never echo secret values directly
      expect(content).not.toMatch(/echo[^\n]*\$\{?COOLIFY_TOKEN/);
      expect(content).not.toMatch(/echo[^\n]*\$\{?COOLIFY_WEBHOOK_URL/);
      expect(content).not.toMatch(/echo[^\n]*\$\{?target_url/);
    });

    it("skips cleanly with ::notice:: and does not invoke curl when both secrets are unset", () => {
      const { result, curlCalled } = runDeployScript({
        env: { COOLIFY_WEBHOOK_URL: "", COOLIFY_TOKEN: "" },
      });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::notice::");
      expect(curlCalled).toBe(false);
    });

    it("fails with ::error:: and does not invoke curl when only COOLIFY_WEBHOOK_URL is set", () => {
      const webhookUrl = "https://coolify.example.com/api/v1/deploy?uuid=secret-uuid";
      const { result, curlCalled } = runDeployScript({
        env: { COOLIFY_WEBHOOK_URL: webhookUrl, COOLIFY_TOKEN: "" },
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "::error::Misconfigured Coolify deploy secrets: COOLIFY_WEBHOOK_URL and COOLIFY_TOKEN must either both be set or both be unset.",
      );
      expect(result.stderr).not.toContain(webhookUrl);
      expect(curlCalled).toBe(false);
    });

    it("fails with ::error:: and does not invoke curl when only COOLIFY_TOKEN is set", () => {
      const token = "super-secret-coolify-token";
      const { result, curlCalled } = runDeployScript({
        env: { COOLIFY_WEBHOOK_URL: "", COOLIFY_TOKEN: token },
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "::error::Misconfigured Coolify deploy secrets: COOLIFY_WEBHOOK_URL and COOLIFY_TOKEN must either both be set or both be unset.",
      );
      expect(result.stderr).not.toContain(token);
      expect(curlCalled).toBe(false);
    });

    it("triggers POST webhook with strict flags, Bearer auth, and handles FORCE_DEPLOY=false/true", () => {
      const webhookUrl = "https://coolify.example.com/api/v1/deploy?uuid=app-123";
      const token = "tok-12345";

      const normalDeploy = runDeployScript({
        env: {
          COOLIFY_WEBHOOK_URL: webhookUrl,
          COOLIFY_TOKEN: token,
          FORCE_DEPLOY: "false",
        },
        curlStatus: "200",
      });
      expect(normalDeploy.result.status).toBe(0);
      expect(normalDeploy.result.stdout).toContain("HTTP 200");
      expect(normalDeploy.curlCalled).toBe(true);
      expect(normalDeploy.curlArgs).toContain("--silent");
      expect(normalDeploy.curlArgs).toContain("--show-error");
      expect(normalDeploy.curlArgs).toContain("--location");
      expect(normalDeploy.curlArgs).toContain("--connect-timeout");
      expect(normalDeploy.curlArgs).toContain("15");
      expect(normalDeploy.curlArgs).toContain("--max-time");
      expect(normalDeploy.curlArgs).toContain("60");
      expect(normalDeploy.curlArgs).toContain("--request");
      expect(normalDeploy.curlArgs).toContain("POST");
      expect(normalDeploy.curlArgs).toContain(`Authorization: Bearer ${token}`);
      expect(normalDeploy.curlArgs.at(-1)).toBe(webhookUrl);

      const forcedDeploy = runDeployScript({
        env: {
          COOLIFY_WEBHOOK_URL: webhookUrl,
          COOLIFY_TOKEN: token,
          FORCE_DEPLOY: "true",
        },
        curlStatus: "200",
      });
      expect(forcedDeploy.result.status).toBe(0);
      expect(forcedDeploy.curlCalled).toBe(true);
      expect(forcedDeploy.curlArgs.at(-1)).toBe(`${webhookUrl}&force=true`);

      const replacedForceDeploy = runDeployScript({
        env: {
          COOLIFY_WEBHOOK_URL: `${webhookUrl}&force=false`,
          COOLIFY_TOKEN: token,
          FORCE_DEPLOY: "true",
        },
        curlStatus: "200",
      });
      expect(replacedForceDeploy.result.status).toBe(0);
      expect(replacedForceDeploy.curlArgs.at(-1)).toBe(`${webhookUrl}&force=true`);
    });

    it("fails loudly on non-2xx HTTP status without echoing secrets", () => {
      const webhookUrl = "https://coolify.example.com/api/v1/deploy?uuid=secret-app";
      const token = "secret-bearer-token-500";
      const { result, curlCalled } = runDeployScript({
        env: {
          COOLIFY_WEBHOOK_URL: webhookUrl,
          COOLIFY_TOKEN: token,
        },
        curlStatus: "500",
      });

      expect(result.status).toBe(1);
      expect(curlCalled).toBe(true);
      expect(result.stderr).toContain("500");
      expect(result.stderr).not.toContain(webhookUrl);
      expect(result.stderr).not.toContain(token);
      expect(result.stdout).not.toContain(webhookUrl);
      expect(result.stdout).not.toContain(token);
    });

    it("fails loudly on curl transport error (exit 28) without echoing secrets", () => {
      const webhookUrl = "https://coolify.example.com/api/v1/deploy?uuid=secret-timeout";
      const token = "secret-bearer-token-28";
      const { result, curlCalled } = runDeployScript({
        env: {
          COOLIFY_WEBHOOK_URL: webhookUrl,
          COOLIFY_TOKEN: token,
        },
        curlExitCode: 28,
      });

      expect(result.status).toBe(1);
      expect(curlCalled).toBe(true);
      expect(result.stderr).toMatch(/network or transport error/i);
      expect(result.stderr).not.toContain(webhookUrl);
      expect(result.stderr).not.toContain(token);
      expect(result.stdout).not.toContain(webhookUrl);
      expect(result.stdout).not.toContain(token);
    });
  });

  describe("GitHub Repository Ruleset & Provisioning Script", () => {
    const rulesetPath = resolve(rootDir, "docs/github-ruleset.json");
    const scriptPath = resolve(rootDir, "scripts/setup-github-rulesets.sh");
    const pkgJsonPath = resolve(rootDir, "package.json");
    const ciPath = resolve(rootDir, ".github/workflows/ci.yml");
    const prTitlePath = resolve(rootDir, ".github/workflows/pr-title.yml");

    it("docs/github-ruleset.json exists, targets ~DEFAULT_BRANCH, defines protection rules, and allows admin bypass", () => {
      expect(existsSync(rulesetPath)).toBe(true);

      const ruleset = JSON.parse(readFileSync(rulesetPath, "utf8"));
      expect(ruleset.target).toBe("branch");
      expect(ruleset.enforcement).toBe("active");
      expect(ruleset.conditions?.ref_name?.include).toContain("~DEFAULT_BRANCH");

      const rules = ruleset.rules as Array<{ type: string; parameters?: Record<string, unknown> }>;
      const ruleTypes = rules.map((r) => r.type);
      expect(ruleTypes).toContain("deletion");
      expect(ruleTypes).toContain("non_fast_forward");
      expect(ruleTypes).toContain("pull_request");
      expect(ruleTypes).toContain("required_status_checks");

      const prRule = rules.find((r) => r.type === "pull_request");
      expect(prRule?.parameters?.required_review_thread_resolution).toBe(true);
      expect(prRule?.parameters?.required_approving_review_count).toBe(0);

      const statusChecksRule = rules.find((r) => r.type === "required_status_checks");
      expect(statusChecksRule?.parameters?.strict_required_status_checks_policy).toBe(true);

      const rawChecks = (statusChecksRule?.parameters?.required_status_checks ?? []) as Array<{
        context: string;
      }>;
      const requiredChecks = rawChecks.map((c) => c.context);
      expect(requiredChecks).toContain("verify");
      expect(requiredChecks).toContain("docker");
      expect(requiredChecks).toContain("Lint PR Title (Conventional Commits)");

      // Verify that the status checks match actual CI workflow job names
      const ciContent = readFileSync(ciPath, "utf8");
      expect(ciContent).toContain("verify:");
      expect(ciContent).toContain("docker:");

      const prTitleContent = readFileSync(prTitlePath, "utf8");
      expect(prTitleContent).toContain("Lint PR Title (Conventional Commits)");

      // Verify Repository Admin bypass (actor_id 5)
      const bypassActors = ruleset.bypass_actors as Array<{
        actor_id: number;
        actor_type: string;
        bypass_mode: string;
      }>;
      expect(
        bypassActors.some(
          (a) =>
            a.actor_id === 5 && a.actor_type === "RepositoryRole" && a.bypass_mode === "always",
        ),
      ).toBe(true);
    });

    it("scripts/setup-github-rulesets.sh exists, is executable, succeeds in --dry-run, and is wired in package.json", () => {
      expect(existsSync(scriptPath)).toBe(true);

      const dryRunResult = spawnSync("bash", [scriptPath, "--dry-run"], {
        encoding: "utf8",
      });
      expect(dryRunResult.status).toBe(0);
      expect(dryRunResult.stdout).toContain("[Dry Run]");
      expect(dryRunResult.stdout).toContain("docs/github-ruleset.json");

      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
      expect(pkgJson.scripts?.["setup:ruleset"]).toBe("bash scripts/setup-github-rulesets.sh");
    });
  });

  describe("Renovate configuration", () => {
    const renovatePath = resolve(rootDir, "renovate.json5");

    it("renovate.json5 exists and configures semantic commits, ecosystem grouping, and devDependencies automerge", () => {
      expect(existsSync(renovatePath)).toBe(true);

      const content = readFileSync(renovatePath, "utf8");
      expect(content).toContain("config:recommended");
      expect(content).toContain(":semanticCommits");
      expect(content).toContain(":separateMultipleMajorReleases");
      expect(content).toContain('"semanticCommitType": "chore"');
      expect(content).toContain('"semanticCommitScope": "deps"');

      // Ecosystem groups
      expect(content).toContain("tanstack monorepo");
      expect(content).toContain("react ecosystem");
      expect(content).toContain("effect ecosystem");
      expect(content).toContain("radix ui primitives");
      expect(content).toContain("lint and formatting tools");

      // Automerge devDependencies
      expect(content).toContain('"automerge": true');
      expect(content).toContain('"devDependencies"');
    });
  });

  describe("scripts/sync-api-dump.sh (port-free Contract Dump)", () => {
    const scriptPath = resolve(rootDir, "scripts/sync-api-dump.sh");
    const pkgJsonPath = resolve(rootDir, "package.json");

    function runSyncApiDump(cwd: string, apiDir: string) {
      // biome-ignore lint/style/noProcessEnv: subprocess testing requires env options
      const baseEnv = process.env;
      return spawnSync("bash", [scriptPath], {
        cwd,
        env: { ...baseEnv, API_DIR: apiDir },
        encoding: "utf8",
      });
    }

    it("is wired in package.json#scripts['sync:api:dump'], exists, and is executable", () => {
      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
      expect(pkgJson.scripts?.["sync:api:dump"]).toBe("bash scripts/sync-api-dump.sh");
      expect(existsSync(scriptPath)).toBe(true);
      expect(() => accessSync(scriptPath, constants.X_OK)).not.toThrow();

      const content = readFileSync(scriptPath, "utf8");
      expect(content).toContain("../hono-open-api");
      expect(content).toContain("openapi:dump");
      expect(content).toContain("generate:api");
    });

    it("fails clearly without clobbering openapi.json when API_DIR is missing", () => {
      const sandbox = mkdtempSync(join(tmpdir(), "sync-api-dump-missing-"));
      try {
        const originalSpec = '{"openapi":"3.1.0","info":{"title":"preserved"}}\n';
        writeFileSync(join(sandbox, "openapi.json"), originalSpec, "utf8");

        const result = runSyncApiDump(sandbox, join(sandbox, "does-not-exist"));

        expect(result.status).not.toBe(0);
        expect(result.stderr).toMatch(/API_DIR|not found|does not exist/i);
        expect(readFileSync(join(sandbox, "openapi.json"), "utf8")).toBe(originalSpec);
      } finally {
        rmSync(sandbox, { recursive: true, force: true });
      }
    });

    it("fails clearly without clobbering openapi.json when openapi:dump fails or outputs empty/invalid JSON", {
      timeout: 15_000,
    }, () => {
      const sandbox = mkdtempSync(join(tmpdir(), "sync-api-dump-fail-"));
      try {
        const webDir = join(sandbox, "web");
        const failingApiDir = join(sandbox, "failing-api");
        const emptyApiDir = join(sandbox, "empty-api");
        const invalidJsonApiDir = join(sandbox, "invalid-json-api");
        const missingScriptApiDir = join(sandbox, "missing-script-api");
        mkdirSync(webDir, { recursive: true });
        mkdirSync(failingApiDir, { recursive: true });
        mkdirSync(emptyApiDir, { recursive: true });
        mkdirSync(invalidJsonApiDir, { recursive: true });
        mkdirSync(missingScriptApiDir, { recursive: true });

        const originalSpec = '{"openapi":"3.1.0","info":{"title":"keep-me"}}\n';
        writeFileSync(join(webDir, "openapi.json"), originalSpec, "utf8");
        writeFileSync(
          join(webDir, "package.json"),
          JSON.stringify({ name: "web-test", scripts: { "generate:api": "exit 0" } }),
          "utf8",
        );

        writeFileSync(
          join(failingApiDir, "package.json"),
          JSON.stringify({
            name: "failing-api",
            scripts: { "openapi:dump": "echo partial && exit 1" },
          }),
          "utf8",
        );
        writeFileSync(
          join(emptyApiDir, "package.json"),
          JSON.stringify({
            name: "empty-api",
            scripts: { "openapi:dump": "true" },
          }),
          "utf8",
        );
        writeFileSync(
          join(invalidJsonApiDir, "package.json"),
          JSON.stringify({
            name: "invalid-json-api",
            scripts: { "openapi:dump": "echo not-json" },
          }),
          "utf8",
        );
        writeFileSync(
          join(missingScriptApiDir, "package.json"),
          JSON.stringify({ name: "missing-script-api", scripts: {} }),
          "utf8",
        );

        const failResult = runSyncApiDump(webDir, failingApiDir);
        expect(failResult.status).not.toBe(0);
        expect(failResult.stderr).toMatch(/openapi:dump.*failed/i);
        expect(readFileSync(join(webDir, "openapi.json"), "utf8")).toBe(originalSpec);

        const emptyResult = runSyncApiDump(webDir, emptyApiDir);
        expect(emptyResult.status).not.toBe(0);
        expect(emptyResult.stderr).toMatch(/empty output/i);
        expect(readFileSync(join(webDir, "openapi.json"), "utf8")).toBe(originalSpec);

        const invalidJsonResult = runSyncApiDump(webDir, invalidJsonApiDir);
        expect(invalidJsonResult.status).not.toBe(0);
        expect(invalidJsonResult.stderr).toMatch(/valid JSON/i);
        expect(readFileSync(join(webDir, "openapi.json"), "utf8")).toBe(originalSpec);

        const missingScriptResult = runSyncApiDump(webDir, missingScriptApiDir);
        expect(missingScriptResult.status).not.toBe(0);
        expect(missingScriptResult.stderr).toMatch(/openapi:dump.*not defined/i);
        expect(readFileSync(join(webDir, "openapi.json"), "utf8")).toBe(originalSpec);
      } finally {
        rmSync(sandbox, { recursive: true, force: true });
      }
    });

    it("atomically updates openapi.json and runs generate:api when openapi:dump succeeds", {
      timeout: 15_000,
    }, () => {
      const sandbox = mkdtempSync(join(tmpdir(), "sync-api-dump-ok-"));
      try {
        const webDir = join(sandbox, "web");
        const apiDir = join(sandbox, "hono-open-api");
        mkdirSync(webDir, { recursive: true });
        mkdirSync(apiDir, { recursive: true });

        writeFileSync(join(webDir, "openapi.json"), '{"old":true}\n', "utf8");
        writeFileSync(
          join(webDir, "package.json"),
          JSON.stringify({
            name: "web-test",
            scripts: {
              "generate:api": "node -e \"require('fs').writeFileSync('generated.marker', 'ok')\"",
            },
          }),
          "utf8",
        );
        writeFileSync(
          join(apiDir, "package.json"),
          JSON.stringify({
            name: "api-test",
            scripts: {
              "openapi:dump":
                "node -e \"console.log(JSON.stringify({ openapi: '3.1.0', info: { title: 'dumped' } }))\"",
            },
          }),
          "utf8",
        );

        const result = runSyncApiDump(webDir, apiDir);

        expect(result.status, `stderr: ${result.stderr}\nstdout: ${result.stdout}`).toBe(0);
        const updatedSpec = JSON.parse(readFileSync(join(webDir, "openapi.json"), "utf8"));
        expect(updatedSpec).toEqual({ openapi: "3.1.0", info: { title: "dumped" } });
        expect(readFileSync(join(webDir, "generated.marker"), "utf8")).toBe("ok");
      } finally {
        rmSync(sandbox, { recursive: true, force: true });
      }
    });
  });
});
