import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, THEME_SCRIPT } from "@/routes/__root";
import {
  DEFAULT_THEME_PRESET,
  THEME_COLORS,
  THEME_MODE_KEY,
  THEME_PRESET_KEY,
} from "@/shared/lib/theme";

function setMatchMediaPrefersDark(prefersDark: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-color-scheme: dark)" ? prefersDark : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function seedHeadMetaTags() {
  document.head.innerHTML = "";
  const colorSchemeMeta = document.createElement("meta");
  colorSchemeMeta.setAttribute("name", "color-scheme");
  colorSchemeMeta.setAttribute("content", "light dark");
  document.head.appendChild(colorSchemeMeta);

  const themeColorMeta = document.createElement("meta");
  themeColorMeta.setAttribute("name", "theme-color");
  themeColorMeta.setAttribute("content", THEME_COLORS.light[DEFAULT_THEME_PRESET]);
  document.head.appendChild(themeColorMeta);

  return { colorSchemeMeta, themeColorMeta };
}

function runInlineThemeScript(scriptSource: string) {
  runInNewContext(scriptSource, { window, document });
}

describe("Root <head> Contract & Anti-FOUC Theme Initialization", () => {
  const originalMatchMedia = window.matchMedia;
  const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");

  beforeEach(() => {
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
    window.localStorage.clear();
    setMatchMediaPrefersDark(false);
  });

  afterEach(() => {
    if (originalLocalStorageDescriptor) {
      Object.defineProperty(window, "localStorage", originalLocalStorageDescriptor);
    }
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
    document.head.innerHTML = "";
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
  });

  it("declares required document metadata, color-scheme, theme-color, stylesheets, and synchronous theme script", async () => {
    expect(Route.options.head).toBeTypeOf("function");
    const head = await Route.options.head?.({} as never);
    expect(head).toBeDefined();

    const meta = head?.meta ?? [];
    expect(meta).toContainEqual({ charSet: "utf-8" });
    expect(meta).toContainEqual({
      name: "viewport",
      content: "width=device-width, initial-scale=1",
    });
    expect(meta).toContainEqual({
      name: "color-scheme",
      content: "light dark",
    });
    expect(meta).toContainEqual({
      name: "theme-color",
      content: THEME_COLORS.light[DEFAULT_THEME_PRESET],
    });
    expect(meta).toContainEqual({ title: "tanstack-open-api" });

    const links = head?.links ?? [];
    expect(
      links.some(
        (link) =>
          link &&
          "rel" in link &&
          link.rel === "stylesheet" &&
          "href" in link &&
          typeof link.href === "string" &&
          link.href.includes("index.css"),
      ),
    ).toBe(true);

    const scripts = head?.scripts ?? [];
    expect(
      scripts.some((script) => script && "children" in script && script.children === THEME_SCRIPT),
    ).toBe(true);
  });

  it("applies stored dark mode and preset before first paint and syncs meta tags", () => {
    const { colorSchemeMeta, themeColorMeta } = seedHeadMetaTags();
    window.localStorage.setItem(THEME_MODE_KEY, "dark");
    window.localStorage.setItem(THEME_PRESET_KEY, "editorial-slate");

    runInlineThemeScript(THEME_SCRIPT);

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("editorial-slate");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(themeColorMeta.getAttribute("content")).toBe(THEME_COLORS.dark);
    expect(colorSchemeMeta.getAttribute("content")).toBe("dark");
  });

  it("applies stored light mode and neo-brutalist preset and removes stale dark class", () => {
    const { colorSchemeMeta, themeColorMeta } = seedHeadMetaTags();
    document.documentElement.classList.add("dark");
    window.localStorage.setItem(THEME_MODE_KEY, "light");
    window.localStorage.setItem(THEME_PRESET_KEY, "neo-brutalist");

    runInlineThemeScript(THEME_SCRIPT);

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.getAttribute("data-theme")).toBe("neo-brutalist");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(themeColorMeta.getAttribute("content")).toBe(THEME_COLORS.light["neo-brutalist"]);
    expect(colorSchemeMeta.getAttribute("content")).toBe("light");
  });

  it("resolves system dark preference when mode is unset or system", () => {
    const { colorSchemeMeta, themeColorMeta } = seedHeadMetaTags();
    setMatchMediaPrefersDark(true);

    runInlineThemeScript(THEME_SCRIPT);

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe(DEFAULT_THEME_PRESET);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(themeColorMeta.getAttribute("content")).toBe(THEME_COLORS.dark);
    expect(colorSchemeMeta.getAttribute("content")).toBe("dark");
  });

  it("falls back safely to defaults when localStorage contains invalid values or throws SecurityError", () => {
    const { colorSchemeMeta, themeColorMeta } = seedHeadMetaTags();
    window.localStorage.setItem(THEME_MODE_KEY, "invalid-mode");
    window.localStorage.setItem(THEME_PRESET_KEY, "unknown-preset");

    runInlineThemeScript(THEME_SCRIPT);

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.getAttribute("data-theme")).toBe(DEFAULT_THEME_PRESET);
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(themeColorMeta.getAttribute("content")).toBe(THEME_COLORS.light[DEFAULT_THEME_PRESET]);
    expect(colorSchemeMeta.getAttribute("content")).toBe("light");

    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Storage disabled", "SecurityError");
      },
    });
    setMatchMediaPrefersDark(true);

    expect(() => runInlineThemeScript(THEME_SCRIPT)).not.toThrow();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe(DEFAULT_THEME_PRESET);
    expect(themeColorMeta.getAttribute("content")).toBe(THEME_COLORS.dark);
  });
});
