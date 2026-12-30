import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const TEST_FILE_REGEX = /\.(?:test|spec)\.[cm]?tsx?$/;

function getNonTestSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === ".git" ||
        entry.name === "generated" ||
        entry.name === "__tests__"
      ) {
        return [];
      }
      return getNonTestSourceFiles(fullPath);
    }
    if (
      entry.isFile() &&
      (fullPath.endsWith(".ts") || fullPath.endsWith(".tsx")) &&
      !TEST_FILE_REGEX.test(entry.name)
    ) {
      return [fullPath];
    }
    return [];
  });
}

function extractBalancedObjectBody(source: string, openBraceIndex: number): string | null {
  if (source[openBraceIndex] !== "{") {
    return null;
  }
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(openBraceIndex + 1, i);
      }
    }
  }
  return null;
}

function findExactActiveOptionsWithoutIncludeSearch(source: string): string[] {
  const violations: string[] = [];
  const activeOptionsRegex = /\bactiveOptions(?:\s*=\s*\{\s*\{|\s*:\s*\{)/g;

  for (const match of source.matchAll(activeOptionsRegex)) {
    const matchIndex = match.index ?? 0;
    const openBraceIndex = matchIndex + match[0].length - 1;
    const rawBody = extractBalancedObjectBody(source, openBraceIndex);
    if (rawBody === null) {
      continue;
    }

    const strippedBody = rawBody.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

    const hasExactTrue = /\bexact\s*:\s*true\b/.test(strippedBody);
    const hasIncludeSearch = /\bincludeSearch\b/.test(strippedBody);

    if (hasExactTrue && !hasIncludeSearch) {
      const line = source.slice(0, matchIndex).split("\n").length;
      const preview = strippedBody.replace(/\s+/g, " ").trim();
      violations.push(`line ${line}: activeOptions({ ${preview} }) omits includeSearch`);
    }
  }

  return violations;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "");
}

function findUnguardedNavigationKeyHandlers(source: string): string[] {
  const stripped = stripComments(source);
  if (/\bhasNavigationModifier\s*\(/.test(stripped)) {
    return [];
  }

  const navKeyHandlerRegex =
    /(?:\b\w+\.)?\bkey\s*===?\s*["'](?:ArrowLeft|ArrowRight|Home|End)["']|["'](?:ArrowLeft|ArrowRight|Home|End)["']\s*===?\s*(?:\b\w+\.)?\bkey\b|\bcase\s+["'](?:ArrowLeft|ArrowRight|Home|End)["']\s*:/g;
  const violations: string[] = [];

  for (const match of stripped.matchAll(navKeyHandlerRegex)) {
    const matchIndex = match.index ?? 0;
    const line = stripped.slice(0, matchIndex).split("\n").length;
    const snippet = match[0].replace(/\s+/g, " ").trim();
    violations.push(`line ${line}: navigation key check "${snippet}" omits hasNavigationModifier`);
  }

  return violations;
}

function findRefetchOnMountFalse(source: string): string[] {
  const stripped = stripComments(source);
  const violations: string[] = [];

  for (const match of stripped.matchAll(/\brefetchOnMount\s*:\s*false\b/g)) {
    const matchIndex = match.index ?? 0;
    const line = stripped.slice(0, matchIndex).split("\n").length;
    const snippet = match[0].replace(/\s+/g, " ").trim();
    violations.push(`line ${line}: "${snippet}" disables mount refetching`);
  }

  return violations;
}

describe("UI Hygiene Guardrails", () => {
  describe("TanStack Router activeOptions exact: true requires explicit includeSearch", () => {
    it("flags activeOptions objects with exact: true that omit includeSearch", () => {
      const inlineBad = `<Link to="/tasks" activeOptions={{ exact: true }}>Tasks</Link>`;
      expect(findExactActiveOptionsWithoutIncludeSearch(inlineBad)).toEqual([
        "line 1: activeOptions({ exact: true }) omits includeSearch",
      ]);

      const multilineBad = `
        <Link
          to="/tasks"
          activeOptions={{
            exact: true,
            includeHash: false,
          }}
        >
          Tasks
        </Link>
      `;
      expect(findExactActiveOptionsWithoutIncludeSearch(multilineBad)).toHaveLength(1);
      expect(findExactActiveOptionsWithoutIncludeSearch(multilineBad)[0]).toContain(
        "omits includeSearch",
      );

      const configObjectBad = `const navItem = { to: "/files", activeOptions: { exact: true } };`;
      expect(findExactActiveOptionsWithoutIncludeSearch(configObjectBad)).toHaveLength(1);
    });

    it("allows activeOptions objects that declare includeSearch explicitly or do not set exact: true", () => {
      const explicitFalse = `<Link to="/tasks" activeOptions={{ exact: true, includeSearch: false }}>Tasks</Link>`;
      const explicitTrue = `<Link to="/tasks" activeOptions={{ exact: true, includeSearch: true }}>Tasks</Link>`;
      const shorthand = `const includeSearch = false; const el = <Link to="/tasks" activeOptions={{ exact: true, includeSearch }} />;`;
      const nonExact = `<Link to="/tasks" activeOptions={{ exact: false }}>Tasks</Link>`;

      expect(findExactActiveOptionsWithoutIncludeSearch(explicitFalse)).toEqual([]);
      expect(findExactActiveOptionsWithoutIncludeSearch(explicitTrue)).toEqual([]);
      expect(findExactActiveOptionsWithoutIncludeSearch(shorthand)).toEqual([]);
      expect(findExactActiveOptionsWithoutIncludeSearch(nonExact)).toEqual([]);
    });

    it("enforces zero activeOptions exact: true violations across non-test src/**/*.{ts,tsx}", () => {
      const srcDir = join(process.cwd(), "src");
      const files = getNonTestSourceFiles(srcDir);
      expect(files.length).toBeGreaterThan(0);
      expect(files.some((file) => file.endsWith(".ts"))).toBe(true);
      expect(files.some((file) => file.endsWith(".tsx"))).toBe(true);
      expect(files.some((file) => file.includes("__tests__") || TEST_FILE_REGEX.test(file))).toBe(
        false,
      );

      const violations: string[] = [];
      for (const file of files) {
        const text = readFileSync(file, "utf8");
        for (const violation of findExactActiveOptionsWithoutIncludeSearch(text)) {
          violations.push(`${file}: ${violation}`);
        }
      }

      expect(violations).toEqual([]);
    });
  });

  describe("Navigation key handlers require hasNavigationModifier", () => {
    it("flags ArrowLeft, ArrowRight, Home, and End checks that omit hasNavigationModifier", () => {
      expect(findUnguardedNavigationKeyHandlers(`if (event.key === "ArrowLeft") prev();`)).toEqual([
        `line 1: navigation key check "event.key === "ArrowLeft"" omits hasNavigationModifier`,
      ]);
      expect(findUnguardedNavigationKeyHandlers(`if (e.key === 'ArrowRight') next();`)).toEqual([
        `line 1: navigation key check "e.key === 'ArrowRight'" omits hasNavigationModifier`,
      ]);
      expect(findUnguardedNavigationKeyHandlers(`switch (e.key) {\n  case "Home":\n}`)).toEqual([
        `line 2: navigation key check "case "Home":" omits hasNavigationModifier`,
      ]);
      expect(findUnguardedNavigationKeyHandlers(`switch (e.key) {\n  case 'End':\n}`)).toEqual([
        `line 2: navigation key check "case 'End':" omits hasNavigationModifier`,
      ]);
      expect(findUnguardedNavigationKeyHandlers(`if ('ArrowLeft' === e.key) prev();`)).toEqual([
        `line 1: navigation key check "'ArrowLeft' === e.key" omits hasNavigationModifier`,
      ]);

      const commentOnlyFakeGuard = `
        /* multi-line
           hasNavigationModifier(event) */
        // hasNavigationModifier(event)
        if (event.key === "ArrowLeft") prev();
      `;
      expect(findUnguardedNavigationKeyHandlers(commentOnlyFakeGuard)).toEqual([
        `line 5: navigation key check "event.key === "ArrowLeft"" omits hasNavigationModifier`,
      ]);
    });

    it("allows navigation key handlers guarded by hasNavigationModifier, non-nav keys, and plain labels", () => {
      const earlyReturn = `
        if (hasNavigationModifier(event)) return;
        if (event.key === "ArrowLeft") prev();
      `;
      const inlineNegated = `if (!hasNavigationModifier(e) && e.key === "End") jumpLast();`;
      const nonNavKeys = `if (e.key === "Enter" || e.key === "Escape") close();`;
      const plainLabel = `const navItem = { label: "Home", href: "/" };`;

      expect(findUnguardedNavigationKeyHandlers(earlyReturn)).toEqual([]);
      expect(findUnguardedNavigationKeyHandlers(inlineNegated)).toEqual([]);
      expect(findUnguardedNavigationKeyHandlers(nonNavKeys)).toEqual([]);
      expect(findUnguardedNavigationKeyHandlers(plainLabel)).toEqual([]);
    });

    it("enforces zero unguarded navigation key handlers across non-test src/**/*.{ts,tsx}", () => {
      const files = getNonTestSourceFiles(join(process.cwd(), "src"));
      expect(files.length).toBeGreaterThan(0);

      const violations: string[] = [];
      for (const file of files) {
        const text = readFileSync(file, "utf8");
        for (const violation of findUnguardedNavigationKeyHandlers(text)) {
          violations.push(`${file}: ${violation}`);
        }
      }

      expect(violations).toEqual([]);
    });
  });

  describe("Query options forbid refetchOnMount: false", () => {
    it("flags inline and multiline refetchOnMount: false options", () => {
      const inlineBad = `useQuery({ queryKey: ["tasks"], refetchOnMount: false });`;
      expect(findRefetchOnMountFalse(inlineBad)).toEqual([
        `line 1: "refetchOnMount: false" disables mount refetching`,
      ]);

      const multilineBad = `
        /* block
           comment */
        useQuery({
          queryKey: ["tasks"],
          refetchOnMount: false,
        });
      `;
      expect(findRefetchOnMountFalse(multilineBad)).toEqual([
        `line 6: "refetchOnMount: false" disables mount refetching`,
      ]);
    });

    it("allows refetchOnMount: true, 'always', omitted options, and comments", () => {
      expect(
        findRefetchOnMountFalse(`useQuery({ queryKey: ["tasks"], refetchOnMount: true });`),
      ).toEqual([]);
      expect(
        findRefetchOnMountFalse(`useQuery({ queryKey: ["tasks"], refetchOnMount: "always" });`),
      ).toEqual([]);
      expect(findRefetchOnMountFalse(`useQuery({ queryKey: ["tasks"] });`)).toEqual([]);
      expect(findRefetchOnMountFalse(`// do not set refetchOnMount: false`)).toEqual([]);
    });

    it("enforces zero refetchOnMount: false occurrences across non-test src/**/*.{ts,tsx}", () => {
      const files = getNonTestSourceFiles(join(process.cwd(), "src"));
      expect(files.length).toBeGreaterThan(0);

      const violations: string[] = [];
      for (const file of files) {
        const text = readFileSync(file, "utf8");
        for (const violation of findRefetchOnMountFalse(text)) {
          violations.push(`${file}: ${violation}`);
        }
      }

      expect(violations).toEqual([]);
    });
  });
});
