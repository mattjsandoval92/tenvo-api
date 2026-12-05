/* Sign-in backdrop: a night-indigo field with three slow colour glows and a dot grid that lights up
   around the pointer (on touch screens the light drifts by itself). Built with Motion (motion.dev).
   Decorative only: hidden from assistive tech, never takes pointer events, and holds still when the
   device asks for reduced motion. */
import { useEffect } from "react";
import { animate, motion, useMotionTemplate, useMotionValue, useReducedMotion, useSpring } from "framer-motion";

const GLOWS = [
  { color: "78 70 220", size: "70vmax", left: "-22vmax", top: "-30vmax", x: ["0vmax", "9vmax", "-3vmax"], y: ["0vmax", "7vmax", "12vmax"], duration: 24 },
  { color: "139 92 246", size: "56vmax", left: "48vw", top: "-18vmax", x: ["0vmax", "-10vmax", "4vmax"], y: ["0vmax", "10vmax", "3vmax"], duration: 29 },
  { color: "34 184 230", size: "52vmax", left: "8vw", top: "58vh", x: ["0vmax", "12vmax", "-6vmax"], y: ["0vmax", "-8vmax", "-2vmax"], duration: 33 },
] as const;

export function AuthBackdrop() {
  const still = useReducedMotion();
  const px = useMotionValue(50);
  const py = useMotionValue(38);
  const sx = useSpring(px, { stiffness: 60, damping: 20, mass: 0.6 });
  const sy = useSpring(py, { stiffness: 60, damping: 20, mass: 0.6 });
  const mask = useMotionTemplate`radial-gradient(circle min(34vmax, 420px) at ${sx}% ${sy}%, #000 0%, rgb(0 0 0 / .35) 45%, transparent 100%)`;

  useEffect(() => {
    if (still) return;
    const touch = window.matchMedia("(hover: none)").matches;
    if (touch) {
      // No pointer to follow: let the light wander slowly instead.
      const a = animate(px, [50, 22, 70, 50], { duration: 16, repeat: Infinity, ease: "easeInOut" });
      const b = animate(py, [38, 62, 28, 38], { duration: 21, repeat: Infinity, ease: "easeInOut" });
      return () => { a.stop(); b.stop(); };
    }
    const move = (e: PointerEvent) => {
      px.set((e.clientX / window.innerWidth) * 100);
      py.set((e.clientY / window.innerHeight) * 100);
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, [still, px, py]);

  return <div className="tv-auth__bg" aria-hidden>
    {GLOWS.map((g, i) => <motion.span
      key={i}
      className="tv-auth__glow"
      style={{ width: g.size, height: g.size, left: g.left, top: g.top, background: `radial-gradient(circle, rgb(${g.color} / .9) 0%, rgb(${g.color} / .35) 38%, transparent 68%)` }}
      animate={still ? undefined : { x: [...g.x], y: [...g.y], scale: [1, 1.12, 0.94] }}
      transition={{ duration: g.duration, repeat: Infinity, repeatType: "mirror", ease: "easeInOut" }}
    />)}
    <span className="tv-auth__dots" />
    <motion.span className="tv-auth__dots tv-auth__dots--lit" style={{ WebkitMaskImage: mask, maskImage: mask }} />
    <span className="tv-auth__vignette" />
  </div>;
}
