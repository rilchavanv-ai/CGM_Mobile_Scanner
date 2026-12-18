const STORAGE_KEY = 'cgm-scanner-scans-v1';
const SETTINGS_KEY = 'cgm-scanner-settings-v1';

export function loadScans() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.code === 'string' && item.code.length > 0)
      .map((item) => ({
        code: item.code,
        format: item.format || 'UNKNOWN',
        quantity: Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1,
        gtin: item.gtin || null,
        batch: item.batch || null,
        expiry: item.expiry || null,
        serial: item.serial || null,
        firstAt: item.firstAt || new Date().toISOString(),
        lastAt: item.lastAt || item.firstAt || new Date().toISOString(),
      }));
  } catch {
    return [];
  }
}

export function saveScans(scans) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(scans.slice(0, 5000)));
  } catch {
    /* storage full or disabled */
  }
}

export function loadSettings() {
  const defaults = { soundOn: true, volume: 1 };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      soundOn: parsed.soundOn !== false,
      volume: Number.isFinite(parsed.volume) ? Math.min(1, Math.max(0, parsed.volume)) : 1,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* ignore */
  }
}

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke later so iOS Safari has time to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}
