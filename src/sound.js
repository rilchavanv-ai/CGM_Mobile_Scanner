// Loud, attention-grabbing success feedback for scanned products.
// Uses the Web Audio API (unlocked by a user gesture) with a synthesized WAV
// fallback so iOS Safari and Android Chrome both play a loud confirmation tone.

let audioContext = null;
let wavUrl = null;

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!audioContext) {
    try {
      audioContext = new Ctor();
    } catch {
      return null;
    }
  }
  return audioContext;
}

/** Must be called from a user gesture (tap) before the first scan. */
export function unlockAudio() {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  try {
    // Silent buffer kick-start so iOS unlocks output immediately.
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    /* ignore */
  }
}

function synthBeepWav() {
  // 3 short high-amplitude square-ish pulses, ~0.42 s total, 16-bit mono PCM.
  const sampleRate = 44100;
  const segments = [
    { freq: 1900, duration: 0.14 },
    { freq: 2400, duration: 0.14 },
    { freq: 1900, duration: 0.14 },
  ];
  const totalSamples = segments.reduce((n, s) => n + Math.floor(s.duration * sampleRate), 0);
  const data = new Int16Array(totalSamples);
  let offset = 0;
  for (const segment of segments) {
    const count = Math.floor(segment.duration * sampleRate);
    for (let i = 0; i < count; i += 1) {
      const t = i / sampleRate;
      const sine = Math.sin(2 * Math.PI * segment.freq * t);
      const square = Math.sign(Math.sin(2 * Math.PI * segment.freq * t));
      const sample = 0.6 * square + 0.4 * sine;
      // Short attack/release to avoid clicks
      const fade = Math.min(1, i / 220, (count - i) / 220);
      data[offset + i] = Math.max(-1, Math.min(1, sample * fade)) * 32767 * 0.98;
    }
    offset += count;
  }
  const buffer = new ArrayBuffer(44 + data.length * 2);
  const view = new DataView(buffer);
  const writeStr = (pos, str) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(pos + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + data.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, data.length * 2, true);
  for (let i = 0; i < data.length; i += 1) view.setInt16(44 + i * 2, data[i], true);
  return buffer;
}

function playViaAudioElement() {
  try {
    if (!wavUrl) {
      const blob = new Blob([synthBeepWav()], { type: 'audio/wav' });
      wavUrl = URL.createObjectURL(blob);
    }
    const audio = new Audio(wavUrl);
    audio.volume = 1;
    audio.play().catch(() => {});
  } catch {
    /* ignore */
  }
}

/**
 * Plays the loud scan-success tone.
 * @param {number} [volume] 0..1 effective gain (default 1 = loudest)
 */
export function playSuccessSound(volume = 1) {
  const ctx = getAudioContext();
  if (!ctx || ctx.state !== 'running') {
    playViaAudioElement();
    return;
  }
  try {
    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = Math.min(1, Math.max(0, volume));
    master.connect(ctx.destination);

    // A bright treble booster keeps the beep piercing even on phone speakers.
    const shaper = ctx.createBiquadFilter();
    shaper.type = 'highpass';
    shaper.frequency.value = 500;
    shaper.connect(master);

    const pulses = [
      { start: 0.0, duration: 0.14, freq: 1900 },
      { start: 0.16, duration: 0.14, freq: 2400 },
      { start: 0.32, duration: 0.16, freq: 1900 },
    ];
    for (const pulse of pulses) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(pulse.freq, now + pulse.start);
      osc.frequency.exponentialRampToValueAtTime(pulse.freq * 1.25, now + pulse.start + pulse.duration);
      gain.gain.setValueAtTime(0.0001, now + pulse.start);
      gain.gain.exponentialRampToValueAtTime(0.95, now + pulse.start + 0.01);
      gain.gain.setValueAtTime(0.95, now + pulse.start + pulse.duration - 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + pulse.start + pulse.duration);
      osc.connect(gain);
      gain.connect(shaper);
      osc.start(now + pulse.start);
      osc.stop(now + pulse.start + pulse.duration + 0.02);
    }
  } catch {
    playViaAudioElement();
  }
}

/** Short vibration pattern on devices that support it (Android). */
export function vibrateSuccess() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([140, 60, 140]);
    }
  } catch {
    /* ignore */
  }
}

export function vibrateError() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([60, 50, 60, 50, 60]);
    }
  } catch {
    /* ignore */
  }
}
