export function PolicyLinks() {
  // These public notices belong to the root API artifact, not the dashboard path.
  return (
    <nav aria-label="Privacy and data" style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: "4px 20px", marginTop: 16 }}>
      <a href="/privacy-policy" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, color: "var(--primary)", textUnderlineOffset: 4 }}>Privacy policy</a>
      <a href="/deletion-instructions" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, color: "var(--primary)", textUnderlineOffset: 4 }}>Data deletion instructions</a>
    </nav>
  );
}
