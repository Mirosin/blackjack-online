// Küçük efekt sesleri (WebAudio ile üretilir, dosya gerekmez)
let ctx = null;
let volume = 0.6;

export function setSfxVolume(v) {
  volume = Math.max(0, Math.min(1, v / 100));
}

function ac() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, dur, type = 'sine', gain = 0.2, when = 0) {
  if (volume <= 0) return;
  try {
    const a = ac();
    const t = a.currentTime + when;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain * volume, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  } catch {
    /* ses yok */
  }
}

function noise(dur, gain = 0.15) {
  if (volume <= 0) return;
  try {
    const a = ac();
    const len = Math.floor(a.sampleRate * dur);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    const src = a.createBufferSource();
    src.buffer = buf;
    const g = a.createGain();
    const f = a.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 1800;
    g.gain.value = gain * volume;
    src.connect(f).connect(g).connect(a.destination);
    src.start();
  } catch {
    /* ses yok */
  }
}

export const sfx = {
  card: () => noise(0.09, 0.25),
  chip: () => {
    tone(2200, 0.05, 'triangle', 0.12);
    tone(2900, 0.05, 'triangle', 0.08, 0.03);
  },
  win: () => [523, 659, 784].forEach((f, i) => tone(f, 0.18, 'triangle', 0.15, i * 0.09)),
  bj: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.25, 'triangle', 0.17, i * 0.08)),
  lose: () => [330, 262].forEach((f, i) => tone(f, 0.25, 'sine', 0.12, i * 0.14)),
  turn: () => tone(880, 0.12, 'sine', 0.12),
  msg: () => tone(1320, 0.07, 'sine', 0.06),
};
