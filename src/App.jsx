import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MobileScanner, formatLabel } from './scanner.js';
import { playSuccessSound, unlockAudio, vibrateSuccess, vibrateError } from './sound.js';
import { loadScans, saveScans, loadSettings, saveSettings, downloadBlob } from './storage.js';
import { describeScan } from './gs1.js';
import {
  isStandalone,
  isIOS,
  onInstallAvailability,
  promptInstall,
  enterFullscreen,
} from './pwa.js';

const SUCCESS_BANNER_MS = 3200;
const SAME_CODE_VIEW_GAP_MS = 700;
const SAME_CODE_RECOUNT_MS = 1800;
const MAX_UNDO = 25;

function timeLabel(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function buildRow(code, format, now) {
  const info = describeScan(code, format);
  return {
    code,
    format,
    quantity: 1,
    gtin: info?.gtin || null,
    batch: info?.batch || null,
    expiry: info?.expiry || null,
    serial: info?.serial || null,
    firstAt: now,
    lastAt: now,
  };
}

export default function App() {
  const [scans, setScans] = useState(() => loadScans());
  const [settings, setSettings] = useState(() => loadSettings());
  const [scanning, setScanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torch, setTorch] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState(null); // { text, tick }
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [undoDepth, setUndoDepth] = useState(0);
  const [isSecure, setIsSecure] = useState(true);
  const [standalone, setStandalone] = useState(() => isStandalone());
  const [installReady, setInstallReady] = useState(false);
  const [showInstallHelp, setShowInstallHelp] = useState(false);

  const videoRef = useRef(null);
  const scannerRef = useRef(null);
  const detectRef = useRef({ code: '', at: 0 });
  const countRef = useRef({ code: '', at: 0 });
  const bannerTimerRef = useRef(null);
  const wakeLockRef = useRef(null);
  const undoStackRef = useRef([]);

  // Authoritative copies so camera callbacks (registered once at start) never read stale state.
  const scansRef = useRef(scans);
  const settingsRef = useRef(settings);
  scansRef.current = scans;
  settingsRef.current = settings;

  const totalQuantity = useMemo(() => scans.reduce((sum, item) => sum + item.quantity, 0), [scans]);
  const lastScan = useMemo(
    () => (scans.length ? scans.reduce((a, b) => (a.lastAt > b.lastAt ? a : b)) : null),
    [scans],
  );
  const cameraSupported = useMemo(() => MobileScanner.isSupported(), []);

  useEffect(() => {
    saveScans(scans);
  }, [scans]);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    // Stay in sync when the app is launched from the home screen later.
    const media = window.matchMedia?.('(display-mode: standalone)');
    const onDisplayChange = () => setStandalone(isStandalone());
    media?.addEventListener?.('change', onDisplayChange);
    window.addEventListener('appinstalled', onDisplayChange);
    const unsubscribe = onInstallAvailability((ready) => setInstallReady(ready));
    return () => {
      media?.removeEventListener?.('change', onDisplayChange);
      window.removeEventListener('appinstalled', onDisplayChange);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    setIsSecure(typeof window === 'undefined' ? true : window.isSecureContext !== false);
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      try {
        scannerRef.current?.stop();
      } catch {
        /* ignore */
      }
      try {
        wakeLockRef.current?.release?.();
      } catch {
        /* ignore */
      }
    };
  }, []);

  const applyScans = useCallback((next) => {
    scansRef.current = next;
    setScans(next);
  }, []);

  const showBanner = useCallback((text) => {
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    setBanner({ text, tick: Date.now() });
    bannerTimerRef.current = setTimeout(() => setBanner(null), SUCCESS_BANNER_MS);
  }, []);

  const pushUndo = useCallback(() => {
    const snapshot = scansRef.current.map((item) => ({ ...item }));
    undoStackRef.current = [...undoStackRef.current.slice(-(MAX_UNDO - 1)), snapshot];
    setUndoDepth(undoStackRef.current.length);
  }, []);

  /**
   * Registers one scanned item: bumps the quantity of an already-known code or
   * appends a new product row, then fires the loud success feedback.
   */
  const commitScan = useCallback(
    (rawCode, format) => {
      const code = String(rawCode || '').trim();
      if (!code) return;
      pushUndo();
      const now = new Date().toISOString();
      const prev = scansRef.current;
      const known = prev.some((item) => item.code === code);
      const next = known
        ? prev.map((item) =>
            item.code === code ? { ...item, quantity: item.quantity + 1, lastAt: now } : item,
          )
        : [buildRow(code, format, now), ...prev];
      applyScans(next);

      const { soundOn, volume } = settingsRef.current;
      if (soundOn) playSuccessSound(volume);
      vibrateSuccess();
      showBanner('Successfully Scanned');
    },
    [applyScans, pushUndo, showBanner],
  );

  const handleDecoded = useCallback(
    (result) => {
      const text = String(result.text || '').trim();
      if (!text) return;
      const now = Date.now();

      const detect = detectRef.current;
      const stillInView = text === detect.code && now - detect.at < SAME_CODE_VIEW_GAP_MS;
      detectRef.current = { code: text, at: now };
      if (stillInView) return; // same barcode is still held in front of the camera

      const counted = countRef.current;
      if (text === counted.code && now - counted.at < SAME_CODE_RECOUNT_MS) return;
      countRef.current = { code: text, at: now };

      commitScan(text, result.format);
    },
    [commitScan],
  );

  const startScanning = useCallback(async () => {
    setError('');
    setExportNote('');
    if (!cameraSupported) {
      setError(
        'Camera scanning needs a secure (https) page and camera permission. You can still add codes manually below.',
      );
      return;
    }
    if (scannerRef.current) return;
    setStarting(true);
    unlockAudio(); // must happen inside the tap gesture (iOS requires a user action)

    try {
      const scanner = new MobileScanner();
      scannerRef.current = scanner;
      const video = videoRef.current;
      if (video) {
        video.setAttribute('playsinline', 'true');
        video.muted = true;
      }
      const info = await scanner.start(
        video,
        (result) => {
          try {
            handleDecoded(result);
          } catch (err) {
            console.warn('decode handling failed', err);
          }
        },
        (err) => console.warn('scanner warning', err?.message || err),
      );
      setTorchSupported(Boolean(info?.torchSupported));
      setTorch(false);
      setScanning(true);
      setCameraReady(true);
      // App-like immersive scanning on Android; ignored where unsupported (iOS).
      enterFullscreen();

      if ('wakeLock' in navigator) {
        try {
          wakeLockRef.current = await navigator.wakeLock.request('screen');
        } catch {
          /* keeping the screen awake is best effort */
        }
      }
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
        setError(
          'Camera permission was blocked. Allow camera access for this site in your browser settings, then tap Start Scanner again.',
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setError('No camera was found on this device. You can add product codes manually below.');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setError('The camera is busy in another app. Close other apps using the camera and try again.');
      } else {
        setError(
          `Could not start the camera (${err?.message || name || 'unknown error'}). You can still add codes manually below.`,
        );
      }
      vibrateError();
      try {
        scannerRef.current?.stop();
      } catch {
        /* ignore */
      }
      scannerRef.current = null;
      setScanning(false);
    } finally {
      setStarting(false);
    }
  }, [cameraSupported, handleDecoded]);

  const stopScanning = useCallback(() => {
    try {
      scannerRef.current?.stop();
    } catch {
      /* ignore */
    }
    scannerRef.current = null;
    setScanning(false);
    setTorch(false);
    setTorchSupported(false);
    try {
      wakeLockRef.current?.release?.();
    } catch {
      /* ignore */
    }
    wakeLockRef.current = null;
  }, []);

  const toggleTorch = useCallback(async () => {
    const scanner = scannerRef.current;
    if (!scanner) return;
    const next = !torch;
    const ok = await scanner.setTorch(next);
    setTorch(ok ? next : false);
  }, [torch]);

  const toggleSound = useCallback(() => {
    unlockAudio();
    setSettings((prev) => ({ ...prev, soundOn: !prev.soundOn }));
  }, []);

  const changeVolume = useCallback((value) => {
    setSettings((prev) => ({ ...prev, volume: Number(value) }));
  }, []);

  const adjustQuantity = useCallback(
    (code, delta) => {
      const next = scansRef.current
        .map((item) => {
          if (item.code !== code) return item;
          const quantity = Math.max(0, item.quantity + delta);
          return { ...item, quantity, lastAt: new Date().toISOString() };
        })
        .filter((item) => item.quantity > 0);
      applyScans(next);
    },
    [applyScans],
  );

  const removeRow = useCallback(
    (code) => {
      pushUndo();
      applyScans(scansRef.current.filter((item) => item.code !== code));
    },
    [applyScans, pushUndo],
  );

  const undoLast = useCallback(() => {
    const snapshot = undoStackRef.current.pop();
    setUndoDepth(undoStackRef.current.length);
    if (snapshot) applyScans(snapshot);
  }, [applyScans]);

  const clearAll = useCallback(() => {
    if (scansRef.current.length === 0) return;
    pushUndo();
    applyScans([]);
    setBanner(null);
    setExportNote('All scanned products were cleared. Tap Undo to restore them.');
  }, [applyScans, pushUndo]);

  const submitManual = useCallback(
    (event) => {
      event.preventDefault();
      const code = manualCode.trim();
      if (!code) return;
      unlockAudio();
      const looksLikeGs1 = code.startsWith('(') || /^\d{8,14}$/.test(code);
      commitScan(code, looksLikeGs1 ? 'CODE_128' : 'MANUAL');
      setManualCode('');
    },
    [commitScan, manualCode],
  );

  const exportExcel = useCallback(async () => {
    if (scansRef.current.length === 0 || exporting) return;
    setExporting(true);
    setExportNote('');
    try {
      const response = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: scansRef.current,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        }),
      });
      if (!response.ok) {
        let message = `Export failed (${response.status})`;
        try {
          const data = await response.json();
          if (data?.error) message = data.error;
        } catch {
          /* ignore non-JSON error body */
        }
        throw new Error(message);
      }
      const blob = await response.blob();
      const fileName = response.headers.get('X-Export-File') || 'Scanned-Products.xlsx';
      downloadBlob(blob, fileName);
      const total = scansRef.current.reduce((sum, item) => sum + item.quantity, 0);
      setExportNote(
        `Excel file ready: ${fileName} (${scansRef.current.length} product line(s), total quantity ${total}).`,
      );
      showBanner('Excel Downloaded');
    } catch (err) {
      setExportNote(err?.message || 'Could not create the Excel file. Please try again.');
      vibrateError();
    } finally {
      setExporting(false);
    }
  }, [exporting, showBanner]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <h1>Scan &amp; Count</h1>
            <p>QR Code &amp; Manufacturing Barcode Reader</p>
          </div>
        </div>
        <div className="topbar-actions">
          {!standalone && (
            <button
              type="button"
              className="chip chip-install"
              onClick={async () => {
                if (installReady) {
                  const accepted = await promptInstall();
                  if (accepted) setStandalone(true);
                } else {
                  setShowInstallHelp(true);
                }
              }}
            >
              ⬇ Install App
            </button>
          )}
          <button
            type="button"
            className={`chip ${settings.soundOn ? 'chip-on' : ''}`}
            onClick={toggleSound}
            aria-pressed={settings.soundOn}
          >
            {settings.soundOn ? '🔊 Sound On' : '🔇 Sound Off'}
          </button>
          <button
            type="button"
            className="chip"
            onClick={() => {
              unlockAudio();
              playSuccessSound(settings.volume);
            }}
            aria-label="Test success sound"
          >
            🔔 Test
          </button>
        </div>
      </header>

      <main className="scanner-window">
        <div className="viewport">
          <video
            ref={videoRef}
            className={`camera ${scanning ? 'camera-live' : ''}`}
            playsInline
            muted
            autoPlay
            aria-label="Camera viewfinder"
          />

          {!cameraReady && (
            <div className="viewport-idle">
              <div className="idle-badge">Single scan window</div>
              <h2>{cameraSupported ? 'Tap Start Scanner to begin' : 'Camera unavailable — manual entry below'}</h2>
              <p>
                Point your phone at a QR code or manufacturing barcode. Every successful read adds the product
                and its quantity automatically.
              </p>
            </div>
          )}

          {scanning && (
            <>
              <div className="frame-guide" aria-hidden="true">
                <span className="corner tl" />
                <span className="corner tr" />
                <span className="corner bl" />
                <span className="corner br" />
                <span className="scan-line" />
              </div>
              <div className="live-pill">
                <span className="live-dot" /> Scanning…
              </div>
            </>
          )}

          {banner && (
            <div key={banner.tick} className="success-banner" role="status" aria-live="assertive">
              <span className="success-check" aria-hidden="true">
                ✔
              </span>
              <span className="success-text">{banner.text}</span>
            </div>
          )}
        </div>

        <div className="scanner-controls">
          {!scanning ? (
            <button type="button" className="btn primary big" onClick={startScanning} disabled={starting}>
              {starting ? 'Starting camera…' : 'Start Scanner'}
            </button>
          ) : (
            <button type="button" className="btn ghost big" onClick={stopScanning}>
              Stop Scanner
            </button>
          )}
          {scanning && torchSupported && (
            <button type="button" className={`btn ghost ${torch ? 'active' : ''}`} onClick={toggleTorch}>
              {torch ? 'Torch On' : 'Torch Off'}
            </button>
          )}
        </div>

        {error && (
          <p className="alert alert-error" role="alert">
            {error}
          </p>
        )}
        {exportNote && (
          <p className="alert alert-info" role="status">
            {exportNote}
          </p>
        )}
      </main>

      <section className="stats" aria-label="Scanning totals">
        <div className="stat">
          <span className="stat-label">Products</span>
          <strong className="stat-value">{scans.length}</strong>
        </div>
        <div className="stat stat-highlight">
          <span className="stat-label">Scanned Quantity</span>
          <strong className="stat-value">{totalQuantity}</strong>
        </div>
        <div className="stat">
          <span className="stat-label">Last Scan</span>
          <strong className="stat-value small">{lastScan ? timeLabel(lastScan.lastAt) : '—'}</strong>
        </div>
      </section>

      <section className="actions">
        <button
          type="button"
          className="btn export"
          onClick={exportExcel}
          disabled={exporting || scans.length === 0}
        >
          {exporting ? 'Preparing Excel…' : '⬇ Download Excel'}
        </button>
        <button type="button" className="btn ghost" onClick={undoLast} disabled={undoDepth === 0}>
          Undo
        </button>
        <button type="button" className="btn danger" onClick={clearAll} disabled={scans.length === 0}>
          Clear
        </button>
      </section>

      <form className="manual-entry" onSubmit={submitManual}>
        <label htmlFor="manual-code" className="sr-only">
          Add barcode manually
        </label>
        <input
          id="manual-code"
          type="text"
          inputMode="text"
          autoComplete="off"
          placeholder="Add barcode / QR data manually"
          value={manualCode}
          onChange={(event) => setManualCode(event.target.value)}
        />
        <button type="submit" className="btn ghost" disabled={manualCode.trim().length === 0}>
          Add
        </button>
      </form>

      <section className="list" aria-label="Scanned products">
        <div className="list-head">
          <h2>Scanned Products</h2>
          {settings.soundOn && (
            <label className="volume">
              <span>Beep volume</span>
              <input
                type="range"
                min="0.2"
                max="1"
                step="0.05"
                value={settings.volume}
                onChange={(event) => changeVolume(event.target.value)}
              />
            </label>
          )}
        </div>

        {scans.length === 0 ? (
          <p className="empty">
            No products scanned yet. Start the scanner, then aim at a QR code or barcode — each read is added
            here with its quantity.
          </p>
        ) : (
          <ul className="rows">
            {scans.map((item) => (
              <li key={item.code} className="row">
                <div className="row-main">
                  <p className="row-code">{item.code}</p>
                  <div className="row-meta">
                    <span className="badge">{formatLabel(item.format)}</span>
                    {item.gtin && <span className="badge badge-alt">GTIN {item.gtin}</span>}
                    {item.batch && <span className="badge badge-alt">Lot {item.batch}</span>}
                    {item.expiry && <span className="badge badge-alt">Exp {item.expiry}</span>}
                    {item.serial && <span className="badge badge-alt">SN {item.serial}</span>}
                    <span className="row-time">{timeLabel(item.lastAt)}</span>
                  </div>
                </div>
                <div className="stepper" role="group" aria-label={`Quantity for ${item.code}`}>
                  <button
                    type="button"
                    onClick={() => adjustQuantity(item.code, -1)}
                    aria-label="Decrease quantity"
                  >
                    −
                  </button>
                  <span className="qty" aria-live="polite">
                    {item.quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => adjustQuantity(item.code, 1)}
                    aria-label="Increase quantity"
                  >
                    +
                  </button>
                </div>
                <button
                  type="button"
                  className="row-remove"
                  onClick={() => removeRow(item.code)}
                  aria-label={`Remove ${item.code}`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="footnote">
        Works on Android (Chrome) and iPhone (Safari). Tap <strong>Install App</strong> to add it to your home
        screen and open it full-screen like a normal mobile app. The Excel file lists every scanned product with
        its total quantity.
        {!isSecure && (
          <strong className="warn">
            {' '}
            Camera scanning requires HTTPS. Open this page over https to use the camera.
          </strong>
        )}
      </footer>

      {showInstallHelp && (
        <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-label="Install the scanner app">
          <div className="sheet">
            <h2>Install Scan &amp; Count like an app</h2>
            {isIOS() ? (
              <ol className="sheet-steps">
                <li>
                  Open this page in <strong>Safari</strong>.
                </li>
                <li>
                  Tap the <strong>Share</strong> button (
                  <span aria-hidden="true">□↑</span>).
                </li>
                <li>
                  Choose <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.
                </li>
                <li>Launch it from the home screen — it opens full-screen with no browser bars.</li>
              </ol>
            ) : (
              <ol className="sheet-steps">
                <li>
                  Open the browser menu (<strong>⋮</strong>) in Chrome or Edge.
                </li>
                <li>
                  Tap <strong>Add to Home screen</strong> / <strong>Install app</strong>.
                </li>
                <li>Confirm — the scanner then launches full-screen from your home screen.</li>
              </ol>
            )}
            <button type="button" className="btn primary" onClick={() => setShowInstallHelp(false)}>
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
