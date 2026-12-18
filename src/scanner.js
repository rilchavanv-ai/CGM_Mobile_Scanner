import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

export const SUPPORTED_FORMATS = [
  BarcodeFormat.QR_CODE,
  BarcodeFormat.DATA_MATRIX,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.CODE_93,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.ITF,
  BarcodeFormat.CODABAR,
  BarcodeFormat.PDF_417,
];

export const FORMAT_LABELS = {
  QR_CODE: 'QR Code',
  DATA_MATRIX: 'Data Matrix',
  CODE_128: 'Code 128',
  CODE_39: 'Code 39',
  CODE_93: 'Code 93',
  EAN_13: 'EAN-13',
  EAN_8: 'EAN-8',
  UPC_A: 'UPC-A',
  UPC_E: 'UPC-E',
  ITF: 'ITF',
  CODABAR: 'Codabar',
  PDF_417: 'PDF417',
};

export function formatLabel(format) {
  return FORMAT_LABELS[format] || format || 'Barcode';
}

/**
 * Thin wrapper around ZXing's browser reader configured for QR codes and
 * manufacturing 1D/2D barcodes from a live camera stream.
 */
export class MobileScanner {
  constructor() {
    this.reader = null;
    this.controls = null;
    this.stream = null;
    this.torchSupported = false;
    this.torchOn = false;
  }

  static isSupported() {
    if (typeof navigator === 'undefined') return false;
    const secure = typeof window === 'undefined' ? false : window.isSecureContext !== false;
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && secure;
  }

  _buildReader() {
    const hints = new Map();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, SUPPORTED_FORMATS);
    hints.set(DecodeHintType.TRY_HARDER, true);
    return new BrowserMultiFormatReader(hints, {
      delayBetweenScanAttempts: 110,
      delayBetweenScanSuccess: 350,
    });
  }

  /**
   * Starts the rear camera and decodes continuously.
   * @param {HTMLVideoElement} video
   * @param {(result: { text: string, format: string, timestamp: number }) => void} onResult
   * @param {(error: Error) => void} [onError]
   */
  async start(video, onResult, onError) {
    this.reader = this._buildReader();
    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        focusMode: { ideal: 'continuous' },
      },
    };

    let lastFired = 0;
    let lastText = '';
    this.controls = await this.reader.decodeFromConstraints(constraints, video, (result, error) => {
      if (result) {
        lastText = result.getText();
        lastFired = Date.now();
        onResult({
          text: lastText,
          format: BarcodeFormat[result.getBarcodeFormat()] || 'UNKNOWN',
          timestamp: lastFired,
        });
        return;
      }
      // NotFoundException is the normal "nothing in view yet" case.
      if (error && !String(error.name || '').includes('NotFoundException')) {
        const message = String(error.message || error);
        if (!message.includes('NotFound')) {
          if (typeof onError === 'function') onError(error);
        }
      }
    });

    const stream = await this._resolveStream(video);
    this.stream = stream;
    this._detectTorch(stream);
    this._configureFocus(stream);
    return { torchSupported: this.torchSupported };
  }

  async _resolveStream(video) {
    if (video?.srcObject) return video.srcObject;
    // Some browsers (older iOS) don't attach srcObject before this tick.
    for (let i = 0; i < 10; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      if (video?.srcObject) return video.srcObject;
    }
    return null;
  }

  _detectTorch(stream) {
    this.torchSupported = false;
    try {
      const track = stream?.getVideoTracks?.()[0];
      const capabilities = track?.getCapabilities?.() || {};
      this.torchSupported = Boolean(capabilities.torch);
    } catch {
      this.torchSupported = false;
    }
  }

  _configureFocus(stream) {
    try {
      const track = stream?.getVideoTracks?.()[0];
      if (!track) return;
      const capabilities = track.getCapabilities?.() || {};
      if (capabilities.focusMode && capabilities.focusMode.includes('continuous')) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      }
    } catch {
      /* unsupported on this browser */
    }
  }

  async setTorch(enabled) {
    if (!this.torchSupported) return false;
    try {
      const track = this.stream?.getVideoTracks?.()[0];
      if (!track) return false;
      await track.applyConstraints({ advanced: [{ torch: Boolean(enabled) }] });
      this.torchOn = Boolean(enabled);
      return true;
    } catch {
      return false;
    }
  }

  /** Restarts decoding after a successful scan cooldown. */
  async pause() {
    try {
      await this.controls?.stop?.();
    } catch {
      /* ignore */
    }
  }

  stop() {
    try {
      this.controls?.stop?.();
    } catch {
      /* ignore */
    }
    this.controls = null;
    try {
      const tracks = this.stream?.getTracks?.() || [];
      tracks.forEach((track) => track.stop());
    } catch {
      /* ignore */
    }
    this.stream = null;
    this.torchOn = false;
    this.torchSupported = false;
  }
}
