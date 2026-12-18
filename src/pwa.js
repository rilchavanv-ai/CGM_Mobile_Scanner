// Progressive Web App helpers so the scanner behaves like an installed mobile app:
// captured install prompt (Android/Chrome), iOS "Add to Home Screen" guidance,
// standalone detection and full-screen launch while scanning.

let deferredPrompt = null;
const availableListeners = new Set();

export function isStandalone() {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
    if (window.matchMedia?.('(display-mode: fullscreen)').matches) return true;
  } catch {
    /* ignore */
  }
  return window.navigator?.standalone === true;
}

export function isIOS() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const iOSDevice = /iPad|iPhone|iPod/.test(ua);
  // iPadOS 13+ reports itself as a Mac with touch support.
  const iPadOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  return iOSDevice || iPadOS;
}

export function canInstallPrompt() {
  return Boolean(deferredPrompt);
}

function notify() {
  availableListeners.forEach((listener) => {
    try {
      listener(canInstallPrompt());
    } catch {
      /* ignore */
    }
  });
}

/** Registers global install listeners once; returns an unsubscribe function. */
export function onInstallAvailability(listener) {
  availableListeners.add(listener);

  if (typeof window !== 'undefined' && !window.__scanCountInstallBound) {
    window.__scanCountInstallBound = true;
    window.addEventListener('beforeinstallprompt', (event) => {
      // Prevent the mini-infobar and show our own in-app install button instead.
      event.preventDefault();
      deferredPrompt = event;
      notify();
    });
    window.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      notify();
    });
    // If the prompt was already captured before the app mounted, reflect it now.
    if (deferredPrompt) notify();
  }

  listener(canInstallPrompt());
  return () => availableListeners.delete(listener);
}

/** Shows the native install prompt. Resolves true when the user accepts. */
export async function promptInstall() {
  if (!deferredPrompt) return false;
  try {
    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    const accepted = choice?.outcome === 'accepted';
    deferredPrompt = null;
    notify();
    return accepted;
  } catch {
    return false;
  }
}

/**
 * Best-effort full-screen launch (Android Chrome). On iOS this is a no-op
 * because installed standalone mode already hides the browser chrome.
 */
export async function enterFullscreen() {
  if (typeof document === 'undefined') return;
  const el = document.documentElement;
  if (!el?.requestFullscreen || document.fullscreenElement) return;
  try {
    await el.requestFullscreen({ navigationUI: 'hide' });
  } catch {
    /* full screen is optional */
  }
}

export function exitFullscreen() {
  try {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen?.();
    }
  } catch {
    /* ignore */
  }
}
