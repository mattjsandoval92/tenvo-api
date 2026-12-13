// tenvo.app — the sign-in page's particle sphere (admin/src/ui2/AuthBackdrop.tsx) ported to plain JS,
// plus the sticky nav and scroll reveals. Decorative only: a single still frame under reduced motion,
// paused while the tab is hidden or the hero is off screen.
(() => {
  document.documentElement.classList.add("js");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Nav gets its glass once the page scrolls.
  const nav = document.querySelector(".nav");
  const onScroll = () => nav && nav.classList.toggle("is-scrolled", window.scrollY > 8);
  window.addEventListener("scroll", onScroll, { passive: true }); onScroll();

  // Reveal sections as they arrive.
  const targets = document.querySelectorAll(".head, .flow__step, .dash, .grid, .dev__copy, .code, .case__copy, .case__phones, .cta");
  targets.forEach((el) => el.classList.add("reveal"));
  if (still || !("IntersectionObserver" in window)) targets.forEach((el) => el.classList.add("in"));
  else {
    const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    targets.forEach((el) => io.observe(el));
  }

  // Sphere.
  const el = document.getElementById("sphere"); if (!el) return;
  const ctx = el.getContext("2d", { alpha: false }); if (!ctx) return;

  const BINS = 12;
  const STOPS = [[0, [38, 34, 110]], [0.45, [92, 84, 236]], [0.75, [170, 164, 255]], [1, [240, 238, 255]]];
  const tint = (t) => {
    for (let i = 1; i < STOPS.length; i++) {
      const [b, cb] = STOPS[i], [a, ca] = STOPS[i - 1];
      if (t <= b) { const k = (t - a) / (b - a); return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * k)).join(",")})`; }
    }
    return "rgb(240,238,255)";
  };
  const COLORS = Array.from({ length: BINS }, (_, i) => tint(i / (BINS - 1)));

  const scatter = (h, dust) => { const k = 2.4 + Math.random() * 2.2, j = () => (Math.random() - 0.5) * 1.6; return { ...h, sx: h.x * k + j(), sy: h.y * k + j(), sz: h.z * k + j(), seed: Math.random() * 1000, dust }; };
  const build = (count, dust) => {
    const pts = [], golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < count; i++) {
      const y = 1 - (i / (count - 1)) * 2, r = Math.sqrt(1 - y * y), th = golden * i, s = 1 + (Math.random() - 0.5) * 0.035;
      pts.push(scatter({ x: Math.cos(th) * r * s, y: y * s, z: Math.sin(th) * r * s }, false));
    }
    for (let i = 0; i < dust; i++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u), d = 1.12 + Math.pow(Math.random(), 1.6) * 0.75;
      pts.push(scatter({ x: Math.cos(th) * r * d, y: u * d, z: Math.sin(th) * r * d }, true));
    }
    return pts;
  };

  const small = window.matchMedia("(max-width: 700px)").matches;
  const pts = build(small ? 3200 : 7000, small ? 800 : 1600);
  let w = 0, h = 0, dpr = 1, raf = 0, last = performance.now(), spin = 0.6, visible = true;
  // Gather from dust into the sphere, eased; pointer tilt follows with a light spring.
  let gather = still ? 1 : 0; const t0 = performance.now() + 150;
  let tx = 0, ty = 0, vx = 0, vy = 0, gx = 0, gy = 0;

  const size = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = el.getBoundingClientRect(); w = r.width; h = r.height;
    el.width = Math.round(w * dpr); el.height = Math.round(h * dpr);
  };

  const paths = Array.from({ length: BINS }, () => new Path2D());
  const draw = (t) => {
    const e = gather * gather * (3 - 2 * gather);
    // Wide screens: the sphere sits behind the hero's right side. Narrow: top centre, behind the phone.
    const wide = w > 1000;
    const R = (wide ? Math.min(Math.max(h * 0.42, 300), 420) : Math.min(w * 0.46, 240)) * dpr;
    const cx = (wide ? w * 0.68 : w / 2) * dpr, cy = (wide ? h * 0.5 : h * 0.62) * dpr;
    const ay = spin + ty, ax = -0.32 + tx;
    const cyw = Math.cos(ay), syw = Math.sin(ay), cxw = Math.cos(ax), sxw = Math.sin(ax), cam = 3.2, sec = t / 1000;
    ctx.fillStyle = "#06070d"; ctx.fillRect(0, 0, el.width, el.height);
    for (let b = 0; b < BINS; b++) paths[b] = new Path2D();
    for (const p of pts) {
      let x = p.sx + (p.x - p.sx) * e, y = p.sy + (p.y - p.sy) * e, z = p.sz + (p.z - p.sz) * e;
      const wave = p.dust ? Math.sin(sec * 0.4 + p.seed) * 0.03 : Math.sin(y * 5 + sec * 1.1) * Math.cos(x * 4 - sec * 0.7) * 0.022;
      x *= 1 + wave; y *= 1 + wave; z *= 1 + wave;
      if (p.dust) { x += Math.sin(sec * 0.15 + p.seed) * 0.04; y += Math.cos(sec * 0.12 + p.seed * 1.3) * 0.04; }
      const x1 = x * cyw + z * syw, z1 = -x * syw + z * cyw, y2 = y * cxw - z1 * sxw, z2 = y * sxw + z1 * cxw;
      const s = cam / (cam + z2), px = cx + x1 * R * s, py = cy + y2 * R * s;
      if (px < -4 || py < -4 || px > el.width + 4 || py > el.height + 4) continue;
      const len = Math.hypot(x1, y2, z2) || 1, rim = 1 - Math.abs(z2 / len), key = Math.max(0, (-x1 * 0.62 - y2 * 0.55 + -z2 * 0.2) / len);
      let lum = p.dust ? 0.2 + 0.42 * (0.5 + 0.5 * Math.sin(sec * 1.4 + p.seed)) : 0.1 + Math.pow(rim, 1.7) * (0.14 + 1.45 * Math.pow(key, 0.8)) + (z2 < 0 ? 0.08 : 0);
      lum = Math.min(1, lum * (0.35 + 0.65 * e) * 0.82);
      const bin = Math.min(BINS - 1, Math.floor(lum * BINS));
      if (bin === 0 && !p.dust) continue;
      const d = (lum > 0.7 ? 1.35 : 1) * dpr * (0.8 + 0.4 * s);
      paths[bin].rect(px, py, d, d);
    }
    for (let b = 0; b < BINS; b++) { ctx.fillStyle = COLORS[b]; ctx.globalAlpha = 0.25 + 0.75 * (b / (BINS - 1)); ctx.fill(paths[b]); }
    ctx.globalAlpha = 1;
  };

  const easeOutExpo = (k) => (k >= 1 ? 1 : 1 - Math.pow(2, -10 * k));
  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    spin += dt * 0.09;
    gather = easeOutExpo(Math.max(0, (now - t0) / 2400));
    // Critically-damped-ish spring toward the pointer goal.
    vx += ((gx - tx) * 40 - vx * 18) * dt; tx += vx * dt;
    vy += ((gy - ty) * 40 - vy * 18) * dt; ty += vy * dt;
    draw(now);
    raf = requestAnimationFrame(frame);
  };
  const start = () => { cancelAnimationFrame(raf); if (!visible || document.hidden) return; last = performance.now(); raf = requestAnimationFrame(frame); };

  size();
  window.addEventListener("resize", () => { size(); if (still) draw(0); });
  if (still) { draw(0); return; }
  if (!window.matchMedia("(hover: none)").matches) {
    window.addEventListener("pointermove", (e) => { gy = (e.clientX / window.innerWidth - 0.5) * 0.7; gx = (e.clientY / window.innerHeight - 0.5) * -0.45; }, { passive: true });
  }
  document.addEventListener("visibilitychange", start);
  if ("IntersectionObserver" in window) new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) start(); else cancelAnimationFrame(raf); }).observe(el);
  start();
})();
