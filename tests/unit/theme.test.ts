import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, detectSystemTheme, loadInitialTheme, saveTheme } from '../../src/ui/theme';

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as Record<string, unknown>).chrome;
  document.documentElement.removeAttribute('data-theme');
});

describe('theme preference utilities', () => {
  it('follows system color preference on first use when storage is empty', async () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('dark'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    expect(detectSystemTheme()).toBe('dark');
    expect(await loadInitialTheme()).toBe('dark');
  });

  it('prefers saved user theme over system preference and applies data-theme', async () => {
    const store: Record<string, unknown> = {};
    (globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: store[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(store, items);
          }),
        },
      },
    };

    await saveTheme('light');
    expect(await loadInitialTheme()).toBe('light');

    applyTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});
