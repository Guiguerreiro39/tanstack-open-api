import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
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

const NAV_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

function collectViolations(files: string[], finder: (source: string) => string[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const violation of finder(text)) {
      violations.push(`${file}: ${violation}`);
    }
  }
  return violations;
}

function parseTsx(source: string): ts.SourceFile {
  return ts.createSourceFile("file.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function unwrapParens(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

function getStaticStringValue(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function isNavKeyLiteral(node: ts.Node): boolean {
  const value = getStaticStringValue(node);
  return value !== null && NAV_KEYS.has(value);
}

function isKeyExpression(expr: ts.Expression): boolean {
  const unwrapped = unwrapParens(expr);
  if (ts.isIdentifier(unwrapped) && unwrapped.text === "key") {
    return true;
  }
  return ts.isPropertyAccessExpression(unwrapped) && unwrapped.name.text === "key";
}

function arrayLiteralContainsNavKey(node: ts.ArrayLiteralExpression): boolean {
  return node.elements.some((el) => isNavKeyLiteral(unwrapParens(el)));
}

function isNavKeyCollection(expr: ts.Expression): boolean {
  const unwrapped = unwrapParens(expr);
  if (ts.isArrayLiteralExpression(unwrapped)) {
    return arrayLiteralContainsNavKey(unwrapped);
  }
  if (
    ts.isNewExpression(unwrapped) &&
    ts.isIdentifier(unwrapped.expression) &&
    unwrapped.expression.text === "Set" &&
    unwrapped.arguments &&
    unwrapped.arguments.length >= 1
  ) {
    const firstArg = unwrapParens(unwrapped.arguments[0]);
    if (ts.isArrayLiteralExpression(firstArg)) {
      return arrayLiteralContainsNavKey(firstArg);
    }
  }
  return false;
}

function findEnclosingScope(node: ts.Node, sourceFile: ts.SourceFile): ts.Node {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isFunctionLike(current)) {
      return current;
    }
    current = current.parent;
  }
  return sourceFile;
}

function hasNavigationModifierCallInScope(scopeNode: ts.Node): boolean {
  let found = false;

  const visit = (node: ts.Node): void => {
    if (found) {
      return;
    }
    if (node !== scopeNode && ts.isFunctionLike(node)) {
      return;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "hasNavigationModifier"
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(scopeNode);
  return found;
}

function getNavigationKeySnippet(node: ts.Node, sourceFile: ts.SourceFile): string | null {
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken) {
      const matches =
        (isKeyExpression(node.left) && isNavKeyLiteral(unwrapParens(node.right))) ||
        (isNavKeyLiteral(unwrapParens(node.left)) && isKeyExpression(node.right));
      if (matches) {
        return node.getText(sourceFile).replace(/\s+/g, " ").trim();
      }
    }
    return null;
  }

  if (ts.isCaseClause(node) && isNavKeyLiteral(unwrapParens(node.expression))) {
    return `case ${node.expression.getText(sourceFile).replace(/\s+/g, " ").trim()}:`;
  }

  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    (node.expression.name.text === "includes" || node.expression.name.text === "has") &&
    node.arguments.length >= 1 &&
    isKeyExpression(node.arguments[0]) &&
    isNavKeyCollection(node.expression.expression)
  ) {
    return node.getText(sourceFile).replace(/\s+/g, " ").trim();
  }

  return null;
}

function findUnguardedNavigationKeyHandlers(source: string): string[] {
  const sourceFile = parseTsx(source);
  const violations: string[] = [];
  const scopeGuardCache = new Map<ts.Node, boolean>();

  const isScopeGuarded = (scopeNode: ts.Node): boolean => {
    const cached = scopeGuardCache.get(scopeNode);
    if (cached !== undefined) {
      return cached;
    }
    const guarded = hasNavigationModifierCallInScope(scopeNode);
    scopeGuardCache.set(scopeNode, guarded);
    return guarded;
  };

  const visit = (node: ts.Node): void => {
    const snippet = getNavigationKeySnippet(node, sourceFile);
    if (snippet !== null) {
      const scope = findEnclosingScope(node, sourceFile);
      if (!isScopeGuarded(scope)) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        violations.push(
          `line ${line}: navigation key check "${snippet}" omits hasNavigationModifier`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return violations;
}

function findRefetchOnMountFalse(source: string): string[] {
  const sourceFile = parseTsx(source);
  const violations: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const nameText = ts.isIdentifier(node.name)
        ? node.name.text
        : getStaticStringValue(node.name);
      if (nameText === "refetchOnMount" && node.initializer.kind === ts.SyntaxKind.FalseKeyword) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        const snippet = node.getText(sourceFile).replace(/\s+/g, " ").trim();
        violations.push(`line ${line}: "${snippet}" disables mount refetching`);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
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

      expect(collectViolations(files, findExactActiveOptionsWithoutIncludeSearch)).toEqual([]);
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

      const urlBeforeNavKey = `if (url !== "https://x" && e.key === "ArrowLeft") prev();`;
      expect(findUnguardedNavigationKeyHandlers(urlBeforeNavKey)).toEqual([
        `line 1: navigation key check "e.key === "ArrowLeft"" omits hasNavigationModifier`,
      ]);

      const optionalChaining = `if (event?.key === "ArrowRight") next();`;
      expect(findUnguardedNavigationKeyHandlers(optionalChaining)).toEqual([
        `line 1: navigation key check "event?.key === "ArrowRight"" omits hasNavigationModifier`,
      ]);

      const arrayIncludes = `if (["ArrowLeft", "ArrowRight"].includes(e.key)) move();`;
      expect(findUnguardedNavigationKeyHandlers(arrayIncludes)).toEqual([
        `line 1: navigation key check "["ArrowLeft", "ArrowRight"].includes(e.key)" omits hasNavigationModifier`,
      ]);

      const setHas = `if (new Set(["Home", "End"]).has(e?.key)) jump();`;
      expect(findUnguardedNavigationKeyHandlers(setHas)).toEqual([
        `line 1: navigation key check "new Set(["Home", "End"]).has(e?.key)" omits hasNavigationModifier`,
      ]);

      const templateLiteralKey = "if (e.key === `ArrowLeft`) prev();";
      expect(findUnguardedNavigationKeyHandlers(templateLiteralKey)).toEqual([
        'line 1: navigation key check "e.key === `ArrowLeft`" omits hasNavigationModifier',
      ]);

      const mixedGuardedAndUnguarded = `
        function handleA(e: KeyboardEvent) {
          if (hasNavigationModifier(e)) return;
          if (e.key === "ArrowLeft") prev();
        }
        function handleB(e: KeyboardEvent) {
          if (e.key === "ArrowRight") next();
        }
      `;
      expect(findUnguardedNavigationKeyHandlers(mixedGuardedAndUnguarded)).toEqual([
        `line 7: navigation key check "e.key === "ArrowRight"" omits hasNavigationModifier`,
      ]);

      const declarationNotGuard = `
        export function hasNavigationModifier(e: KeyboardEvent) {
          return e.metaKey || e.ctrlKey || e.altKey;
        }
        function handle(e: KeyboardEvent) {
          if (e.key === "ArrowLeft") prev();
        }
      `;
      expect(findUnguardedNavigationKeyHandlers(declarationNotGuard)).toEqual([
        `line 6: navigation key check "e.key === "ArrowLeft"" omits hasNavigationModifier`,
      ]);

      const stringFakeGuard = `
        const msg = "hasNavigationModifier(e)";
        if (e.key === "ArrowLeft") prev();
      `;
      expect(findUnguardedNavigationKeyHandlers(stringFakeGuard)).toEqual([
        `line 3: navigation key check "e.key === "ArrowLeft"" omits hasNavigationModifier`,
      ]);

      const nestedGuardDoesNotLeak = `
        function outer(e: KeyboardEvent) {
          if (e.key === "ArrowLeft") prev();
          const inner = (ev: KeyboardEvent) => {
            if (hasNavigationModifier(ev)) return;
          };
          return inner;
        }
      `;
      expect(findUnguardedNavigationKeyHandlers(nestedGuardDoesNotLeak)).toEqual([
        `line 3: navigation key check "e.key === "ArrowLeft"" omits hasNavigationModifier`,
      ]);
    });

    it("allows navigation key handlers guarded by hasNavigationModifier, non-nav keys, and plain labels", () => {
      const earlyReturn = `
        if (hasNavigationModifier(event)) return;
        if (event.key === "ArrowLeft") prev();
      `;
      const inlineNegated = `if (!hasNavigationModifier(e) && e.key === "End") jumpLast();`;
      const guardedIncludes = `
        if (hasNavigationModifier(e)) return;
        if (["ArrowLeft", "ArrowRight"].includes(e.key)) move();
      `;
      const nonNavKeys = `if (e.key === "Enter" || e.key === "Escape") close();`;
      const plainLabel = `const navItem = { label: "Home", href: "/" };`;

      expect(findUnguardedNavigationKeyHandlers(earlyReturn)).toEqual([]);
      expect(findUnguardedNavigationKeyHandlers(inlineNegated)).toEqual([]);
      expect(findUnguardedNavigationKeyHandlers(guardedIncludes)).toEqual([]);
      expect(findUnguardedNavigationKeyHandlers(nonNavKeys)).toEqual([]);
      expect(findUnguardedNavigationKeyHandlers(plainLabel)).toEqual([]);
    });

    it("enforces zero unguarded navigation key handlers across non-test src/**/*.{ts,tsx}", () => {
      const files = getNonTestSourceFiles(join(process.cwd(), "src"));
      expect(files.length).toBeGreaterThan(0);

      expect(collectViolations(files, findUnguardedNavigationKeyHandlers)).toEqual([]);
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

      const urlInQueryKey = `useQuery({ queryKey: ["https://api.example.com"], refetchOnMount: false });`;
      expect(findRefetchOnMountFalse(urlInQueryKey)).toEqual([
        `line 1: "refetchOnMount: false" disables mount refetching`,
      ]);

      const doubleQuotedKey = `useQuery({ queryKey: ["tasks"], "refetchOnMount": false });`;
      expect(findRefetchOnMountFalse(doubleQuotedKey)).toEqual([
        `line 1: ""refetchOnMount": false" disables mount refetching`,
      ]);

      const singleQuotedKey = `useQuery({ queryKey: ["tasks"], 'refetchOnMount': false });`;
      expect(findRefetchOnMountFalse(singleQuotedKey)).toEqual([
        `line 1: "'refetchOnMount': false" disables mount refetching`,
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

      expect(collectViolations(files, findRefetchOnMountFalse)).toEqual([]);
    });
  });
});
