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
});
