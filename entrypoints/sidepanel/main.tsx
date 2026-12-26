import React from 'react';
import ReactDOM from 'react-dom/client';
import '../../src/ui/tokens.css';
import './styles.css';
import { initI18n, loadSavedLocale } from '../../src/i18n';
import { applyTheme, loadInitialTheme } from '../../src/ui/theme';
import { App } from './App';

async function bootstrap(): Promise<void> {
  const [initialLocale, initialTheme] = await Promise.all([
    loadSavedLocale(),
    loadInitialTheme(),
  ]);
  applyTheme(initialTheme);
  await initI18n(initialLocale);

  const root = document.getElementById('root');
  if (!root) {
    return;
  }

  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App initialLocale={initialLocale} initialTheme={initialTheme} />
    </React.StrictMode>,
  );
}

void bootstrap();
