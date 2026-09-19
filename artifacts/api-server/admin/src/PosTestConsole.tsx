import { useState, useEffect, type FormEvent } from "react";
import { api } from "./api";
import { Terminal, RefreshCw, ShoppingCart, RotateCcw, Award } from "lucide-react";

type AnyRow = Record<string, any>;

function Notice({ error, success }: { error?: string; success?: string }) {
  return <>{error && <p className="error" role="alert">{error}</p>}{success && <p className="success">{success}</p>}</>;
}

export function PosTestConsole() {
  const [balances, setBalances] = useState<AnyRow[]>([]);
  const [auditLog, setAuditLog] = useState<AnyRow[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  // Forms state
  const [accruePhone, setAccruePhone] = useState("");
  const [accrueAmount, setAccrueAmount] = useState("");
  const [accrueOrderId, setAccrueOrderId] = useState("");
  const [accrueIdempotency, setAccrueIdempotency] = useState<string>(crypto.randomUUID());

  const [redeemPhone, setRedeemPhone] = useState("");
  const [redeemPoints, setRedeemPoints] = useState("");
  const [redeemOrderId, setRedeemOrderId] = useState("");
  const [redeemIdempotency, setRedeemIdempotency] = useState<string>(crypto.randomUUID());

  const [refundOrderId, setRefundOrderId] = useState("");
  const [refundIdempotency, setRefundIdempotency] = useState<string>(crypto.randomUUID());

  async function loadData() {
    setLoadError("");
    try {
      const data = await api<{ balances: AnyRow[]; auditLog: AnyRow[] }>("/api/admin/pos-test/balances");
      setBalances(data.balances || []);
      setAuditLog(data.auditLog || []);
    } catch (cause) {
      setLoadError((cause as Error).message);
    } finally {
      setInitialLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  async function initMembers() {
    setBusy(true); setError(""); setMessage("");
    try {
      await api("/api/admin/pos-test/init-members", { method: "POST" });
      setMessage("Synthetic members initialized successfully.");
      await loadData();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function accrue(e?: FormEvent, isRetry = false) {
    if (e) e.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      await api("/api/admin/pos-test/accrue", {
        method: "POST",
        body: JSON.stringify({
          phone: accruePhone,
          eligibleDollars: parseInt(accrueAmount, 10),
          orderId: accrueOrderId,
          idempotencyKey: accrueIdempotency,
        }),
      });
      setMessage(`Accrual processed successfully${isRetry ? ' (Retry)' : ''}. Idempotency: ${accrueIdempotency}`);
      // Do not replace key on success so user can click "Retry"
      await loadData();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function generateNewOrder() {
    setAccrueOrderId(`ORD-${Math.floor(Math.random() * 100000)}`);
    setAccrueIdempotency(crypto.randomUUID());
  }

  async function redeem(e?: FormEvent, isRetry = false) {
    if (e) e.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      await api("/api/admin/pos-test/redeem", {
        method: "POST",
        body: JSON.stringify({ 
          phone: redeemPhone, 
          points: parseInt(redeemPoints, 10),
          orderId: redeemOrderId,
          idempotencyKey: redeemIdempotency
        }),
      });
      setMessage(`Redemption processed successfully${isRetry ? ' (Retry)' : ''}. Idempotency: ${redeemIdempotency}`);
      // Keep key for retry
      await loadData();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function generateNewRedeem() {
    setRedeemIdempotency(crypto.randomUUID());
  }

  async function refund(e?: FormEvent, isRetry = false) {
    if (e) e.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      await api("/api/admin/pos-test/refund", {
        method: "POST",
        body: JSON.stringify({ 
          orderId: refundOrderId,
          idempotencyKey: refundIdempotency
        }),
      });
      setMessage(`Refund processed successfully${isRetry ? ' (Retry)' : ''}. Idempotency: ${refundIdempotency}`);
      await loadData();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function generateNewRefund() {
    setRefundIdempotency(crypto.randomUUID());
  }

  if (initialLoading) {
    return <section className="card"><p className="muted">Loading POS Test Console...</p></section>;
  }

  if (loadError) {
    return <section className="card">
      <div className="card-heading"><h2>POS Test Console</h2></div>
      <p className="error">Failed to load data: {loadError}</p>
      <button onClick={() => { setInitialLoading(true); loadData(); }}>Retry</button>
    </section>;
  }

  return (
    <div className="workspace-grid">
      <div style={{ display: "grid", gap: "24px", alignContent: "start" }}>
        <section className="card" style={{ background: "var(--accent-soft)" }}>
          <div className="card-heading" style={{ marginBottom: "12px" }}>
            <h2 style={{ display: "flex", alignItems: "center", gap: "8px" }}><Terminal size={20} /> POS Sandbox</h2>
          </div>
          <p className="muted" style={{ fontSize: "13px" }}>
            This console simulates POS events for <strong>development only</strong>.
            It uses an isolated ledger and synthetic members.
          </p>
          <div style={{ marginTop: "16px" }}>
            <button className="primary" onClick={initMembers} disabled={busy}>Initialize Synthetic Members</button>
          </div>
          <Notice error={error} success={message} />
        </section>

        <section className="card">
          <div className="card-heading">
            <h3 style={{ display: "flex", alignItems: "center", gap: "8px" }}><ShoppingCart size={18} /> Simulate Purchase</h3>
          </div>
          <form className="form-grid" onSubmit={accrue}>
            <label>Phone Number<input required type="tel" value={accruePhone} onChange={(e) => setAccruePhone(e.target.value)} /></label>
            <label>Eligible Dollars<input required type="number" min="1" step="1" value={accrueAmount} onChange={(e) => setAccrueAmount(e.target.value)} /></label>
            <label>Order ID<input required value={accrueOrderId} onChange={(e) => setAccrueOrderId(e.target.value)} /></label>
            <label>Idempotency Key<input required value={accrueIdempotency} onChange={(e) => setAccrueIdempotency(e.target.value)} /></label>
            
            <div style={{ display: "flex", gap: "12px" }}>
              <button type="button" onClick={generateNewOrder}>New Order & Key</button>
              <button type="submit" className="primary" disabled={busy}>Simulate Purchase</button>
              <button type="button" onClick={() => accrue(undefined, true)} disabled={busy || !accrueIdempotency}>Retry Last</button>
            </div>
            <small className="muted">To test idempotency, click "Retry Last" which re-sends the exact same order and key.</small>
          </form>
        </section>

        <section className="card">
          <div className="card-heading">
            <h3 style={{ display: "flex", alignItems: "center", gap: "8px" }}><RotateCcw size={18} /> Refund Order</h3>
          </div>
          <form className="form-grid" onSubmit={refund}>
            <label>Order ID<input required value={refundOrderId} onChange={(e) => setRefundOrderId(e.target.value)} /></label>
            <label>Idempotency Key<input required value={refundIdempotency} onChange={(e) => setRefundIdempotency(e.target.value)} /></label>
            <div style={{ display: "flex", gap: "12px" }}>
              <button type="button" onClick={generateNewRefund}>New Key</button>
              <button type="submit" className="primary" disabled={busy}>Process Full Refund</button>
              <button type="button" onClick={() => refund(undefined, true)} disabled={busy || !refundIdempotency}>Retry Last</button>
            </div>
          </form>
        </section>

        <section className="card">
          <div className="card-heading">
            <h3 style={{ display: "flex", alignItems: "center", gap: "8px" }}><Award size={18} /> Reward Redemption</h3>
          </div>
          <form className="form-grid" onSubmit={redeem}>
            <label>Phone Number<input required type="tel" value={redeemPhone} onChange={(e) => setRedeemPhone(e.target.value)} /></label>
            <label>Points to Redeem<input required type="number" min="1" value={redeemPoints} onChange={(e) => setRedeemPoints(e.target.value)} /></label>
            <label>Order ID<input required value={redeemOrderId} onChange={(e) => setRedeemOrderId(e.target.value)} /></label>
            <label>Idempotency Key<input required value={redeemIdempotency} onChange={(e) => setRedeemIdempotency(e.target.value)} /></label>
            <div style={{ display: "flex", gap: "12px" }}>
              <button type="button" onClick={generateNewRedeem}>New Key</button>
              <button type="submit" className="primary" disabled={busy}>Simulate Redemption</button>
              <button type="button" onClick={() => redeem(undefined, true)} disabled={busy || !redeemIdempotency}>Retry Last</button>
            </div>
          </form>
        </section>
      </div>

      <div style={{ display: "grid", gap: "24px", alignContent: "start" }}>
        <section className="card">
          <div className="card-heading">
            <div>
              <p className="eyebrow">SANDBOX STATE</p>
              <h2>Synthetic Balances</h2>
            </div>
            <button onClick={loadData} disabled={busy}><RefreshCw size={16} /> Refresh</button>
          </div>
          {balances.length === 0 ? (
            <p className="muted">No sandbox balances yet. Initialize members first.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Phone</th>
                    <th>Points</th>
                  </tr>
                </thead>
                <tbody>
                  {balances.map((row, i) => (
                    <tr key={i}>
                      <td>{row.phone}</td>
                      <td>{row.points}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-heading">
            <h2>Audit History</h2>
          </div>
          {auditLog.length === 0 ? (
            <p className="muted">No sandbox transactions recorded.</p>
          ) : (
            <div className="timeline">
              {auditLog.map((log: any, index) => (
                <div key={index}>
                  <strong>{log.action}</strong>
                  <span>{log.details}</span>
                  <time>{new Date(log.created_at).toLocaleString()}</time>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
