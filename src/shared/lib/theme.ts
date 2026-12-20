import { useEffect, useSyncExternalStore } from "react";

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedThemeMode = "light" | "dark";
export type ThemePreset = "warm-tactile" | "editorial-slate" | "neo-brutalist";

export const THEME_MODE_KEY = "theme-mode";
export const THEME_PRESET_KEY = "theme-preset";
export const DEFAULT_THEME_MODE: ThemeMode = "system";
export const DEFAULT_THEME_PRESET: ThemePreset = "warm-tactile";

export const THEME_COLORS: Readonly<{
  readonly dark: string;
  readonly light: Readonly<Record<ThemePreset, string>>;
}> = {
  dark: "#140f0d",
  light: {
    "warm-tactile": "#fff8f3",
    "editorial-slate": "#f4f7fa",
    "neo-brutalist": "#fdfdfd",
  },
};

export function getThemeColor(
  resolvedMode: ResolvedThemeMode,
  preset: ThemePreset = DEFAULT_THEME_PRESET,
): string {
  return resolvedMode === "dark" ? THEME_COLORS.dark : THEME_COLORS.light[preset];
}

export const THEME_INIT_SCRIPT = `
(function() {
  try {
    var storedMode = null;
    var storedPreset = null;
    try {
      storedMode = window.localStorage.getItem("${THEME_MODE_KEY}");
      storedPreset = window.localStorage.getItem("${THEME_PRESET_KEY}");
    } catch (e) {}
    var lightColors = ${JSON.stringify(THEME_COLORS.light)};
    var mode = storedMode === "light" || storedMode === "dark" || storedMode === "system" ? storedMode : "${DEFAULT_THEME_MODE}";
    var preset = storedPreset && Object.prototype.hasOwnProperty.call(lightColors, storedPreset) ? storedPreset : "${DEFAULT_THEME_PRESET}";
    var prefersDark = false;
    try {
      prefersDark = typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch (e) {}
    var resolved = mode === "dark" || (mode === "system" && prefersDark) ? "dark" : "light";
    var root = document.documentElement;
    root.setAttribute("data-theme", preset);
    if (resolved === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    root.style.colorScheme = resolved;
    var themeColor = resolved === "dark" ? "${THEME_COLORS.dark}" : (lightColors[preset] || "${THEME_COLORS.light[DEFAULT_THEME_PRESET]}");
    var themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute("content", themeColor);
    }
    var colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) {
      colorSchemeMeta.setAttribute("content", resolved);
    }
  } catch (e) {}
})();
`;

export const THEME_PRESETS: ReadonlyArray<{
  readonly id: ThemePreset;
  readonly label: string;
  readonly description: string;
}> = [
  {
    id: "warm-tactile",
    label: "Warm Tactile Studio",
    description: "Terracotta, sage & parchment with offset tactile elevation",
  },
  {
    id: "editorial-slate",
    label: "Editorial Slate",
    description: "Cool slate, indigo & emerald with diffuse elevation",
  },
  {
    id: "neo-brutalist",
    label: "Neo Brutalist",
    description: "High-contrast cobalt, citron & crisp hard shadows",
  },
];

type ThemeListener = () => void;
const listeners = new Set<ThemeListener>();

let memoryMode: ThemeMode | null = null;
let memoryPreset: ThemePreset | null = null;

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function isThemeMode(value: string | null): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

function isThemePreset(value: string | null): value is ThemePreset {
  return value !== null && Object.hasOwn(THEME_COLORS.light, value);
}

function getDarkMediaQuery(): MediaQueryList | null {
  try {
    if (typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)");
    }
  } catch {
    // Fall back to null when matchMedia is unavailable or throws.
  }
  return null;
}

function readStorageItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function syncMetaTag(name: string, content: string): void {
  const existing = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (existing) {
    existing.setAttribute("content", content);
    return;
  }
  if (document.head) {
    const meta = document.createElement("meta");
    meta.setAttribute("name", name);
    meta.setAttribute("content", content);
    document.head.appendChild(meta);
  }
}

export function getThemeMode(): ThemeMode {
  if (!isBrowser()) return DEFAULT_THEME_MODE;
  if (memoryMode !== null) {
    return memoryMode;
  }
  const stored = readStorageItem(THEME_MODE_KEY);
  if (isThemeMode(stored)) {
    return stored;
  }
  return DEFAULT_THEME_MODE;
}

export function getThemePreset(): ThemePreset {
  if (!isBrowser()) return DEFAULT_THEME_PRESET;
  if (memoryPreset !== null) {
    return memoryPreset;
  }
  const stored = readStorageItem(THEME_PRESET_KEY);
  if (isThemePreset(stored)) {
    return stored;
  }
  return DEFAULT_THEME_PRESET;
}

export function resolveThemeMode(mode: ThemeMode = getThemeMode()): ResolvedThemeMode {
  if (!isBrowser()) return "light";
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return getDarkMediaQuery()?.matches ? "dark" : "light";
}

export function applyTheme(
  mode: ThemeMode = getThemeMode(),
  preset: ThemePreset = getThemePreset(),
): void {
  if (!isBrowser()) return;

  const resolved = resolveThemeMode(mode);
  const root = document.documentElement;

  if (resolved === "dark") {
    root.classList.add("dark");
  } else {
    root.classList.remove("dark");
  }

  root.setAttribute("data-theme", preset);
  root.style.colorScheme = resolved;
  syncMetaTag("theme-color", getThemeColor(resolved, preset));
  syncMetaTag("color-scheme", resolved);
}

export function setThemeMode(mode: ThemeMode): void {
  if (!isBrowser()) return;
  const persisted = writeStorageItem(THEME_MODE_KEY, mode);
  memoryMode = persisted ? null : mode;
  applyTheme(mode, getThemePreset());
  notify();
}

export function setThemePreset(preset: ThemePreset): void {
  if (!isBrowser()) return;
  const persisted = writeStorageItem(THEME_PRESET_KEY, preset);
  memoryPreset = persisted ? null : preset;
  applyTheme(getThemeMode(), preset);
  notify();
}

function subscribe(callback: ThemeListener): () => void {
  listeners.add(callback);

  if (isBrowser()) {
    const handleStorage = (event: StorageEvent) => {
      let local: Storage | null = null;
      try {
        local = window.localStorage;
      } catch {
        return;
      }
      if (event.storageArea !== local) {
        return;
      }
      if (event.key === null || event.key === THEME_MODE_KEY || event.key === THEME_PRESET_KEY) {
        if (event.key === null || event.key === THEME_MODE_KEY) {
          memoryMode = null;
        }
        if (event.key === null || event.key === THEME_PRESET_KEY) {
          memoryPreset = null;
        }
        applyTheme();
        callback();
      }
    };

    const mediaQuery = getDarkMediaQuery();

    const handleMedia = () => {
      if (getThemeMode() === "system") {
        applyTheme();
        callback();
      }
    };

    window.addEventListener("storage", handleStorage);
    try {
      mediaQuery?.addEventListener?.("change", handleMedia);
    } catch {
      // Ignore environments where MediaQueryList.addEventListener throws.
    }

    return () => {
      listeners.delete(callback);
      window.removeEventListener("storage", handleStorage);
      try {
        mediaQuery?.removeEventListener?.("change", handleMedia);
      } catch {
        // Ignore cleanup failures in restricted environments.
      }
    };
  }

  return () => {
    listeners.delete(callback);
  };
}

interface ThemeSnapshot {
  mode: ThemeMode;
  preset: ThemePreset;
  resolvedMode: ResolvedThemeMode;
}

let cachedSnapshot: ThemeSnapshot = {
  mode: DEFAULT_THEME_MODE,
  preset: DEFAULT_THEME_PRESET,
  resolvedMode: "light",
};

function getSnapshot(): ThemeSnapshot {
  const mode = getThemeMode();
  const preset = getThemePreset();
  const resolvedMode = resolveThemeMode(mode);

  if (
    cachedSnapshot.mode !== mode ||
    cachedSnapshot.preset !== preset ||
    cachedSnapshot.resolvedMode !== resolvedMode
  ) {
    cachedSnapshot = { mode, preset, resolvedMode };
  }
  return cachedSnapshot;
}

function getServerSnapshot(): ThemeSnapshot {
  return {
    mode: DEFAULT_THEME_MODE,
    preset: DEFAULT_THEME_PRESET,
    resolvedMode: "light",
  };
}

export function useTheme() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    applyTheme(snapshot.mode, snapshot.preset);
  }, [snapshot.mode, snapshot.preset]);

  const toggleMode = () => {
    const nextMode: ThemeMode = snapshot.resolvedMode === "dark" ? "light" : "dark";
    setThemeMode(nextMode);
  };

  return {
    mode: snapshot.mode,
    preset: snapshot.preset,
    resolvedMode: snapshot.resolvedMode,
    setMode: setThemeMode,
    setPreset: setThemePreset,
    toggleMode,
  };
}
