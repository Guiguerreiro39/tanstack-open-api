import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { THEME_COLORS } from "@/shared/lib/theme";

const HEX_LITERAL_REGEX = /#[0-9a-fA-F]{3,8}\b/g;
const HEX_UTILITY_REGEX =
  /\b(?:bg|text|border|ring|outline|fill|stroke|from|via|to)-\[#[0-9a-fA-F]{3,8}\]/g;
const CHUNKY_SHADOW_REGEX = /\bchunky-shadow\b/g;
const TRANSITION_ALL_REGEX = /\btransition-all\b/g;
const FOCUS_NOT_SR_ONLY_TOKEN_REGEX = /^(?:focus|focus-visible):not-sr-only$/;
const UNPREFIXED_SR_ONLY_CONFLICT_REGEX =
  /^-?(?:fixed|absolute|relative|sticky|static|block|inline-block|inline|flex|inline-flex|grid|inline-grid|(?:top|right|bottom|left|inset|inset-x|inset-y|start|end|p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|w|h|size)-.+)$/;

function findUnsafeFocusNotSrOnlyClasses(source: string): string[] {
  const violations: string[] = [];
  const stringLiteralRegex = /(["'`])((?:\\.|(?!\1)[\s\S])*)\1/g;

  for (const match of source.matchAll(stringLiteralRegex)) {
    const raw = match[2];
    if (!raw.includes("not-sr-only")) {
      continue;
    }
    const tokens = raw.split(/\s+/).filter(Boolean);
    if (!tokens.some((token) => FOCUS_NOT_SR_ONLY_TOKEN_REGEX.test(token))) {
      continue;
    }
    const unprefixedConflicts = tokens.filter(
      (token) => !token.includes(":") && UNPREFIXED_SR_ONLY_CONFLICT_REGEX.test(token),
    );
    if (unprefixedConflicts.length > 0) {
      violations.push(
        `unprefixed layout/positioning/spacing utilities with focus:not-sr-only: ${unprefixedConflicts.join(", ")}`,
      );
    }
  }

  return violations;
}

const WCAG_AA_NORMAL_TEXT = 4.5;

function parseOklch(value: string): [number, number, number] {
  const match = value.trim().match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*\)$/i);
  if (!match) {
    throw new Error(`Unsupported color token value (expected oklch(L C H)): ${value}`);
  }
  const rawL = Number.parseFloat(match[1]);
  const L = match[2] === "%" ? rawL / 100 : rawL;
  const C = Number.parseFloat(match[3]);
  const H = Number.parseFloat(match[4]);
  return [L, C, H];
}

function oklchToLinearSrgb(value: string): [number, number, number] {
  const [L, C, H] = parseOklch(value);
  const rad = (H * Math.PI) / 180;
  const a = C * Math.cos(rad);
  const b = C * Math.sin(rad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const r = clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const blue = clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);

  return [r, g, blue];
}

function oklchToRelativeLuminance(value: string): number {
  const [r, g, blue] = oklchToLinearSrgb(value);
  return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
}

function oklchToSrgbHex(value: string): string {
  const [r, g, blue] = oklchToLinearSrgb(value);
  const linearToSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  const toHex = (c: number) =>
    Math.round(Math.min(1, Math.max(0, linearToSrgb(c))) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(blue)}`;
}

function contrastRatioOklch(fg: string, bg: string): number {
  const y1 = oklchToRelativeLuminance(fg);
  const y2 = oklchToRelativeLuminance(bg);
  const lighter = Math.max(y1, y2);
  const darker = Math.min(y1, y2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssBlockTokens(css: string, selectorRegex: RegExp): Record<string, string> {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const match = withoutComments.match(selectorRegex);
  if (!match?.[1]) {
    throw new Error(`Could not locate CSS block matching ${selectorRegex}`);
  }
  const tokens: Record<string, string> = {};
  for (const decl of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens[decl[1]] = decl[2].trim();
  }
  return tokens;
}

function resolveCssToken(
  tokenName: string,
  tokens: Record<string, string>,
  seen = new Set<string>(),
): string {
  if (seen.has(tokenName)) {
    throw new Error(`Circular CSS variable reference detected for ${tokenName}`);
  }
  const raw = tokens[tokenName];
  if (!raw) {
    throw new Error(`Missing CSS token: ${tokenName}`);
  }
  const varMatch = raw.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/i);
  if (varMatch) {
    const nextSeen = new Set(seen);
    nextSeen.add(tokenName);
    return resolveCssToken(varMatch[1], tokens, nextSeen);
  }
  return raw;
}

function getSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") {
        return [];
      }
      return getSourceFiles(fullPath);
    }
    if (entry.isFile() && (fullPath.endsWith(".tsx") || fullPath.endsWith(".ts"))) {
      if (fullPath.includes("__tests__/theme-hygiene.test.ts")) {
        return [];
      }
      return [fullPath];
    }
    return [];
  });
}

describe("Theme Hygiene & Single-Source Tokens", () => {
  const indexCssPath = join(process.cwd(), "src/styles/index.css");
  const themeCssPath = join(process.cwd(), "src/styles/theme.css");

  it('pins Tailwind v4 source scanning to src/ via source("../") in src/styles/index.css', () => {
    expect(existsSync(indexCssPath)).toBe(true);
    const content = readFileSync(indexCssPath, "utf8");
    expect(content).toMatch(/@import\s+["']tailwindcss["']\s+source\(["']\.\.\/["']\);/);
  });

  it("exists at src/styles/theme.css", () => {
    expect(existsSync(themeCssPath)).toBe(true);
  });

  it("contains zero hardcoded hex literals in src/styles/theme.css (enforces OKLCH palette)", () => {
    expect(existsSync(themeCssPath)).toBe(true);
    const content = readFileSync(themeCssPath, "utf8");
    const hexMatches = content.match(HEX_LITERAL_REGEX) ?? [];
    expect(hexMatches).toEqual([]);
  });

  it("defines tactile shadow and translation tokens", () => {
    expect(existsSync(themeCssPath)).toBe(true);
    const content = readFileSync(themeCssPath, "utf8");
    expect(content).toContain("--shadow-tactile:");
    expect(content).toContain("--shadow-tactile-hover:");
    expect(content).toContain("--shadow-tactile-active:");
    expect(content).toContain("--tactile-hover-translate-x:");
    expect(content).toContain("--tactile-hover-translate-y:");
    expect(content).toContain("--tactile-active-translate-x:");
    expect(content).toContain("--tactile-active-translate-y:");
    expect(content).toContain("@utility shadow-tactile");
    expect(content).toContain("@utility interactive-tactile");
  });

  it("defines built-in theme preset selectors (warm-tactile, editorial-slate, neo-brutalist)", () => {
    expect(existsSync(themeCssPath)).toBe(true);
    const content = readFileSync(themeCssPath, "utf8");
    expect(content).toContain('[data-theme="warm-tactile"]');
    expect(content).toContain('[data-theme="editorial-slate"]');
    expect(content).toContain('[data-theme="neo-brutalist"]');
  });

  it("forbids arbitrary hex color utilities and legacy chunky-shadow across source files", () => {
    const srcDir = join(process.cwd(), "src");
    const files = getSourceFiles(srcDir);
    const violations: string[] = [];

    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const hexMatches = text.match(HEX_UTILITY_REGEX);
      if (hexMatches) {
        violations.push(`${file} (hex utility): ${hexMatches.join(", ")}`);
      }
      const chunkyMatches = text.match(CHUNKY_SHADOW_REGEX);
      if (chunkyMatches) {
        violations.push(`${file} (legacy chunky-shadow): ${chunkyMatches.join(", ")}`);
      }
    }

    expect(violations).toEqual([]);
  });

  it("computes accurate WCAG contrast ratios from OKLCH values against known reference pairs", () => {
    expect(contrastRatioOklch("oklch(1 0 0)", "oklch(0 0 0)")).toBeCloseTo(21, 2);
    expect(contrastRatioOklch("oklch(1 0 0)", "oklch(1 0 0)")).toBeCloseTo(1, 2);
    // Warm Tactile foreground (#1d1b19) on background (#fef8f4) is ~16.4:1
    const warmTextRatio = contrastRatioOklch("oklch(0.222 0.006 56)", "oklch(0.985 0.011 56.2)");
    expect(warmTextRatio).toBeGreaterThan(15);
    expect(warmTextRatio).toBeLessThan(18);
  });

  it("enforces WCAG AA (>= 4.5:1) contrast across all built-in light presets and dark mode", () => {
    const content = readFileSync(themeCssPath, "utf8");
    const rootTokens = extractCssBlockTokens(
      content,
      /:root\s*,\s*\[data-theme="warm-tactile"\]\s*\{([^}]*)\}/,
    );
    const editorialTokens = {
      ...rootTokens,
      ...extractCssBlockTokens(content, /\[data-theme="editorial-slate"\]\s*\{([^}]*)\}/),
    };
    const brutalistTokens = {
      ...rootTokens,
      ...extractCssBlockTokens(content, /\[data-theme="neo-brutalist"\]\s*\{([^}]*)\}/),
    };
    const darkTokens = {
      ...rootTokens,
      ...extractCssBlockTokens(content, /\.dark\s*\{([^}]*)\}/),
    };

    const themes: ReadonlyArray<{ name: string; tokens: Record<string, string> }> = [
      { name: "warm-tactile", tokens: rootTokens },
      { name: "editorial-slate", tokens: editorialTokens },
      { name: "neo-brutalist", tokens: brutalistTokens },
      { name: "dark", tokens: darkTokens },
    ];

    const requiredPairs: ReadonlyArray<readonly [fg: string, bg: string]> = [
      ["--foreground", "--background"],
      ["--on-surface", "--surface"],
      ["--on-surface-variant", "--surface"],
      ["--card-foreground", "--card"],
      ["--popover-foreground", "--popover"],
      ["--muted-foreground", "--muted"],
      ["--accent-foreground", "--accent"],
      ["--inverse-on-surface", "--inverse-surface"],
      ["--primary-foreground", "--primary"],
      ["--secondary-foreground", "--secondary"],
      ["--on-secondary-container", "--secondary-container"],
      ["--tertiary-foreground", "--tertiary"],
      ["--on-tertiary-container", "--tertiary-container"],
      ["--destructive-foreground", "--destructive"],
      ["--on-destructive-container", "--destructive-container"],
      ["--success-foreground", "--success"],
      ["--on-success-container", "--success-container"],
      ["--warning-foreground", "--warning"],
      ["--on-warning-container", "--warning-container"],
      ["--info-foreground", "--info"],
      ["--on-info-container", "--info-container"],
      ["--sidebar-foreground", "--sidebar"],
      ["--sidebar-primary-foreground", "--sidebar-primary"],
      ["--sidebar-accent-foreground", "--sidebar-accent"],
    ];

    const failures: string[] = [];
    for (const theme of themes) {
      for (const [fgToken, bgToken] of requiredPairs) {
        const fg = resolveCssToken(fgToken, theme.tokens);
        const bg = resolveCssToken(bgToken, theme.tokens);
        const ratio = contrastRatioOklch(fg, bg);
        if (ratio < WCAG_AA_NORMAL_TEXT) {
          failures.push(
            `${theme.name}: ${fgToken} (${fg}) on ${bgToken} (${bg}) = ${ratio.toFixed(2)}:1 (< ${WCAG_AA_NORMAL_TEXT}:1)`,
          );
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it("keeps THEME_COLORS in theme.ts synchronized with OKLCH --background tokens in theme.css", () => {
    const content = readFileSync(themeCssPath, "utf8");
    const warmTokens = extractCssBlockTokens(
      content,
      /:root\s*,\s*\[data-theme="warm-tactile"\]\s*\{([^}]*)\}/,
    );
    const editorialTokens = extractCssBlockTokens(
      content,
      /\[data-theme="editorial-slate"\]\s*\{([^}]*)\}/,
    );
    const brutalistTokens = extractCssBlockTokens(
      content,
      /\[data-theme="neo-brutalist"\]\s*\{([^}]*)\}/,
    );
    const darkTokens = extractCssBlockTokens(content, /\.dark\s*\{([^}]*)\}/);

    expect(THEME_COLORS.light["warm-tactile"].toLowerCase()).toBe(
      oklchToSrgbHex(resolveCssToken("--background", warmTokens)),
    );
    expect(THEME_COLORS.light["editorial-slate"].toLowerCase()).toBe(
      oklchToSrgbHex(resolveCssToken("--background", editorialTokens)),
    );
    expect(THEME_COLORS.light["neo-brutalist"].toLowerCase()).toBe(
      oklchToSrgbHex(resolveCssToken("--background", brutalistTokens)),
    );
    expect(THEME_COLORS.dark.toLowerCase()).toBe(
      oklchToSrgbHex(resolveCssToken("--background", darkTokens)),
    );
  });

  it("forbids transition-all across source files in favor of targeted transitions", () => {
    const srcDir = join(process.cwd(), "src");
    const files = getSourceFiles(srcDir);
    const violations: string[] = [];

    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const matches = text.match(TRANSITION_ALL_REGEX);
      if (matches) {
        violations.push(`${file}: ${matches.join(", ")}`);
      }
    }

    expect(violations).toEqual([]);
  });

  it("detects unprefixed layout/positioning/padding utilities paired with Tailwind v4 focus:not-sr-only", () => {
    const badSnippet = `
      <a href="#main" className="sr-only focus:not-sr-only fixed top-4 left-4 px-4 py-2 bg-primary text-primary-foreground">
        Skip to content
      </a>
    `;
    const badResult = findUnsafeFocusNotSrOnlyClasses(badSnippet);
    expect(badResult).toHaveLength(1);
    expect(badResult[0]).toContain("fixed");
    expect(badResult[0]).toContain("top-4");
    expect(badResult[0]).toContain("left-4");
    expect(badResult[0]).toContain("px-4");
    expect(badResult[0]).toContain("py-2");

    const goodSnippet = `
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2 bg-primary text-primary-foreground">
        Skip to content
      </a>
    `;
    expect(findUnsafeFocusNotSrOnlyClasses(goodSnippet)).toEqual([]);

    const srcDir = join(process.cwd(), "src");
    const files = getSourceFiles(srcDir);
    const codebaseViolations: string[] = [];

    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const matches = findUnsafeFocusNotSrOnlyClasses(text);
      for (const violation of matches) {
        codebaseViolations.push(`${file}: ${violation}`);
      }
    }

    expect(codebaseViolations).toEqual([]);
  });
});
