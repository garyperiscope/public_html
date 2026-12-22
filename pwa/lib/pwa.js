const ONLINE_STATUS = 'Онлайн — подложка карты доступна при подключении.';
const OFFLINE_STATUS = 'Офлайн — сохранённый список мест доступен; подложка карты работает только онлайн.';

/**
 * Set up the PWA. All callbacks receive a plain Russian string.
 * install(): Promise<boolean> — true only after the native prompt is accepted.
 * update(): Promise<boolean> — activates a waiting update, then reloads on
 * controllerchange. Returns false when there is no update or activation fails.
 */
export async function setupPwa({ onStatus = () => {}, onInstallAvailable = () => {}, onUpdateAvailable = () => {} } = {}) {
  let registration = null;
  let installPrompt = null;
  let updatePromise = null;

  const api = {
    supported: false,
    registration: null,
    async install() {
      if (!installPrompt) return false;
      const prompt = installPrompt;
      installPrompt = null;
      try {
        await prompt.prompt();
        const result = await prompt.userChoice;
        const accepted = result.outcome === 'accepted';
        onStatus(accepted ? 'Айда установлена.' : 'Установка отменена. Приложение доступно в браузере.');
        return accepted;
      } catch {
        onStatus('Нативная установка недоступна. Приложение доступно в браузере.');
        return false;
      }
    },
    async update() {
      if (updatePromise) return updatePromise;
      const worker = registration?.waiting;
      if (!worker) return false;
      updatePromise = new Promise((resolve) => {
        let finished = false;
        const finish = (updated) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          navigator.serviceWorker.removeEventListener('controllerchange', changed);
          resolve(updated);
          if (updated) window.location.reload();
        };
        const changed = () => finish(true);
        const timer = setTimeout(() => {
          onStatus('Обновление ещё не активировано. Попробуйте позже.');
          finish(false);
        }, 15000);
        navigator.serviceWorker.addEventListener('controllerchange', changed);
        onStatus('Обновляем Айду…');
        try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch { finish(false); }
      });
      try { return await updatePromise; } finally { updatePromise = null; }
    },
  };

  if (typeof window === 'undefined' || typeof navigator === 'undefined'
    || !window.isSecureContext || !('serviceWorker' in navigator)) {
    onStatus('Установка и офлайн-режим недоступны: нужен HTTPS и браузер с поддержкой PWA.');
    return api;
  }

  const connectionStatus = () => onStatus(navigator.onLine === false ? OFFLINE_STATUS : ONLINE_STATUS);
  window.addEventListener('online', connectionStatus);
  window.addEventListener('offline', connectionStatus);
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    onInstallAvailable('Айду можно установить на главный экран.');
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    onStatus('Айда установлена.');
  });
  connectionStatus();

  try {
    const workerUrl = new URL('../sw.js', import.meta.url);
    const scopeUrl = new URL('../', import.meta.url);
    registration = await navigator.serviceWorker.register(workerUrl.href, {
      scope: scopeUrl.href,
      updateViaCache: 'none',
    });
    api.supported = true;
    api.registration = registration;
    const waitingUpdate = () => {
      if (registration.waiting) onUpdateAvailable('Доступна новая версия Айды. Обновить?');
    };
    waitingUpdate();
    const observeInstalling = () => {
      const worker = registration.installing;
      if (!worker) return;
      const stateChanged = () => {
        if (worker.state === 'installed') {
          if (navigator.serviceWorker.controller) waitingUpdate();
          else onStatus('Список мест готов к офлайн-работе. Подложка карты работает только онлайн.');
        } else if (worker.state === 'redundant') {
          onStatus('Не удалось подготовить офлайн-режим. Проверьте подключение и обновите страницу.');
        }
      };
      worker.addEventListener('statechange', stateChanged);
      stateChanged();
    };
    registration.addEventListener('updatefound', observeInstalling);
    observeInstalling();
    // No global controllerchange reload listener: first install never reloads.
  } catch {
    onStatus('Не удалось включить офлайн-режим. Приложение работает онлайн; проверьте HTTPS и подключение.');
  }
  return api;
}
