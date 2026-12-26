import { describe, expect, it } from 'vitest';
import { initI18n, i18next } from '../../src/i18n';
import en from '../../src/i18n/en.json';
import tr from '../../src/i18n/tr.json';

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return collectKeys(value as Record<string, unknown>, path);
    }
    return [path];
  });
}

describe('runtime EN/TR localization', () => {
  it('switches between English and Turkish strings at runtime', async () => {
    await initI18n('en');
    expect(i18next.t('probe.start')).toBe('Start probe overlay');
    expect(i18next.t('probe.statusCancelFailed')).toBe('Could not confirm overlay cleanup');

    await i18next.changeLanguage('tr');
    expect(i18next.t('probe.start')).toBe('Test katmanını başlat');
    expect(i18next.t('probe.statusCancelFailed')).toBe('Katmanın temizlendiği doğrulanamadı');

    await i18next.changeLanguage('en');
    expect(i18next.t('context.ready')).toBe('Ready on current tab');
  });

  it('keeps identical key sets across EN and TR translation files', () => {
    expect(collectKeys(tr).sort()).toEqual(collectKeys(en).sort());
  });
});
