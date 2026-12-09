// All sounds are filtered white noise (plus one oscillator for the cough voice).
// Sound is on by default, but browsers only allow audio after a user gesture:
// the AudioContext is created/resumed in unlock(), called from the "불 붙이기"
// click (and the toggle). Before that every sound is a silent no-op.

let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
let enabled = true;

/** Call from inside a user gesture. Safe to call repeatedly; never throws. */
export function unlock() {
  if (!enabled) return;
  try {
    if (!ctx) {
      ctx = new AudioContext();
      noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    ctx.resume().catch(() => {});
  } catch {
    ctx = null; // no Web Audio: stay silent
  }
}

export function setSound(on: boolean) {
  enabled = on;
  unlock();
}

type Burst = {
  type: BiquadFilterType;
  freq: number;
  q?: number;
  gain: number;
  attack: number;
  decay: number;
  at?: number;
  sweepTo?: number;
};

const ready = () => enabled && ctx !== null && noise !== null && ctx.state === "running";

function burst({ type, freq, q = 1, gain, attack, decay, at = 0, sweepTo }: Burst) {
  if (!ready() || !ctx || !noise) return;
  const t = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(freq, t);
  if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + attack + decay);
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  src.connect(f).connect(g).connect(ctx.destination);
  src.start(t, Math.random() * 1.5);
  src.stop(t + attack + decay + 0.05);
}

/** Lighter: flint click, then the "칙" of gas catching. */
export function lighter() {
  burst({ type: "highpass", freq: 4200, gain: 0.5, attack: 0.002, decay: 0.05 });
  burst({ type: "highpass", freq: 2800, gain: 0.3, attack: 0.01, decay: 0.16, at: 0.04 });
  burst({ type: "bandpass", freq: 1800, q: 0.7, gain: 0.08, attack: 0.05, decay: 0.7, at: 0.08 });
}

/** Inhale: soft draw of air plus random tobacco crackle. Returns a stop function. */
export function inhale(): () => void {
  if (!ready() || !ctx || !noise) return () => {};
  const c = ctx;
  const t = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  const f = c.createBiquadFilter();
  f.type = "bandpass";
  f.frequency.value = 900;
  f.Q.value = 0.5;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.035, t + 0.4);
  src.connect(f).connect(g).connect(c.destination);
  src.start(t);

  const started = performance.now();
  const timer = setInterval(() => {
    const level = Math.min((performance.now() - started) / 2500, 1);
    if (Math.random() > 0.25 + level * 0.55) return;
    burst({
      type: "bandpass",
      freq: 2500 + Math.random() * 3500,
      q: 2,
      gain: 0.04 + Math.random() * (0.08 + level * 0.12),
      attack: 0.001,
      decay: 0.008 + Math.random() * 0.02,
      at: Math.random() * 0.03,
    });
  }, 40);

  return () => {
    clearInterval(timer);
    const now = c.currentTime;
    g.gain.cancelScheduledValues(now);
    g.gain.setValueAtTime(g.gain.value, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    src.stop(now + 0.15);
  };
}

/** Exhale "후~": amount 0..1 scales length and loudness. */
export function exhale(amount: number) {
  burst({
    type: "lowpass",
    freq: 1500,
    sweepTo: 450,
    q: 0.7,
    gain: 0.06 + amount * 0.18,
    attack: 0.09,
    decay: 0.6 + amount * 1.3,
  });
}

/** Three descending coughs with a little voiced body. */
export function cough() {
  if (!ready() || !ctx) return;
  [0, 0.33, 0.62].forEach((at, i) => {
    const gain = [0.55, 0.42, 0.28][i];
    burst({ type: "bandpass", freq: 520, q: 1.2, gain, attack: 0.008, decay: 0.24, at });
    burst({ type: "bandpass", freq: 1600, q: 2, gain: gain * 0.5, attack: 0.008, decay: 0.16, at });
    const c = ctx!;
    const t = c.currentTime + at;
    const o = c.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(170 - i * 15, t);
    o.frequency.exponentialRampToValueAtTime(110, t + 0.2);
    const lp = c.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 700;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain * 0.12, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(lp).connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + 0.25);
  });
}
