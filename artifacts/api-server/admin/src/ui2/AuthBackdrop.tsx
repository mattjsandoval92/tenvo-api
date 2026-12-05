/* Sign-in backdrop: a slowly turning sphere of a few thousand fine particles with a lit rim, wrapped in a
   loose shell of dust. On load the dust gathers into the sphere; the sphere leans toward the pointer
   (on touch screens it simply turns). Drawn on one canvas, timed and sprung with Motion (motion.dev).
   Decorative only: hidden from assistive tech, no pointer events, a single still frame under reduced
   motion, and paused while the tab is hidden. */
import { useEffect, useRef } from "react";
import { animate, useMotionValue, useReducedMotion, useSpring } from "framer-motion";

type P = { x: number; y: number; z: number; sx: number; sy: number; sz: number; seed: number; dust: boolean };

const BINS = 12;
// Dim indigo → Tenvo indigo → lavender → near-white, by brightness.
const STOPS: Array<[number, [number, number, number]]> = [[0, [38, 34, 110]], [0.45, [92, 84, 236]], [0.75, [170, 164, 255]], [1, [240, 238, 255]]];
function tint(t: number) {
  for (let i = 1; i < STOPS.length; i++) {
    const [b, cb] = STOPS[i], [a, ca] = STOPS[i - 1];
    if (t <= b) { const k = (t - a) / (b - a); return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * k)).join(",")})`; }
  }
  return "rgb(240,238,255)";
}
const COLORS = Array.from({ length: BINS }, (_, i) => tint(i / (BINS - 1)));

function build(count: number, dust: number): P[] {
  const pts: P[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2, r = Math.sqrt(1 - y * y), th = golden * i;
    const shell = 1 + (Math.random() - 0.5) * 0.035;
    pts.push(scatter({ x: Math.cos(th) * r * shell, y: y * shell, z: Math.sin(th) * r * shell }, false));
  }
  for (let i = 0; i < dust; i++) {
    const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
    const d = 1.12 + Math.pow(Math.random(), 1.6) * 0.75;
    pts.push(scatter({ x: Math.cos(th) * r * d, y: u * d, z: Math.sin(th) * r * d }, true));
  }
  return pts;
}
function scatter(home: { x: number; y: number; z: number }, dust: boolean): P {
  const k = 2.4 + Math.random() * 2.2, j = () => (Math.random() - 0.5) * 1.6;
  return { ...home, sx: home.x * k + j(), sy: home.y * k + j(), sz: home.z * k + j(), seed: Math.random() * 1000, dust };
}

export function AuthBackdrop() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();
  const gather = useMotionValue(still ? 1 : 0);
  const tiltX = useSpring(0, { stiffness: 40, damping: 18 });
  const tiltY = useSpring(0, { stiffness: 40, damping: 18 });

  useEffect(() => {
    const el = canvas.current; if (!el) return;
    const ctx = el.getContext("2d", { alpha: false }); if (!ctx) return;
    const small = window.matchMedia("(max-width: 700px)").matches;
    const pts = build(small ? 3600 : 8000, small ? 900 : 1800);
    let w = 0, h = 0, dpr = 1, raf = 0, last = performance.now(), spin = 0.6;

    const size = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      el.width = Math.round(w * dpr); el.height = Math.round(h * dpr);
      el.style.width = `${w}px`; el.style.height = `${h}px`;
    };
    size();

    const paths = Array.from({ length: BINS }, () => new Path2D());
    const draw = (t: number) => {
      const g = gather.get(), ease = g * g * (3 - 2 * g);
      // Phones: the sphere sits up top and the card overlaps its lower half; wider screens: centred behind it.
      const R = (small ? Math.min(w * 0.42, 180) : Math.max(Math.min(w, h) * 0.46, 300)) * dpr;
      const cx = (w / 2) * dpr, cy = (small ? Math.max(h * 0.2, 150) : h * 0.48) * dpr;
      const ay = spin + tiltY.get(), ax = -0.32 + tiltX.get();
      const cyw = Math.cos(ay), syw = Math.sin(ay), cxw = Math.cos(ax), sxw = Math.sin(ax);
      const cam = 3.2, sec = t / 1000;
      ctx.fillStyle = "#06070d"; ctx.fillRect(0, 0, el.width, el.height);
      for (let b = 0; b < BINS; b++) paths[b] = new Path2D();

      for (const p of pts) {
        // Gather from scattered dust to home, then breathe with a slow travelling ripple.
        let x = p.sx + (p.x - p.sx) * ease, y = p.sy + (p.y - p.sy) * ease, z = p.sz + (p.z - p.sz) * ease;
        const wave = p.dust ? Math.sin(sec * 0.4 + p.seed) * 0.03 : Math.sin(y * 5 + sec * 1.1) * Math.cos(x * 4 - sec * 0.7) * 0.022;
        x *= 1 + wave; y *= 1 + wave; z *= 1 + wave;
        if (p.dust) { x += Math.sin(sec * 0.15 + p.seed) * 0.04; y += Math.cos(sec * 0.12 + p.seed * 1.3) * 0.04; }
        // Rotate (yaw, then pitch) and project.
        const x1 = x * cyw + z * syw, z1 = -x * syw + z * cyw;
        const y2 = y * cxw - z1 * sxw, z2 = y * sxw + z1 * cxw;
        const s = cam / (cam + z2), px = cx + x1 * R * s, py = cy + y2 * R * s;
        if (px < -4 || py < -4 || px > el.width + 4 || py > el.height + 4) continue;
        // Light: bright rim on the upper left, front faces fainter, back faces faintest.
        const len = Math.hypot(x1, y2, z2) || 1;
        const rim = 1 - Math.abs(z2 / len);
        const key = Math.max(0, (-x1 * 0.62 - y2 * 0.55 + -z2 * 0.2) / len);
        let lum = p.dust
          ? 0.2 + 0.42 * (0.5 + 0.5 * Math.sin(sec * 1.4 + p.seed))
          : 0.1 + Math.pow(rim, 1.7) * (0.14 + 1.45 * Math.pow(key, 0.8)) + (z2 < 0 ? 0.08 : 0);
        lum *= 0.35 + 0.65 * ease;
        lum = Math.min(1, lum);
        const bin = Math.min(BINS - 1, Math.floor(lum * BINS));
        if (bin === 0 && !p.dust) continue;
        const d = (lum > 0.7 ? 1.35 : 1) * dpr * (0.8 + 0.4 * s);
        paths[bin].rect(px, py, d, d);
      }
      for (let b = 0; b < BINS; b++) { ctx.fillStyle = COLORS[b]; ctx.globalAlpha = 0.25 + 0.75 * (b / (BINS - 1)); ctx.fill(paths[b]); }
      ctx.globalAlpha = 1;
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      spin += dt * 0.09;
      draw(now);
      raf = requestAnimationFrame(frame);
    };
    const start = () => { cancelAnimationFrame(raf); last = performance.now(); raf = requestAnimationFrame(frame); };

    const onResize = () => { size(); if (still) draw(0); };
    window.addEventListener("resize", onResize);
    if (still) { draw(0); return () => window.removeEventListener("resize", onResize); }

    const intro = animate(gather, 1, { duration: 2.4, ease: [0.16, 1, 0.3, 1], delay: 0.15 });
    const move = (e: PointerEvent) => {
      tiltY.set(((e.clientX / w) - 0.5) * 0.7);
      tiltX.set(((e.clientY / h) - 0.5) * -0.45);
    };
    const touch = window.matchMedia("(hover: none)").matches;
    if (!touch) window.addEventListener("pointermove", move, { passive: true });
    const vis = () => { if (document.hidden) cancelAnimationFrame(raf); else start(); };
    document.addEventListener("visibilitychange", vis);
    start();
    return () => {
      intro.stop(); cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", move);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [still, gather, tiltX, tiltY]);

  return <div className="tv-auth__bg" aria-hidden><canvas ref={canvas} className="tv-auth__canvas" /></div>;
}
