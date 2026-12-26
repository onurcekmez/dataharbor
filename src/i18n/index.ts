import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';
import tr from './tr.json';
import type { Locale } from '../core/contracts/messages';

const LOCALE_STORAGE_KEY = 'dataharbor.locale';

export async function loadSavedLocale(): Promise<Locale> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const result = await chrome.storage.local.get(LOCALE_STORAGE_KEY);
      const saved = result[LOCALE_STORAGE_KEY];
      if (saved === 'en' || saved === 'tr') {
        return saved;
      }
    }
  } catch {
    // Fall back to default English if storage is unavailable.
  }
  return 'en';
}

export async function saveLocale(locale: Locale): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [LOCALE_STORAGE_KEY]: locale });
  }
}

export async function initI18n(initialLocale: Locale = 'en'): Promise<typeof i18next> {
  if (!i18next.isInitialized) {
    await i18next.use(initReactI18next).init({
      lng: initialLocale,
      fallbackLng: 'en',
      resources: {
        en: { translation: en },
        tr: { translation: tr },
      },
      interpolation: {
        escapeValue: false,
      },
    });
  } else if (i18next.language !== initialLocale) {
    await i18next.changeLanguage(initialLocale);
  }
  return i18next;
}

export { i18next };
