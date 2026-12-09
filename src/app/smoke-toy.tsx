"use client";

import { useEffect, useRef, useState } from "react";
import posthog from "posthog-js";
import * as sound from "./sound";

type Phase = "unlit" | "lighting" | "lit";
// 0 = side-stream wisp from the tip, 1 = exhaled smoke, 2 = flint spark
type Kind = 0 | 1 | 2;
type Particle = {
  x: number; y: number; vx: number; vy: number;
  r: number; gr: number; a: number; age: number; life: number; seed: number; kind: Kind;
};
type Burst = { at: number; n: number; amount: number; cough: boolean };

const TILT = 20; // degrees, matches the CSS base rotation
// Lighting choreography, ms from the click: lighter rises → flint spark "탁" →
// flame catches → one short draw flares the ember → first puff "훅" → lighter drops away.
const LIGHT = { rise: 650, spark: 680, catch: 740, pull: 1050, flameOut: 1600, puff: 1720, leave: 1650, gone: 2250, done: 2350 };
// Reduced motion: the lighter just fades in and out, no spark burst, no draw, no puff.
const LIGHT_REDUCED = { rise: 250, spark: 250, catch: 250, pull: Infinity, flameOut: 750, puff: Infinity, leave: 750, gone: 1050, done: 1100 };
const MIN_PUFF_MS = 300;
const COUGH_MS = 4000;
const MAX_PARTICLES = 1600;

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

function formatTime(ms: number) {
  const t = Math.floor(ms / 1000);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

function makeSprite(rgb: string) {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, `rgba(${rgb},1)`);
  grad.addColorStop(0.35, `rgba(${rgb},0.55)`);
  grad.addColorStop(0.7, `rgba(${rgb},0.15)`);
  grad.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

export default function SmokeToy() {
  const [phase, setPhase] = useState<Phase>("unlit");
  const [puffs, setPuffs] = useState(0);
  const [litAt, setLitAt] = useState(0);
  const [now, setNow] = useState(0);
  const [soundOn, setSoundOn] = useState(true);

  const stageRef = useRef<HTMLDivElement>(null);
  const cigRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lighterRef = useRef<HTMLDivElement>(null);
  const flameRef = useRef<HTMLDivElement>(null);

  // Animation state lives outside React; the rAF loop reads and writes it.
  const sim = useRef({
    phase: "unlit" as Phase,
    litAt: 0,
    holding: false,
    holdStart: 0,
    pointerId: -1,
    stopInhale: () => {},
    inhale: 0,
    heat: 0,
    lit: 0,
    reduced: false,
    particles: [] as Particle[],
    bursts: [] as Burst[],
    wispAcc: 0,
    sparked: false,
    rig: null as null | { x: number; y: number }, // lighter position, frozen once the draw starts
    puffed: false,
    puffCount: 0,
    onPuff: (() => {}) as (heldMs: number, cough: boolean) => void,
  });

  const countPuff = (heldMs: number, cough: boolean) => {
    const n = ++sim.current.puffCount;
    posthog.capture("puff", { puff_number: n, held_ms: Math.round(heldMs), cough });
    setPuffs(n);
    setNow(Date.now());
  };

  // Elapsed-time ticker, only once the counter is visible.
  useEffect(() => {
    if (puffs === 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [puffs]);

  useEffect(() => {
    const m = sim.current;
    m.onPuff = countPuff;
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    m.reduced = mq.matches;
    const onMq = () => (m.reduced = mq.matches);
    mq.addEventListener("change", onMq);

    const canvas = canvasRef.current!;
    const g = canvas.getContext("2d")!;
    const sprites = [makeSprite("168,176,192"), makeSprite("206,200,191"), makeSprite("255,196,120")];
    let W = 0, H = 0, raf = 0, last = performance.now();

    const emit = (p: Omit<Particle, "age" | "seed">) => {
      if (m.particles.length < MAX_PARTICLES) m.particles.push({ ...p, age: 0, seed: rand(0, 6.28) });
    };

    const loop = (t: number) => {
      const dt = Math.min((t - last) / 1000, 0.05);
      last = t;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      if (W !== innerWidth || H !== innerHeight) {
        W = innerWidth;
        H = innerHeight;
        canvas.width = W * dpr;
        canvas.height = H * dpr;
      }
      const u = Math.min(W, H) / 800;
      const sec = t / 1000;

      // --- hold / cough ---
      const held = m.holding ? t - m.holdStart : 0;
      if (m.holding && held >= COUGH_MS) {
        m.holding = false;
        m.stopInhale();
        m.onPuff(held, true);
        sound.cough();
        [0, 330, 620].forEach((d, i) => m.bursts.push({ at: t + d, n: [150, 90, 60][i], amount: 1, cough: true }));
        if (!m.reduced) {
          stageRef.current?.animate(
            [0, -9, 8, -7, 6, -4, 3, -1, 0].map((x, i) => ({ transform: `translate(${x}px, ${i % 2 ? 4 : -3}px)` })),
            { duration: 700, easing: "ease-out" },
          );
        }
      }

      // --- ember + cigarette pose ---
      const L = m.reduced ? LIGHT_REDUCED : LIGHT;
      const lt = m.phase === "unlit" ? -1 : t - m.litAt;
      const lighting = m.phase === "lighting";
      const pulling = lighting && lt >= L.pull && lt < L.flameOut;
      let litTarget = 0;
      let heatTarget = 0;
      if (m.phase !== "unlit") {
        litTarget = clamp01((lt - L.catch - 120) / 380);
        heatTarget = m.holding
          ? 0.4 + 0.6 * (1 - Math.pow(1 - clamp01(held / 2500), 2))
          : 0.26 + 0.05 * Math.sin(sec * 2.1);
        // flame licks the paper, then the draw flares the ember; it settles back on its own
        if (lighting && lt < L.flameOut) heatTarget = pulling ? 1 : 0.45 * litTarget;
      }
      const k = (rate: number) => 1 - Math.exp(-rate * dt);
      m.lit += (litTarget - m.lit) * k(8);
      m.heat += (heatTarget - m.heat) * k(heatTarget > m.heat ? 5 : 1.4);
      const inhaleTarget = m.holding ? 1 : pulling ? 0.4 : 0;
      m.inhale += (inhaleTarget - m.inhale) * k(inhaleTarget > m.inhale ? 2.6 : 4.5);

      const cig = cigRef.current!;
      const sway = m.reduced ? 0 : 1;
      const ang = TILT + sway * (Math.sin(sec * 0.6) * 0.9 + Math.sin(sec * 1.7) * 0.25) - m.inhale * 3;
      const sx = sway * (Math.sin(sec * 0.45) * 4 + Math.sin(sec * 1.3) * 1.2);
      const sy = sway * Math.sin(sec * 0.8) * 3;
      // inhale: the cigarette comes toward the mouth (down along its axis) and grows
      cig.style.transform = `rotate(${ang}deg) translate(${sx}px, calc(${sy}px + ${m.inhale * 15}%)) scale(${1 + m.inhale * 0.13})`;
      cig.style.setProperty("--heat", m.heat.toFixed(3));
      cig.style.setProperty("--lit", m.lit.toFixed(3));

      const tip = tipRef.current!.getBoundingClientRect();

      // --- lighter rig (only mounted while lighting) ---
      const body = lighterRef.current;
      const flame = flameRef.current;
      if (lighting && body && flame) {
        const wl = cig.offsetHeight * 0.085; // lighter width, sized to sit at the tip's depth
        const len = (wl * 220) / 60;
        const nozzle = (wl * 2) / 60;
        const fh = wl * 2.4; // visible flame height
        // Nozzle just below and right of the tip end (clear of the paper), so the tip sits in the
        // flame's upper third; the flame is behind the paper and shows around the tip end. It tracks the tip while rising, then holds still so the draw
        // brings the tip down into the flame.
        if (!pulling && lt < L.pull) m.rig = { x: tip.x + wl * 0.12, y: tip.y + fh * 0.55 };
        const x = m.rig!.x;
        let y = m.rig!.y;
        let rot = 3;
        let alpha = 1;
        const away = H - y + len + 40;
        if (m.reduced) {
          alpha = Math.min(clamp01(lt / L.rise), 1 - clamp01((lt - L.leave) / (L.gone - L.leave)));
        } else {
          const up = clamp01(lt / L.rise);
          const down = clamp01((lt - L.leave) / (L.gone - L.leave));
          y += Math.pow(1 - up, 3) * away + down * down * away;
          rot += (1 - up) * -6 + down * -10;
        }
        const flameOn = Math.min(clamp01((lt - L.catch) / 80), 1 - clamp01((lt - L.flameOut) / 120));
        for (const el of [body, flame]) {
          el.style.setProperty("--wl", `${wl}px`);
          el.style.setProperty("--flame", flameOn.toFixed(3));
          el.style.transform = `translate(${x - wl / 2}px, ${y - nozzle}px) rotate(${rot}deg)`;
          el.style.opacity = alpha.toFixed(3);
        }
        cig.style.setProperty("--lf", flameOn.toFixed(3));
        // The flame always bends toward the tip; when the tip comes down into it, it
        // flattens and spreads against it instead of tilting as a rigid blade.
        const dy = Math.max(y - tip.y, 1);
        const reach = clamp01(dy / (fh * 0.55));
        const fsy = 0.55 + 0.45 * reach;
        flame.style.setProperty("--skew", `${(Math.atan2(x - (tip.x - wl * 0.05), dy) * 180) / Math.PI - rot}deg`);
        flame.style.setProperty("--fsy", fsy.toFixed(3));
        flame.style.setProperty("--fsx", (1 + (1 - fsy) * 0.9).toFixed(3));

        if (!m.sparked && lt >= L.spark) {
          m.sparked = true;
          sound.lighter();
          if (!m.reduced) {
            // flint wheel: viewBox (19, 9) vs nozzle (30, 2)
            const sx0 = x - (wl * 11) / 60;
            const sy0 = y + (wl * 7) / 60;
            for (let i = 0; i < 3; i++) {
              emit({ kind: 2, x: sx0, y: sy0, vx: 0, vy: 0, r: wl * rand(0.35, 0.5), gr: 0, a: 0.5, life: 0.12 });
            }
            for (let i = 0; i < 26; i++) {
              emit({
                kind: 2, x: sx0, y: sy0,
                vx: rand(-140, 200) * u, vy: -rand(120, 460) * u,
                r: rand(1.8, 3.4) * Math.max(u, 0.7), gr: 0, a: 1, life: rand(0.15, 0.45),
              });
            }
          }
        }
        if (!m.puffed && lt >= L.puff) {
          m.puffed = true;
          sound.exhale(0.12);
          for (let i = 0; i < 5; i++) m.bursts.push({ at: t + i * 70, n: 9, amount: 0.15, cough: false });
        }
      }

      // --- emit ---
      if (m.lit > 0.05) {
        m.wispAcc += dt * (m.holding ? 6 : 34) * m.lit;
        while (m.wispAcc >= 1) {
          m.wispAcc -= 1;
          emit({
            kind: 0, x: tip.x + rand(-1.5, 1.5) * u, y: tip.y - 2 * u,
            vx: rand(-3, 3) * u, vy: -rand(26, 40) * u,
            r: rand(2, 3.5) * u, gr: rand(3, 6) * u, a: 0.16, life: rand(4.5, 6.5),
          });
        }
      }
      m.bursts = m.bursts.filter((b) => {
        if (t < b.at) return true;
        for (let i = 0; i < b.n; i++) {
          emit({
            kind: 1,
            // from the mouth: bottom center of the screen
            x: W * 0.5 + rand(-0.1, 0.1) * W, y: H + rand(60, 150) * u,
            vx: rand(-1, 1) * (b.cough ? 340 : 120) * u,
            vy: -rand(140, 480) * (b.cough ? 1.2 : 0.55 + 0.45 * b.amount) * u,
            r: rand(18, 45) * u, gr: rand(22, 60) * u,
            a: b.cough ? 0.06 : 0.03 + 0.035 * b.amount, life: rand(3, 5.5),
          });
        }
        return false;
      });

      // --- simulate + draw ---
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const ps = m.particles;
      let w = 0;
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        p.age += dt;
        if (p.age >= p.life || p.y < -p.r * 2) continue;
        if (p.kind === 2) {
          p.vy += 900 * u * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          g.globalCompositeOperation = "lighter";
          g.globalAlpha = p.a * (1 - p.age / p.life);
          g.drawImage(sprites[2], p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
          g.globalCompositeOperation = "source-over";
          ps[w++] = p;
          continue;
        }
        const drag = p.kind ? Math.exp(-0.5 * dt) : 1;
        p.vx *= drag;
        p.vy *= drag;
        // wisps curl more the higher they drift
        const curl = Math.sin(p.age * (p.kind ? 0.9 : 1.4) + p.seed + sec * 0.3) * p.age * (p.kind ? 24 : 8) * u;
        p.x += (p.vx + curl) * dt;
        p.y += (p.vy - (p.kind ? 6 : 4) * u * p.age) * dt;
        p.r += p.gr * dt;
        const fade = Math.min(p.age / 0.35, 1) * Math.pow(1 - p.age / p.life, 1.4);
        g.globalAlpha = p.a * fade;
        g.drawImage(sprites[p.kind], p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
        ps[w++] = p;
      }
      ps.length = w;
      g.globalAlpha = 1;

      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      mq.removeEventListener("change", onMq);
      m.stopInhale();
    };
  }, []);

  const light = () => {
    const m = sim.current;
    if (m.phase !== "unlit") return;
    m.phase = "lighting";
    m.litAt = performance.now();
    setLitAt(Date.now());
    setPhase("lighting");
    posthog.capture("cigarette_lit");
    sound.unlock(); // first user gesture: start audio now; the click itself plays at the spark
    setTimeout(() => {
      m.phase = "lit";
      setPhase("lit");
    }, (m.reduced ? LIGHT_REDUCED : LIGHT).done);
  };

  const startHold = (pointerId: number) => {
    const m = sim.current;
    if (m.phase !== "lit" || m.holding) return false;
    m.holding = true;
    m.pointerId = pointerId;
    m.holdStart = performance.now();
    m.stopInhale = sound.inhale();
    return true;
  };

  const endHold = (pointerId: number) => {
    const m = sim.current;
    if (!m.holding || pointerId !== m.pointerId) return;
    m.holding = false;
    m.stopInhale();
    const held = performance.now() - m.holdStart;
    if (held < MIN_PUFF_MS) return;
    countPuff(held, false);
    const amount = clamp01((held - MIN_PUFF_MS) / 2700);
    sound.exhale(amount);
    // stream the exhale over ~0.5–1.7s, front-loaded
    const steps = Math.round(8 + amount * 18);
    const total = 50 + amount * 260;
    const t0 = performance.now() + 120;
    for (let i = 0; i < steps; i++) {
      const w = Math.sin(((i + 0.5) / steps) * Math.PI) * (1 - (i / steps) * 0.4);
      m.bursts.push({ at: t0 + i * 65, n: Math.max(1, Math.round((total / steps) * w * 1.5)), amount, cough: false });
    }
  };

  // One summary per visit, sent as the page goes away (beacon survives unload).
  useEffect(() => {
    const m = sim.current;
    let sent = false;
    const send = () => {
      if (sent || m.phase === "unlit") return;
      sent = true;
      posthog.capture(
        "session_end",
        { puffs: m.puffCount, smoking_seconds: Math.round((performance.now() - m.litAt) / 1000) },
        { transport: "sendBeacon" },
      );
    };
    // Mobile often kills a backgrounded tab without pagehide, so going hidden counts as leaving.
    // ponytail: sent once; puffs after returning to the tab aren't in the summary (the puff events still are).
    const onVis = () => document.visibilityState === "hidden" && send();
    addEventListener("pagehide", send);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      removeEventListener("pagehide", send);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // Space bar works like a press, for keyboard users.
  useEffect(() => {
    const isButton = (e: KeyboardEvent) => (e.target as HTMLElement)?.closest?.("button");
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || isButton(e)) return;
      e.preventDefault();
      startHold(-2);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") endHold(-2);
    };
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    return () => {
      removeEventListener("keydown", down);
      removeEventListener("keyup", up);
    };
    // handlers only touch the sim ref and stable setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleSound = () => {
    const on = !soundOn;
    sound.setSound(on);
    setSoundOn(on);
  };

  return (
    <div
      ref={stageRef}
      className="stage fixed inset-0 touch-none overflow-hidden select-none data-[phase=lit]:cursor-pointer"
      data-phase={phase}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        if ((e.target as HTMLElement).closest("button")) return;
        if (startHold(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerUp={(e) => endHold(e.pointerId)}
      onPointerCancel={(e) => endHold(e.pointerId)}
      onLostPointerCapture={(e) => endHold(e.pointerId)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* lighter and flame sit behind the cigarette: the flame wraps the tip from behind */}
      {phase === "lighting" && (
        <>
          <div ref={lighterRef} className="lighter-rig" aria-hidden="true">
            <Lighter />
          </div>
          <div ref={flameRef} className="lighter-rig" aria-hidden="true">
            <div className="lighter-flame">
              <Flame />
            </div>
          </div>
        </>
      )}

      <div ref={cigRef} className="cig" aria-hidden="true">
        <div className="room-glow" />
        <Cigarette />
        <div className="ember-glow" />
        <span ref={tipRef} className="absolute top-[0.4%] left-1/2 size-0" />
      </div>

      <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 size-full" aria-hidden="true" />

      <div className="pointer-events-none absolute inset-x-0 top-[20svh] flex justify-center px-6">
        {phase === "unlit" && (
          <button type="button" className="pointer-events-auto animate-rise cursor-pointer touch-manipulation rounded-full border border-[rgb(255_150_90/0.32)] bg-[rgb(255_120_50/0.05)] px-[1.7em] py-[0.85em] text-[1.0625rem] tracking-[0.02em] text-paper-lit transition-[background-color,border-color,scale] duration-200 ease-out hover:border-[rgb(255_150_90/0.6)] hover:bg-[rgb(255_120_50/0.1)] focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ember active:scale-97 motion-reduce:animate-none" onClick={light}>
            불 붙이기
          </button>
        )}
        {phase === "lit" && puffs === 0 && (
          <div className="flex flex-col items-center gap-2.5">
            <p className="animate-breathe text-[clamp(1rem,2.2vw,1.125rem)] tracking-[0.06em] text-ink-soft motion-reduce:animate-none">꾹 눌러서 한 모금</p>
            {/* keyboard hint only where a fine hover pointer suggests a keyboard */}
            <p className="hidden animate-rise text-[0.8125rem] tracking-[0.03em] text-ink-dim motion-reduce:animate-none [@media(hover:hover)_and_(pointer:fine)]:block">
              <kbd className="mr-px rounded-[5px] border border-ink-dim/45 px-1.5 py-px font-serif text-[0.75rem] shadow-[0_1px_0_rgb(143_132_122/0.35)]">스페이스바</kbd>를 꾹 눌러도 돼요
            </p>
          </div>
        )}
      </div>

      {puffs > 0 && (
        <p className="pointer-events-none absolute top-[max(18px,env(safe-area-inset-top))] left-[max(20px,env(safe-area-inset-left))] z-10 animate-rise text-[0.9375rem] leading-11 tracking-[0.03em] text-paper-lit/85 tabular-nums [text-shadow:0_0_2px_rgb(0_0_0/0.7),0_1px_12px_rgb(0_0_0/0.9)] motion-reduce:animate-none md:text-[1.0625rem]" aria-live="off">
          {puffs}모금 <span aria-hidden="true">·</span> {formatTime(Math.max(0, now - litAt))}
        </p>
      )}

      <button
        type="button"
        className="absolute top-[max(18px,env(safe-area-inset-top))] right-[max(14px,env(safe-area-inset-right))] z-10 grid size-12 cursor-pointer touch-manipulation place-items-center rounded-full bg-black/30 text-paper-lit/70 transition-[color,filter] duration-200 ease-out hover:text-paper-lit focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ember aria-pressed:text-glow aria-pressed:drop-shadow-[0_0_6px_rgb(255_140_60/0.5)]"
        onClick={toggleSound}
        aria-pressed={soundOn}
        aria-label={soundOn ? "소리 끄기" : "소리 켜기"}
      >
        <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
          {soundOn ? (
            <>
              <path d="M16 9a5 5 0 0 1 0 6" />
              <path d="M19.364 18.364a9 9 0 0 0 0-12.728" />
            </>
          ) : (
            <>
              <path d="M22 9l-6 6" />
              <path d="M16 9l6 6" />
            </>
          )}
        </svg>
      </button>
    </div>
  );
}

// Local space: axis vertical, tip at the top (far), filter at the bottom (mouth, near).
// The taper (44 → 100 wide) is the first-person perspective.
const JAG = "L72.7,16.5 L68,15 L64,17.2 L59.5,14.8 L54,17 L49,15.2 L44.5,17.4 L39,15 L35,17 L31,14.6 L27.3,16.2";

function Cigarette() {
  return (
    <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 -10 100 610" preserveAspectRatio="none">
      <defs>
        <linearGradient id="cyl" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#000" stopOpacity=".82" />
          <stop offset=".16" stopColor="#000" stopOpacity=".32" />
          <stop offset=".36" stopColor="#fff" stopOpacity=".12" />
          <stop offset=".52" stopColor="#000" stopOpacity="0" />
          <stop offset=".82" stopColor="#000" stopOpacity=".42" />
          <stop offset="1" stopColor="#000" stopOpacity=".85" />
        </linearGradient>
        <linearGradient id="depth" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#000" stopOpacity=".15" />
          <stop offset=".6" stopColor="#000" stopOpacity=".35" />
          <stop offset="1" stopColor="#000" stopOpacity=".7" />
        </linearGradient>
        <linearGradient id="warm" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#ff7a2e" stopOpacity=".55" />
          <stop offset=".35" stopColor="#ff7a2e" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="scorch" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#1c0f08" />
          <stop offset=".45" stopColor="#4a2a16" stopOpacity=".7" />
          <stop offset="1" stopColor="#8a6a48" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="ember" cx=".5" cy=".55" r=".7">
          <stop offset="0" stopColor="#ff6d22" />
          <stop offset=".55" stopColor="#b52a08" />
          <stop offset="1" stopColor="#4a1004" />
        </radialGradient>
        <radialGradient id="emberHot" cx=".5" cy=".6" r=".6">
          <stop offset="0" stopColor="#fff1c2" />
          <stop offset=".35" stopColor="#ffb04a" />
          <stop offset=".8" stopColor="#ff5a14" stopOpacity="0" />
        </radialGradient>
        <filter id="cork" x="0" y="0" width="1" height="1">
          <feTurbulence type="fractalNoise" baseFrequency=".55 .3" numOctaves="2" seed="7" />
          <feColorMatrix values="0 0 0 0 .3  0 0 0 0 .17  0 0 0 0 .08  3.4 0 0 0 -1.45" />
        </filter>
        <filter id="grain" x="0" y="0" width="1" height="1">
          <feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="1" seed="2" />
          <feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  2.6 0 0 0 -1.25" />
        </filter>
        <filter id="ashTex" x="0" y="0" width="1" height="1">
          <feTurbulence type="fractalNoise" baseFrequency="1.6" numOctaves="2" seed="4" />
          <feColorMatrix values="0 0 0 0 .62  0 0 0 0 .6  0 0 0 0 .58  3 0 0 0 -1.3" />
        </filter>
        <radialGradient id="lighterCast">
          <stop offset="0" stopColor="#ffb060" stopOpacity=".55" />
          <stop offset="1" stopColor="#ff8a30" stopOpacity="0" />
        </radialGradient>
        <clipPath id="filterClip">
          <path d="M8.5,420 Q50,412 91.5,420 L100,600 L0,600 Z" />
        </clipPath>
        <clipPath id="paperClip">
          <path d="M28,4 Q50,-6 72,4 L91.5,420 Q50,412 8.5,420 Z" />
        </clipPath>
        <clipPath id="ashClip">
          <path d="M28,4 Q50,-6 72,4 L72.3,9 Q50,1 27.7,9 Z" />
        </clipPath>
      </defs>

      {/* paper */}
      <path d="M28,4 Q50,-6 72,4 L91.5,420 Q50,412 8.5,420 Z" fill="#d6cfc2" />
      <rect clipPath="url(#paperClip)" filter="url(#grain)" x="0" y="-10" width="100" height="440" opacity=".14" />
      <path d="M39.6,4 L30.6,418" stroke="#fff" strokeOpacity=".22" strokeWidth=".6" />
      <path d="M40.8,4 L31.9,418" stroke="#000" strokeOpacity=".1" strokeWidth=".6" />

      {/* filter / tipping paper */}
      <path d="M8.5,420 Q50,412 91.5,420 L100,600 L0,600 Z" fill="#b27a44" />
      <rect clipPath="url(#filterClip)" filter="url(#cork)" x="0" y="405" width="100" height="200" />
      <path d="M8.5,420 Q50,412 91.5,420" fill="none" stroke="#d9b874" strokeWidth="1.6" />
      <path d="M8.1,427 Q50,419 91.9,427" fill="none" stroke="#d9b874" strokeWidth=".7" strokeOpacity=".55" />

      {/* unlit end: a crescent of tobacco */}
      <path className="opacity-[calc(1-var(--lit))]" d="M28,4 Q50,-6 72,4 Q50,1.5 28,4 Z" fill="#6e4a2a" />

      {/* burning end */}
      <g className="opacity-(--lit)">
        <path d={`M27,26 Q50,19 73,26 L72.7,14 Q50,10 27.3,14 Z`} fill="url(#scorch)" />
        <path d={`M28,4 Q50,-6 72,4 ${JAG} Z`} fill="url(#ember)" />
        <path className="opacity-(--heat)" d={`M28,4 Q50,-6 72,4 ${JAG} Z`} fill="url(#emberHot)" />
        <g className="opacity-[calc(1-var(--heat)*0.55)]">
          <path d="M28,4 Q50,-6 72,4 L72.3,9 Q50,1 27.7,9 Z" fill="#3b3734" />
          <rect clipPath="url(#ashClip)" filter="url(#ashTex)" x="26" y="-8" width="48" height="18" />
        </g>
        <path
          className="opacity-(--heat)"
          d="M33,6 L37,4.5 L41,6.5 M52,3.5 L56,5.5 L60,3.8 M64,6.5 L68,5"
          fill="none"
          stroke="#ffb35a"
          strokeWidth=".7"
          strokeLinecap="round"
        />
      </g>

      {/* light: cylinder shading, falloff toward the mouth, ember warmth */}
      <path d="M28,4 Q50,-6 72,4 L100,600 L0,600 Z" fill="url(#cyl)" />
      <path d="M28,4 Q50,-6 72,4 L100,600 L0,600 Z" fill="url(#depth)" />
      <ellipse className="opacity-(--lf)" clipPath="url(#paperClip)" cx="66" cy="30" rx="34" ry="42" fill="url(#lighterCast)" />
      <path className="warm-cast" d="M28,4 Q50,-6 72,4 L100,600 L0,600 Z" fill="url(#warm)" />
    </svg>
  );
}

// Butane flame: soft teardrop, wide rounded base with a small blue core at the nozzle.
// Base sits on the bottom edge of the box (xMidYMax) so it starts right at the nozzle.
function Flame() {
  return (
    <svg className="block size-full origin-bottom animate-flicker motion-reduce:animate-none" viewBox="0 0 40 90" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
      <defs>
        <radialGradient id="flameOuter" cx=".5" cy=".78" r=".62" fx=".5" fy=".9">
          <stop offset="0" stopColor="#ffe3a0" />
          <stop offset=".45" stopColor="#ffa040" stopOpacity=".9" />
          <stop offset=".8" stopColor="#ff6a1a" stopOpacity=".45" />
          <stop offset="1" stopColor="#ff4a10" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="flameBody" cx=".5" cy=".7" r=".55">
          <stop offset="0" stopColor="#fff8e2" />
          <stop offset=".55" stopColor="#ffd27a" stopOpacity=".85" />
          <stop offset="1" stopColor="#ffb04a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="flameBlue" cx=".5" cy=".7" r=".6">
          <stop offset="0" stopColor="#7d9bff" stopOpacity=".95" />
          <stop offset=".6" stopColor="#3a5bff" stopOpacity=".55" />
          <stop offset="1" stopColor="#3a5bff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path d="M20 90 C8 90 3 81 4.5 70 C6 58 13 42 20 4 C27 42 34 58 35.5 70 C37 81 32 90 20 90Z" fill="url(#flameOuter)" />
      <path d="M20 86 C13 86 10.5 78 12 70 C13.5 62 17 52 20 32 C23 52 26.5 62 28 70 C29.5 78 27 86 20 86Z" fill="url(#flameBody)" />
      <ellipse cx="20" cy="83" rx="5.5" ry="7" fill="url(#flameBlue)" />
    </svg>
  );
}

// Disposable lighter, front view. viewBox origin (30, 2) is the gas nozzle.
function Lighter() {
  return (
    <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 60 220" aria-hidden="true">
      <defs>
        <linearGradient id="lgChrome" x1="0" x2="1">
          <stop offset="0" stopColor="#1b1c1f" />
          <stop offset=".28" stopColor="#a9adb3" />
          <stop offset=".42" stopColor="#e4e6e8" />
          <stop offset=".62" stopColor="#5b5f65" />
          <stop offset="1" stopColor="#141518" />
        </linearGradient>
        <linearGradient id="lgBody" x1="0" x2="1">
          <stop offset="0" stopColor="#120806" />
          <stop offset=".3" stopColor="#5e1c13" />
          <stop offset=".45" stopColor="#7a281b" />
          <stop offset=".75" stopColor="#2c0e09" />
          <stop offset="1" stopColor="#0a0504" />
        </linearGradient>
        <linearGradient id="lgShade" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".85" />
        </linearGradient>
        <linearGradient id="lgWarm" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#ff9a4a" stopOpacity=".55" />
          <stop offset=".35" stopColor="#ff7a2e" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* body: smoked oxblood plastic, falling into the dark below */}
      <rect x="5" y="38" width="50" height="190" rx="9" fill="url(#lgBody)" />
      <rect x="5" y="38" width="50" height="190" rx="9" fill="url(#lgShade)" />
      <rect className="opacity-(--flame)" x="5" y="38" width="50" height="190" rx="9" fill="url(#lgWarm)" />
      <path d="M13 50 V200" stroke="#fff" strokeOpacity=".12" strokeWidth="2" strokeLinecap="round" />
      {/* steel hood with vents */}
      <path d="M7 42 V15 Q7 9 13 9 H47 Q53 9 53 15 V42 Z" fill="url(#lgChrome)" />
      <path d="M7 42 V15 Q7 9 13 9 H47 Q53 9 53 15 V42 Z" fill="url(#lgShade)" opacity=".5" />
      <rect className="opacity-(--flame)" x="7" y="9" width="46" height="16" rx="5" fill="#ffb067" opacity=".28" />
      {[19, 25, 31].map((y) => (
        <rect key={y} x="36" y={y} width="12" height="2.6" rx="1.2" fill="#08080a" opacity=".75" />
      ))}
      {/* gas fork and nozzle */}
      <rect x="32" y="4" width="17" height="7" rx="2" fill="#2a0f0b" />
      <rect x="27.5" y="1" width="5" height="8" rx="1" fill="#8d9298" />
      {/* knurled flint wheel */}
      <circle cx="19" cy="9" r="7.5" fill="#2b2c30" />
      <circle cx="19" cy="9" r="6.6" fill="none" stroke="#9a9ea4" strokeWidth="1.6" strokeDasharray=".9 1.1" />
      <circle cx="19" cy="9" r="2.2" fill="#55585e" />
    </svg>
  );
}
