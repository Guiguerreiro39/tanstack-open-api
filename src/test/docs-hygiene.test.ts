import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

function collectMarkdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      return collectMarkdownFiles(fullPath);
    }
    if (entry.isFile() && entry.name.endsWith(".md")) {
      return [fullPath];
    }
    return [];
  });
}

function extractBacktickedRoutePaths(markdown: string): string[] {
  const withoutFencedBlocks = markdown.replace(/```[\s\S]*?```/g, "");
  const matches: string[] = [];
  const inlineRouteRegex = /`(src\/routes\/[^`\s]+)`/g;

  for (const match of withoutFencedBlocks.matchAll(inlineRouteRegex)) {
    const candidate = match[1];
    if (
      candidate.endsWith("/") ||
      candidate.includes("*") ||
      candidate.includes("<") ||
      candidate.includes(">") ||
      candidate.includes("...")
    ) {
      continue;
    }
    matches.push(candidate);
  }

  return matches;
}

describe("Documentation Suite & Verification Skill Hygiene", () => {
  const rootDir = process.cwd();

  describe("Root README.md", () => {
    const readmePath = resolve(rootDir, "README.md");

    it("exists and has fewer than 120 lines", () => {
      expect(existsSync(readmePath)).toBe(true);
      const content = readFileSync(readmePath, "utf8");
      const lines = content.split("\n");
      expect(lines.length).toBeLessThan(120);
    });

    it("contains value proposition paired with hono-open-api", () => {
      const content = readFileSync(readmePath, "utf8");
      expect(content).toContain("TanStack Start");
      expect(content).toContain("React 19");
      expect(content).toContain("Effect");
      expect(content).toContain("OpenAPI");
      expect(content).toContain("hono-open-api");
    });

    it("contains tech stack highlights", () => {
      const content = readFileSync(readmePath, "utf8");
      expect(content).toMatch(/TanStack (Start|Router|Query|Form)/);
      expect(content).toContain("Better Auth");
      expect(content).toContain("Tailwind");
      expect(content).toContain("shadcn/ui");
      expect(content).toContain("Biome");
      expect(content).toContain("MSW");
      expect(content).toMatch(/Sentry|Datadog/);
    });

    it("contains quickstart commands", () => {
      const content = readFileSync(readmePath, "utf8");
      expect(content).toContain("pnpm install");
      expect(content).toContain("pnpm dev");
      expect(content).toContain("pnpm test");
      expect(content).toContain("pnpm build");
    });

    it("contains project scripts table with all primary scripts", () => {
      const content = readFileSync(readmePath, "utf8");
      const requiredScripts = [
        "dev",
        "build",
        "start",
        "serve",
        "typecheck",
        "lint",
        "lint:fix",
        "test",
        "test:unit",
        "test:server",
        "test:watch",
        "test:coverage",
        "generate:api",
        "sync:api",
        "sync:api:dump",
        "setup:ruleset",
      ];
      for (const script of requiredScripts) {
        expect(content).toContain(`\`${script}\``);
      }
    });

    it("contains route and feature slice architecture map", () => {
      const content = readFileSync(readmePath, "utf8");
      expect(content).toContain("_app");
      expect(content).toContain("tasks");
      expect(content).toContain("files");
      expect(content).toContain("showcase");
      expect(content).toContain("login");
    });
  });

  describe("docs/architecture.md", () => {
    const archPath = resolve(rootDir, "docs/architecture.md");

    it("exists and references all ADRs (ADR-0001 through ADR-0010)", () => {
      expect(existsSync(archPath)).toBe(true);
      const content = readFileSync(archPath, "utf8");
      for (let i = 1; i <= 10; i++) {
        const adrNum = String(i).padStart(4, "0");
        expect(content).toContain(`ADR-${adrNum}`);
      }
    });

    it("documents runtime composition and per-request isolation", () => {
      const content = readFileSync(archPath, "utf8");
      expect(content).toContain("getRouter");
      expect(content).toContain("createAppRuntime");
      expect(content).toMatch(/RouterAppContext|Composition Root/i);
    });

    it("documents FSD layer hierarchy and unidirectional DAG", () => {
      const content = readFileSync(archPath, "utf8");
      expect(content).toContain("app");
      expect(content).toContain("routes");
      expect(content).toContain("features");
      expect(content).toContain("shared");
    });

    it("documents Orval dual-target generation and Effect contracts", () => {
      const content = readFileSync(archPath, "utf8");
      expect(content).toContain("defineContract");
      expect(content).toContain("@orval/effect");
      expect(content).toContain("Data.TaggedError");
    });

    it("documents Better Auth isomorphic SSR header forwarding and route guards", () => {
      const content = readFileSync(archPath, "utf8");
      expect(content).toContain("authSessionQueryOptions");
      expect(content).toContain("_app.tsx");
      expect(content).toMatch(/cookie|authorization/i);
    });

    it("documents Realtime SSE live query and mutation buffering", () => {
      const content = readFileSync(archPath, "utf8");
      expect(content).toContain("useLiveQuery");
      expect(content).toContain("/api/v1/tasks/live");
      expect(content).toContain('["tasks", "mutation"]');
    });

    it("documents ObservabilityPort and trace correlation headers", () => {
      const content = readFileSync(archPath, "utf8");
      expect(content).toContain("ObservabilityPort");
      expect(content).toContain("traceparent");
      expect(content).toContain("X-Request-Id");
    });

    it("documents single-source design tokens and tactile elevation", () => {
      const content = readFileSync(archPath, "utf8");
      expect(content).toContain("shadow-tactile");
      expect(content).toContain("interactive-tactile");
      expect(content).toContain("src/styles/theme.css");
    });
  });

  describe("docs/development.md", () => {
    const devPath = resolve(rootDir, "docs/development.md");

    it("exists and describes the 3 local development modes", () => {
      expect(existsSync(devPath)).toBe(true);
      const content = readFileSync(devPath, "utf8");
      expect(content).toMatch(/mock mode/i);
      expect(content).toContain("9999");
      expect(content).toMatch(/docker compose|container/i);
    });

    it("contains all 4 template onboarding playbooks", () => {
      const content = readFileSync(devPath, "utf8");
      expect(content).toMatch(/Bootstrap|Rebrand/i);
      expect(content).toMatch(/Restyle|Theme/i);
      expect(content).toMatch(/Contract Sync|OpenAPI Contract Sync/i);
      expect(content).toMatch(/Demo-Slice Pruning|Pruning/i);
    });

    it("contains the 7-step checklist for scaffolding a new feature slice", () => {
      const content = readFileSync(devPath, "utf8");
      expect(content).toMatch(/scaffold(ing)?/i);
      // Verify step references or list of 7 steps
      expect(content).toContain("Step 1");
      expect(content).toContain("Step 7");
    });

    it("contains testing guide covering boundaries and test harness", () => {
      const content = readFileSync(devPath, "utf8");
      expect(content).toContain("Vitest");
      expect(content).toContain("test:unit");
      expect(content).toContain("test:server");
      expect(content).toContain("MSW");
      expect(content).toContain("MockEventSource");
      expect(content).toContain("MockXMLHttpRequest");
    });

    it("contains environment variables reference table", () => {
      const content = readFileSync(devPath, "utf8");
      expect(content).toContain("ClientEnvSchema");
      expect(content).toContain("ServerEnvSchema");
      expect(content).toContain("VITE_API_URL");
      expect(content).toContain("API_INTERNAL_URL");
    });

    it("documents port-free sync:api:dump, Coolify Compose integration, and full-stack Compose + Playwright E2E pattern", () => {
      const content = readFileSync(devPath, "utf8");
      expect(content).toContain("sync:api:dump");
      expect(content).toContain("API_DIR");
      expect(content).toContain("Coolify");
      expect(content).toContain("COOLIFY_WEBHOOK_URL");
      expect(content).toContain("COOLIFY_TOKEN");
      expect(content).toContain("Playwright");
      expect(content).toMatch(/Compose.*Playwright|Playwright.*E2E/i);
    });
  });

  describe("Coding Standards & Agent Instructions", () => {
    const standardsPath = resolve(rootDir, "CODING_STANDARDS.md");
    const agentsPath = resolve(rootDir, "AGENTS.md");

    it("CODING_STANDARDS.md exists and covers all 5 stateful-UI judgement rules", () => {
      expect(existsSync(standardsPath)).toBe(true);
      const content = readFileSync(standardsPath, "utf8");
      expect(content).toMatch(/route.*search-param|identity transition/i);
      expect(content).toContain("validateSearch");
      expect(content).toMatch(/coerc/i);
      expect(content).toMatch(/deferred-mutation.*undo|undo store/i);
      expect(content).toMatch(/modal.*keyboard|keyboard.*stacking/i);
      expect(content).toMatch(/listbox.*pointer.*focus|pointer focus/i);
    });

    it("AGENTS.md links CODING_STANDARDS.md and aligns with Biome strict linting", () => {
      expect(existsSync(agentsPath)).toBe(true);
      const content = readFileSync(agentsPath, "utf8");
      expect(content).toContain("CODING_STANDARDS.md");
      expect(content).not.toContain("sort imports and Tailwind classes with Biome");
    });

    it("docs/agents/issue-tracker.md documents REST PR patching and clean Markdown spec export", () => {
      const trackerPath = resolve(rootDir, "docs/agents/issue-tracker.md");
      expect(existsSync(trackerPath)).toBe(true);
      const content = readFileSync(trackerPath, "utf8");
      expect(content).toContain("gh api -X PATCH");
      expect(content).toContain("--jq .body");
    });

    it("GEMINI.md documents worktree hooks, CHANGELOG vs Biome, pnpm build vs tsr generate, and offline Corepack", () => {
      const geminiPath = resolve(rootDir, "GEMINI.md");
      expect(existsSync(geminiPath)).toBe(true);
      const content = readFileSync(geminiPath, "utf8");
      expect(content).toContain("test -e .git");
      expect(content).not.toContain("test -d .git");
      expect(content).toContain("CHANGELOG.md");
      expect(content).toContain("!!CHANGELOG.md");
      expect(content).toContain("pnpm build");
      expect(content).toContain("tsr generate");
      expect(content).toMatch(/Corepack/i);
    });

    it("GLOSSARY.md defines Coding Standards, Contract Dump, and Verification Harness", () => {
      const glossaryPath = resolve(rootDir, "GLOSSARY.md");
      expect(existsSync(glossaryPath)).toBe(true);
      const content = readFileSync(glossaryPath, "utf8");
      expect(content).toContain("**Coding Standards**:");
      expect(content).toContain("**Contract Dump**:");
      expect(content).toContain("**Verification Harness**:");
    });

    it("ADR-0008 documents split Vitest unit/server projects and executable verify.sh Verification Harness", () => {
      const adr0008 = readFileSync(
        resolve(rootDir, "docs/adr/0008-testing-strategy-and-runtime-verification.md"),
        "utf8",
      );
      expect(adr0008).toContain("test:unit");
      expect(adr0008).toContain("test:server");
      expect(adr0008).toContain("verify.sh");
      expect(adr0008).toContain("Verification Harness");
      expect(adr0008).toContain("Bash 3.2");
    });

    it(".gitignore excludes .verification/ evidence directories", () => {
      const gitignore = readFileSync(resolve(rootDir, ".gitignore"), "utf8");
      expect(gitignore).toMatch(/^\.verification\/?$/m);
    });

    it("ADR-0009 and ADR-0010 document strict Biome CI, Contract Dump, worktree hooks, and Coolify deploy", () => {
      const adr0009 = readFileSync(
        resolve(rootDir, "docs/adr/0009-biome-ci-pipeline-and-container-runtime.md"),
        "utf8",
      );
      expect(adr0009).toContain("--error-on-warnings");
      expect(adr0009).toContain("!!CHANGELOG.md");
      expect(adr0009).toContain("useTailwindSortedClasses");
      expect(adr0009).toContain(".node-version");
      expect(adr0009).toContain('source("../")');
      expect(adr0009).toContain("sync:api:dump");

      const adr0010 = readFileSync(
        resolve(rootDir, "docs/adr/0010-release-pipeline-and-git-governance.md"),
        "utf8",
      );
      expect(adr0010).toContain("test -e .git");
      expect(adr0010).toContain("!!CHANGELOG.md");
      expect(adr0010).toContain("deploy-coolify.yml");
      expect(adr0010).toContain("COOLIFY_WEBHOOK_URL");
    });
  });

  describe("Runtime Verification Skill (.agents/skills/verify-tanstack-open-api/)", () => {
    const skillPath = resolve(rootDir, ".agents/skills/verify-tanstack-open-api/SKILL.md");
    const featuresDir = resolve(rootDir, ".agents/skills/verify-tanstack-open-api/features");

    it("SKILL.md exists with valid frontmatter and execution steps", () => {
      expect(existsSync(skillPath)).toBe(true);
      const content = readFileSync(skillPath, "utf8");
      expect(content).toMatch(/name:\s*verify-tanstack-open-api/);
      expect(content).toMatch(/description:/);
      expect(content).toContain("Launch");
      expect(content).toContain("Doctor");
      expect(content).toContain("Drive");
      expect(content).toContain("Evidence");
      expect(content).toContain("Cleanup");
    });

    it("SKILL.md references all 5 core feature flows", () => {
      const content = readFileSync(skillPath, "utf8");
      expect(content).toContain("showcase-and-theming");
      expect(content).toContain("auth-and-rbac");
      expect(content).toContain("live-tasks");
      expect(content).toContain("files-upload-and-download");
      expect(content).toContain("observability-and-headers");
    });

    it("SKILL.md invokes verify.sh for launch, doctor, drive, and cleanup", () => {
      const content = readFileSync(skillPath, "utf8");
      expect(content).toContain("verify.sh");
      expect(content).toContain("verify.sh launch");
      expect(content).toContain("verify.sh doctor");
      expect(content).toContain("verify.sh drive");
      expect(content).toContain("verify.sh cleanup");
    });

    it("verify.sh exists, is executable, passes bash -n, and obeys Bash 3.2 & PID-group hygiene", () => {
      const verifyScriptPath = resolve(
        rootDir,
        ".agents/skills/verify-tanstack-open-api/verify.sh",
      );
      expect(existsSync(verifyScriptPath)).toBe(true);

      const mode = statSync(verifyScriptPath).mode;
      expect(mode & 0o111, "verify.sh must have executable permission bits").not.toBe(0);

      const syntaxCheck = spawnSync("bash", ["-n", verifyScriptPath], { encoding: "utf8" });
      expect(syntaxCheck.status, syntaxCheck.stderr).toBe(0);

      const script = readFileSync(verifyScriptPath, "utf8");
      const codeLines = script
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("#"))
        .join("\n");

      // Bash 3.2 compatibility guardrails (macOS /bin/bash is 3.2.57)
      expect(codeLines).not.toMatch(/\bdeclare\s+-A\b/);
      expect(codeLines).not.toMatch(/\b(mapfile|readarray)\b/);
      expect(codeLines).not.toMatch(/\|&/);
      expect(codeLines).not.toMatch(/\bwait\s+-n\b/);
      expect(codeLines).not.toMatch(/\$\{[^}]*(,,|\^\^)\}/);

      // Process cleanup must target recorded PGID only, never kill by name
      expect(codeLines).not.toMatch(/\b(pkill|killall)\b/);
    });

    it("features directory contains all 6 feature flow guides", () => {
      expect(existsSync(featuresDir)).toBe(true);
      const expectedFiles = [
        "README.md",
        "showcase-and-theming.md",
        "auth-and-rbac.md",
        "live-tasks.md",
        "files-upload-and-download.md",
        "observability-and-headers.md",
      ];
      for (const file of expectedFiles) {
        const filePath = resolve(featuresDir, file);
        expect(existsSync(filePath), `Expected ${file} to exist in features/`).toBe(true);
      }
    });
  });

  describe("Live Docs Route Path Integrity", () => {
    it("extracts concrete backticked src/routes/... paths while skipping globs, placeholders, and directories", () => {
      const sample = [
        "Guard routes in `src/routes/_app.tsx` and root `src/routes/__root.tsx`.",
        "Ignore globs `src/routes/**`, placeholders `src/routes/_app/<slice-name>.tsx`, ellipses `src/routes/...`, and dirs `src/routes/`.",
        "```ts",
        "// Fenced example: `src/routes/non-existent-fenced.tsx`",
        "```",
      ].join("\n");

      expect(extractBacktickedRoutePaths(sample)).toEqual([
        "src/routes/_app.tsx",
        "src/routes/__root.tsx",
      ]);
    });

    it("verifies every backticked src/routes/... file referenced in live docs exists on disk", () => {
      const liveDocs = [
        "README.md",
        "AGENTS.md",
        "GEMINI.md",
        "GLOSSARY.md",
        "DESIGN.md",
        "CODING_STANDARDS.md",
        "docs/architecture.md",
        "docs/development.md",
      ].map((relPath) => resolve(rootDir, relPath));

      const verifySkillDocs = collectMarkdownFiles(
        resolve(rootDir, ".agents/skills/verify-tanstack-open-api"),
      );
      const allDocs = [...liveDocs, ...verifySkillDocs];

      let checkedCount = 0;
      const brokenRefs: string[] = [];

      for (const docPath of allDocs) {
        expect(existsSync(docPath), `Expected live doc ${docPath} to exist`).toBe(true);
        const content = readFileSync(docPath, "utf8");
        const routePaths = extractBacktickedRoutePaths(content);
        for (const routePath of routePaths) {
          checkedCount++;
          const absRoutePath = resolve(rootDir, routePath);
          if (!existsSync(absRoutePath)) {
            brokenRefs.push(`${docPath} -> ${routePath}`);
          }
        }
      }

      expect(checkedCount).toBeGreaterThan(0);
      expect(brokenRefs).toEqual([]);
    });
  });
});
