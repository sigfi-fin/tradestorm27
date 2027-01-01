// The projector's sound effects, made by the browser itself, so there are no audio files to load.
// Nothing here plays by itself: play() is called once for each new cue.
let ctx, out;
const context = () => { if (!ctx) { const C = window.AudioContext ?? window.webkitAudioContext; if (!C) return null; ctx = new C(); out = ctx.createDynamicsCompressor(); out.connect(ctx.destination); } return ctx; };
/** Browsers keep a page silent until someone clicks or presses a key on it. */
export const soundReady = () => context()?.state === 'running';
export const wakeSound = async () => { try { await context()?.resume(); } catch { /* still blocked */ } return soundReady(); };

const shape = (bus, t, peak, attack, length) => { const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + length); g.connect(bus); return g; };
function tone(bus, at, from, length, { to = from, type = 'sine', peak = 0.4, attack = 0.01 } = {}) {
  const t = ctx.currentTime + at, o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(from, t); if (to !== from) o.frequency.exponentialRampToValueAtTime(to, t + length);
  o.connect(shape(bus, t, peak, attack, length)); o.start(t); o.stop(t + length + 0.05);
}
function noise(bus, at, length, { from = 2000, to = from, peak = 0.4, attack = 0.01, type = 'lowpass' } = {}) {
  const t = ctx.currentTime + at, b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * length), ctx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(); s.buffer = b; f.type = type; f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + length);
  s.connect(f); f.connect(shape(bus, t, peak, attack, length)); s.start(t);
}
const SOUNDS = {
  card: (b) => { noise(b, 0, 0.28, { from: 500, to: 5000, peak: 0.25, attack: 0.18, type: 'bandpass' }); tone(b, 0.24, 1046, 0.7, { peak: 0.3 }); tone(b, 0.24, 1568, 0.5, { peak: 0.14 }); },
  up: (b) => { [523, 659, 784, 1046].forEach((f, i) => tone(b, i * 0.1, f, i === 3 ? 0.8 : 0.25, { type: 'triangle', peak: 0.4 })); },
  down: (b) => { [440, 370, 294].forEach((f, i) => tone(b, i * 0.17, f, i === 2 ? 0.8 : 0.3, { to: f * 0.94, type: 'sawtooth', peak: 0.18 })); },
  crash: (b) => { [0, 0.3].forEach((t) => tone(b, t, 880, 0.26, { to: 620, type: 'square', peak: 0.14 })); tone(b, 0.6, 170, 1.5, { to: 32, peak: 0.8 }); noise(b, 0.6, 1.4, { from: 2600, to: 90, peak: 0.6 }); },
  double: (b) => { [0, 0.24].forEach((t, i) => { tone(b, t, 150, 0.22, { to: 55, peak: 0.7 }); tone(b, t, i ? 988 : 659, i ? 0.8 : 0.2, { type: 'square', peak: 0.13 }); tone(b, t, i ? 1976 : 1318, i ? 0.6 : 0.2, { peak: 0.14 }); }); },
  round: (b) => { noise(b, 0, 0.7, { from: 250, to: 3500, peak: 0.25, attack: 0.5, type: 'bandpass' }); [392, 588, 784].forEach((f) => tone(b, 0.55, f, 1.3, { peak: 0.25, attack: 0.02 })); },
};
/** Plays one sound now, if the browser allows it. Returns whether it played. */
export function playSound(name, volume) {
  if (!soundReady() || !SOUNDS[name] || !(volume > 0)) return false;
  const bus = ctx.createGain(); bus.gain.value = volume; bus.connect(out); SOUNDS[name](bus); setTimeout(() => bus.disconnect(), 4000);
  return true;
}
