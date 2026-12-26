export type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'dataharbor.theme';

export function detectSystemTheme(): ThemeMode {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export async function loadInitialTheme(): Promise<ThemeMode> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const result = await chrome.storage.local.get(THEME_STORAGE_KEY);
      const saved = result[THEME_STORAGE_KEY];
      if (saved === 'light' || saved === 'dark') {
        return saved;
      }
    }
  } catch {
    // Fall back to system preference when storage is unavailable.
  }
  return detectSystemTheme();
}

export async function saveTheme(theme: ThemeMode): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [THEME_STORAGE_KEY]: theme });
  }
}

export function applyTheme(theme: ThemeMode): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
  }
}
