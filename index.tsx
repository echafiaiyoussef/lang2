
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { registerSW } from 'virtual:pwa-register';

const RELOAD_GUARD_KEY = 'ghasil_last_auto_reload_at';
let isReloading = false;

function triggerAppReload() {
  if (isReloading) return;
  try {
    const lastReloadAt = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || '0');
    if (Date.now() - lastReloadAt < 10_000) {
      return;
    }
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch {
    // Ignore sessionStorage errors in restricted browser modes
  }
  isReloading = true;
  window.location.reload();
}

let initialClaimHandled = Boolean(
  typeof navigator !== 'undefined' && navigator.serviceWorker?.controller
);
let swRegistration: ServiceWorkerRegistration | undefined;
let initialServerVersion: string | null = null;
let lastUpdateCheckAt = 0;

async function checkForAppUpdate(force = false) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const now = Date.now();
  if (!force && now - lastUpdateCheckAt < 30_000) return;
  lastUpdateCheckAt = now;

  try {
    await swRegistration?.update();
  } catch {
    // Ignore transient SW update errors when offline
  }

  try {
    const res = await fetch('/api/version', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const latestVersion = typeof data?.version === 'string' ? data.version : null;
    if (!latestVersion || latestVersion === 'dev') return;

    if (!initialServerVersion) {
      initialServerVersion = latestVersion;
      return;
    }

    if (latestVersion !== initialServerVersion) {
      try {
        await swRegistration?.update();
      } catch {
        // Continue to reload so browser fetches new assets
      }
      triggerAppReload();
    }
  } catch {
    // Ignore network errors while offline
  }
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!initialClaimHandled) {
      initialClaimHandled = true;
      return;
    }
    triggerAppReload();
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    triggerAppReload();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void checkForAppUpdate(false);
    }
  });

  window.addEventListener('online', () => {
    void checkForAppUpdate(true);
  });

  window.setInterval(() => {
    void checkForAppUpdate(true);
  }, 3 * 60 * 1000);

  void checkForAppUpdate(true);
}

const updateSW = registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    swRegistration = registration;
    if (registration) {
      void registration.update().catch(() => {});
    }
  },
  onNeedRefresh() {
    void updateSW(true);
  },
  onOfflineReady() {
    console.log('PWA: App is ready to work offline without internet');
  },
});

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
