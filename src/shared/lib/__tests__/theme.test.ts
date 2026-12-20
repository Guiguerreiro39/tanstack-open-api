import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyTheme,
  DEFAULT_THEME_MODE,
  DEFAULT_THEME_PRESET,
  getThemeColor,
  getThemeMode,
  getThemePreset,
  resolveThemeMode,
  setThemeMode,
  setThemePreset,
  THEME_COLORS,
  THEME_INIT_SCRIPT,
  useTheme,
} from "../theme";

function setMetaTag(name: string, content: string): HTMLMetaElement {
  let meta = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = document.createElement("meta");
    meta.setAttribute("name", name);
    document.head.appendChild(meta);
  }
  meta.setAttribute("content", content);
  return meta;
}

describe("Theme Controller & Presets (src/shared/lib/theme.ts)", () => {
  let mediaQueryListeners: Array<(e: { matches: boolean }) => void> = [];
  let systemPrefersDark = false;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
    document.head
      .querySelectorAll('meta[name="theme-color"], meta[name="color-scheme"]')
      .forEach((el) => {
        el.remove();
      });
    mediaQueryListeners = [];
    systemPrefersDark = false;

    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("dark") ? systemPrefersDark : !systemPrefersDark,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn((_event: string, callback: (e: { matches: boolean }) => void) => {
          if (_event === "change") {
            mediaQueryListeners.push(callback);
          }
        }),
        removeEventListener: vi.fn(
          (_event: string, callback: (e: { matches: boolean }) => void) => {
            mediaQueryListeners = mediaQueryListeners.filter((cb) => cb !== callback);
          },
        ),
        dispatchEvent: vi.fn(),
      })),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setThemeMode(DEFAULT_THEME_MODE);
    setThemePreset(DEFAULT_THEME_PRESET);
    localStorage.clear();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
    document.head
      .querySelectorAll('meta[name="theme-color"], meta[name="color-scheme"]')
      .forEach((el) => {
        el.remove();
      });
  });

  it("defaults to 'system' mode and 'warm-tactile' preset when storage is empty", () => {
    expect(getThemeMode()).toBe("system");
    expect(getThemePreset()).toBe("warm-tactile");
  });

  it("persists theme mode and updates documentElement classes", () => {
    setThemeMode("dark");
    expect(localStorage.getItem("theme-mode")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(getThemeMode()).toBe("dark");

    setThemeMode("light");
    expect(localStorage.getItem("theme-mode")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(getThemeMode()).toBe("light");
  });

  it("persists theme preset and sets data-theme attribute on documentElement", () => {
    setThemePreset("editorial-slate");
    expect(localStorage.getItem("theme-preset")).toBe("editorial-slate");
    expect(document.documentElement.getAttribute("data-theme")).toBe("editorial-slate");
    expect(getThemePreset()).toBe("editorial-slate");

    setThemePreset("neo-brutalist");
    expect(localStorage.getItem("theme-preset")).toBe("neo-brutalist");
    expect(document.documentElement.getAttribute("data-theme")).toBe("neo-brutalist");
    expect(getThemePreset()).toBe("neo-brutalist");
  });

  it("resolves 'system' mode based on matchMedia preference", () => {
    systemPrefersDark = true;
    setThemeMode("system");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    systemPrefersDark = false;
    setThemeMode("system");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("reactively updates state in useTheme hook", () => {
    const { result } = renderHook(() => useTheme());

    expect(result.current.mode).toBe("system");
    expect(result.current.preset).toBe("warm-tactile");

    act(() => {
      result.current.setMode("dark");
    });
    expect(result.current.mode).toBe("dark");
    expect(result.current.resolvedMode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    act(() => {
      result.current.setPreset("editorial-slate");
    });
    expect(result.current.preset).toBe("editorial-slate");
    expect(document.documentElement.getAttribute("data-theme")).toBe("editorial-slate");

    act(() => {
      result.current.toggleMode();
    });
    expect(result.current.mode).toBe("light");
    expect(result.current.resolvedMode).toBe("light");
  });

  it("falls back to in-memory state when localStorage throws SecurityError or QuotaExceededError", () => {
    const securityError = new DOMException("Storage disabled", "SecurityError");
    const getItemSpy = vi.spyOn(window.localStorage, "getItem").mockImplementation(() => {
      throw securityError;
    });
    const setItemSpy = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    try {
      expect(getThemeMode()).toBe("system");
      expect(getThemePreset()).toBe("warm-tactile");

      const { result } = renderHook(() => useTheme());

      act(() => {
        result.current.setMode("dark");
        result.current.setPreset("neo-brutalist");
      });

      expect(getThemeMode()).toBe("dark");
      expect(getThemePreset()).toBe("neo-brutalist");
      expect(result.current.mode).toBe("dark");
      expect(result.current.preset).toBe("neo-brutalist");
      expect(result.current.resolvedMode).toBe("dark");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.getAttribute("data-theme")).toBe("neo-brutalist");
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
    }
  });

  it("preserves in-memory override when localStorage.setItem throws while getItem returns null", () => {
    const setItemSpy = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    try {
      setThemeMode("dark");
      setThemePreset("editorial-slate");

      expect(getThemeMode()).toBe("dark");
      expect(getThemePreset()).toBe("editorial-slate");
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("prefers in-memory session override over stale localStorage values when setItem throws QuotaExceededError", () => {
    localStorage.setItem("theme-mode", "light");
    localStorage.setItem("theme-preset", "warm-tactile");

    const { result } = renderHook(() => useTheme());
    expect(result.current.mode).toBe("light");
    expect(result.current.preset).toBe("warm-tactile");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.getAttribute("data-theme")).toBe("warm-tactile");

    const setItemSpy = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    try {
      act(() => {
        setThemeMode("dark");
        setThemePreset("editorial-slate");
      });

      expect(getThemeMode()).toBe("dark");
      expect(getThemePreset()).toBe("editorial-slate");
      expect(result.current.mode).toBe("dark");
      expect(result.current.resolvedMode).toBe("dark");
      expect(result.current.preset).toBe("editorial-slate");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.getAttribute("data-theme")).toBe("editorial-slate");
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("handles missing or throwing matchMedia without throwing", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(resolveThemeMode("system")).toBe("light");

    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation(() => {
        throw new Error("matchMedia unavailable");
      }),
    );

    expect(resolveThemeMode("system")).toBe("light");
    const { result, unmount } = renderHook(() => useTheme());
    expect(result.current.resolvedMode).toBe("light");
    expect(() => unmount()).not.toThrow();
  });

  it("only reacts to cross-tab storage events originating from window.localStorage", () => {
    const { result } = renderHook(() => useTheme());
    expect(result.current.mode).toBe("system");

    // Mutate underlying storage out-of-band (simulating another tab)
    localStorage.setItem("theme-mode", "dark");

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "theme-mode",
          newValue: "dark",
          storageArea: window.sessionStorage,
        }),
      );
    });
    expect(result.current.mode).toBe("system");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "theme-mode",
          newValue: "dark",
          storageArea: window.localStorage,
        }),
      );
    });
    expect(result.current.mode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("synchronizes meta[name='theme-color'] and meta[name='color-scheme'] across modes and presets", () => {
    const themeColorMeta = setMetaTag("theme-color", "#000000");
    const colorSchemeMeta = setMetaTag("color-scheme", "light dark");

    applyTheme("light", "warm-tactile");
    expect(themeColorMeta.getAttribute("content")).toBe("#fff8f3");
    expect(colorSchemeMeta.getAttribute("content")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");

    setThemePreset("editorial-slate");
    expect(themeColorMeta.getAttribute("content")).toBe("#f4f7fa");

    setThemePreset("neo-brutalist");
    expect(themeColorMeta.getAttribute("content")).toBe("#fdfdfd");

    setThemeMode("dark");
    expect(themeColorMeta.getAttribute("content")).toBe("#140f0d");
    expect(colorSchemeMeta.getAttribute("content")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");

    expect(getThemeColor("dark", "editorial-slate")).toBe(THEME_COLORS.dark);
    expect(getThemeColor("light", "editorial-slate")).toBe("#f4f7fa");
  });

  it("executes THEME_INIT_SCRIPT synchronously before first paint including meta sync and blocked storage", () => {
    const themeColorMeta = setMetaTag("theme-color", "#fff8f3");
    const colorSchemeMeta = setMetaTag("color-scheme", "light dark");

    localStorage.setItem("theme-mode", "dark");
    localStorage.setItem("theme-preset", "editorial-slate");

    new Function(THEME_INIT_SCRIPT)();

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("editorial-slate");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(themeColorMeta.getAttribute("content")).toBe("#140f0d");
    expect(colorSchemeMeta.getAttribute("content")).toBe("dark");

    // Invalid stored values fall back safely to defaults
    localStorage.setItem("theme-mode", "invalid-mode");
    localStorage.setItem("theme-preset", "invalid-preset");
    systemPrefersDark = false;

    new Function(THEME_INIT_SCRIPT)();

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.getAttribute("data-theme")).toBe("warm-tactile");
    expect(themeColorMeta.getAttribute("content")).toBe("#fff8f3");
    expect(colorSchemeMeta.getAttribute("content")).toBe("light");

    // Blocked storage does not throw
    const getItemSpy = vi.spyOn(window.localStorage, "getItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    try {
      expect(() => new Function(THEME_INIT_SCRIPT)()).not.toThrow();
    } finally {
      getItemSpy.mockRestore();
    }
  });
});
