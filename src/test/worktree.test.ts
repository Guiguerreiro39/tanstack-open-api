import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

function createSandboxRepo(sourceScriptPath: string): {
  sandbox: string;
  scriptPath: string;
  cleanup: () => void;
} {
  const sandbox = mkdtempSync(join(tmpdir(), "worktree-helper-"));
  const scriptsDir = join(sandbox, "scripts");
  const scriptPath = join(scriptsDir, "worktree.sh");

  mkdirSync(scriptsDir, { recursive: true });
  copyFileSync(sourceScriptPath, scriptPath);
  mkdirSync(join(sandbox, "node_modules", "fake-pkg"), { recursive: true });
  writeFileSync(join(sandbox, "node_modules", "fake-pkg", "index.js"), "module.exports = 1;\n");
  writeFileSync(join(sandbox, "README.md"), "sandbox repo\n");

  const init = spawnSync("git", ["init"], { cwd: sandbox, encoding: "utf8" });
  expect(init.status, init.stderr).toBe(0);
  expect(
    spawnSync("git", ["config", "user.name", "Test User"], { cwd: sandbox, encoding: "utf8" })
      .status,
  ).toBe(0);
  expect(
    spawnSync("git", ["config", "user.email", "test@example.com"], {
      cwd: sandbox,
      encoding: "utf8",
    }).status,
  ).toBe(0);
  expect(spawnSync("git", ["add", "README.md"], { cwd: sandbox, encoding: "utf8" }).status).toBe(0);
  const commit = spawnSync("git", ["commit", "-m", "chore: initial"], {
    cwd: sandbox,
    encoding: "utf8",
  });
  expect(commit.status, commit.stderr).toBe(0);

  return {
    sandbox,
    scriptPath,
    cleanup: () => rmSync(sandbox, { recursive: true, force: true }),
  };
}

describe("scripts/worktree.sh and worktree hygiene", () => {
  const rootDir = process.cwd();
  const scriptPath = resolve(rootDir, "scripts/worktree.sh");

  it("exists, is executable, passes bash -n, and avoids Bash 4+ syntax", () => {
    expect(existsSync(scriptPath)).toBe(true);
    expect(() => accessSync(scriptPath, constants.X_OK)).not.toThrow();

    const syntaxCheck = spawnSync("bash", ["-n", scriptPath], { encoding: "utf8" });
    expect(syntaxCheck.status, syntaxCheck.stderr).toBe(0);

    const script = readFileSync(scriptPath, "utf8");
    const codeLines = script
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");

    expect(codeLines).not.toMatch(/\bdeclare\s+-A\b/);
    expect(codeLines).not.toMatch(/\b(mapfile|readarray)\b/);
    expect(codeLines).not.toMatch(/\|&/);
    expect(codeLines).not.toMatch(/\bwait\s+-n\b/);
    expect(codeLines).not.toMatch(/\$\{[^}]*(,,|\^\^)\}/);
  });

  it("ignores .worktrees in .gitignore, .dockerignore, and tsconfig.json, and documents it in AGENTS.md", () => {
    const gitignoreLines = readFileSync(resolve(rootDir, ".gitignore"), "utf8")
      .split("\n")
      .map((line) => line.trim());
    expect(gitignoreLines).toContain(".worktrees/");

    const dockerignoreLines = readFileSync(resolve(rootDir, ".dockerignore"), "utf8")
      .split("\n")
      .map((line) => line.trim());
    expect(dockerignoreLines).toContain(".worktrees");

    const tsconfig = JSON.parse(readFileSync(resolve(rootDir, "tsconfig.json"), "utf8")) as {
      exclude?: string[];
    };
    expect(tsconfig.exclude).toContain(".worktrees");

    const agentsMd = readFileSync(resolve(rootDir, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain("scripts/worktree.sh");
  });

  it("creates branch worktrees with explicit and auto-derived slugs and symlinks node_modules", () => {
    const { sandbox, scriptPath: sandboxScript, cleanup } = createSandboxRepo(scriptPath);
    try {
      const customResult = spawnSync(
        "bash",
        [sandboxScript, "add", "feat/my-branch", "HEAD", "custom-slug"],
        { cwd: sandbox, encoding: "utf8" },
      );
      expect(customResult.status, customResult.stderr).toBe(0);
      const customDir = join(sandbox, ".worktrees", "custom-slug");
      expect(realpathSync(customResult.stdout.trim())).toBe(realpathSync(customDir));
      expect(
        spawnSync("git", ["-C", customDir, "branch", "--show-current"], {
          encoding: "utf8",
        }).stdout.trim(),
      ).toBe("feat/my-branch");
      const customNodeModules = join(customDir, "node_modules");
      expect(lstatSync(customNodeModules).isSymbolicLink()).toBe(true);
      expect(realpathSync(customNodeModules)).toBe(realpathSync(join(sandbox, "node_modules")));

      const autoResult = spawnSync("bash", [sandboxScript, "add", "feat/auto-slug"], {
        cwd: sandbox,
        encoding: "utf8",
      });
      expect(autoResult.status, autoResult.stderr).toBe(0);
      const autoDir = join(sandbox, ".worktrees", "feat-auto-slug");
      expect(existsSync(autoDir)).toBe(true);
      expect(realpathSync(autoResult.stdout.trim())).toBe(realpathSync(autoDir));
      expect(
        spawnSync("git", ["-C", autoDir, "branch", "--show-current"], {
          encoding: "utf8",
        }).stdout.trim(),
      ).toBe("feat/auto-slug");
    } finally {
      cleanup();
    }
  });

  it("creates a detached worktree with symlinked node_modules", () => {
    const { sandbox, scriptPath: sandboxScript, cleanup } = createSandboxRepo(scriptPath);
    try {
      const detachResult = spawnSync("bash", [sandboxScript, "detach", "review-worktree", "HEAD"], {
        cwd: sandbox,
        encoding: "utf8",
      });
      expect(detachResult.status, detachResult.stderr).toBe(0);

      const detachDir = join(sandbox, ".worktrees", "review-worktree");
      expect(realpathSync(detachResult.stdout.trim())).toBe(realpathSync(detachDir));
      expect(
        spawnSync("git", ["-C", detachDir, "branch", "--show-current"], {
          encoding: "utf8",
        }).stdout.trim(),
      ).toBe("");
      const detachedNodeModules = join(detachDir, "node_modules");
      expect(lstatSync(detachedNodeModules).isSymbolicLink()).toBe(true);
      expect(realpathSync(detachedNodeModules)).toBe(realpathSync(join(sandbox, "node_modules")));
    } finally {
      cleanup();
    }
  });

  it("rejects path traversal and invalid slugs without touching outside .worktrees/", () => {
    const { sandbox, scriptPath: sandboxScript, cleanup } = createSandboxRepo(scriptPath);
    try {
      const invalidSlugs = ["../evil", "a/b", "..", ".", ""];
      for (const slug of invalidSlugs) {
        const addResult = spawnSync("bash", [sandboxScript, "add", "feat/bad", "HEAD", slug], {
          cwd: sandbox,
          encoding: "utf8",
        });
        expect(addResult.status, `add slug=${JSON.stringify(slug)}`).not.toBe(0);

        const detachResult = spawnSync("bash", [sandboxScript, "detach", slug, "HEAD"], {
          cwd: sandbox,
          encoding: "utf8",
        });
        expect(detachResult.status, `detach slug=${JSON.stringify(slug)}`).not.toBe(0);

        const rmResult = spawnSync("bash", [sandboxScript, "rm", slug], {
          cwd: sandbox,
          encoding: "utf8",
        });
        expect(rmResult.status, `rm slug=${JSON.stringify(slug)}`).not.toBe(0);
        expect(rmResult.stderr, `rm slug=${JSON.stringify(slug)} stderr`).toMatch(/invalid/i);
      }

      expect(existsSync(join(sandbox, "evil"))).toBe(false);
      expect(existsSync(join(sandbox, ".worktrees", "a"))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("removes multiple worktrees cleanly and validates all slugs before removing", () => {
    const { sandbox, scriptPath: sandboxScript, cleanup } = createSandboxRepo(scriptPath);
    try {
      expect(
        spawnSync("bash", [sandboxScript, "add", "feat/my-branch", "HEAD", "custom-slug"], {
          cwd: sandbox,
          encoding: "utf8",
        }).status,
      ).toBe(0);
      expect(
        spawnSync("bash", [sandboxScript, "add", "feat/auto-slug"], {
          cwd: sandbox,
          encoding: "utf8",
        }).status,
      ).toBe(0);
      expect(
        spawnSync("bash", [sandboxScript, "detach", "review-worktree", "HEAD"], {
          cwd: sandbox,
          encoding: "utf8",
        }).status,
      ).toBe(0);

      // Missing slug exits non-zero
      expect(
        spawnSync("bash", [sandboxScript, "rm"], { cwd: sandbox, encoding: "utf8" }).status,
      ).not.toBe(0);

      // Invalid slug later in the list aborts before deleting earlier valid worktrees
      const mixedRm = spawnSync("bash", [sandboxScript, "rm", "custom-slug", "../evil"], {
        cwd: sandbox,
        encoding: "utf8",
      });
      expect(mixedRm.status).not.toBe(0);
      expect(existsSync(join(sandbox, ".worktrees", "custom-slug"))).toBe(true);

      // Valid multi-slug rm removes all worktrees cleanly
      const rmResult = spawnSync(
        "bash",
        [sandboxScript, "rm", "custom-slug", "feat-auto-slug", "review-worktree"],
        { cwd: sandbox, encoding: "utf8" },
      );
      expect(rmResult.status, rmResult.stderr).toBe(0);
      expect(existsSync(join(sandbox, ".worktrees", "custom-slug"))).toBe(false);
      expect(existsSync(join(sandbox, ".worktrees", "feat-auto-slug"))).toBe(false);
      expect(existsSync(join(sandbox, ".worktrees", "review-worktree"))).toBe(false);
    } finally {
      cleanup();
    }
  });
});
