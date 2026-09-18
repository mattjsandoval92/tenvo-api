import { useEffect, useState } from "react";
import { api } from "./App";
type Data = {
  enabled: boolean;
  credentialsConfigured: boolean;
  connections: {
    store_id: string;
    enabled: boolean;
    installed: boolean;
    certified: boolean;
    last_success_at: string | null;
    last_error: string | null;
  }[];
  events: {
    id: string;
    store_id: string;
    operation: string;
    outcome: string;
    code: string | null;
    earned_units: string | null;
    spent_units: string | null;
    created_at: string;
  }[];
};
export function Shift4Panel() {
  const [data, setData] = useState<Data>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      setData(await api<Data>("/api/admin/integrations/shift4"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load connection");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  return (
    <section className="card">
      <div className="card-heading">
        <div>
          <p className="eyebrow">SKYTAB · SHIFT4</p>
          <h2>Purchase points</h2>
        </div>
        <button onClick={refresh} disabled={busy}>
          {busy ? "Loading…" : "Refresh"}
        </button>
      </div>
      <p className="muted">
        1 point per eligible dollar. Mug Club beers, mugs and member discounts
        stay separate.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data && (
        <>
          <p>
            <strong>
              {data.enabled && data.credentialsConfigured
                ? "Receiver configured"
                : "Live connection disabled"}
            </strong>{" "}
            · Each location also requires installation and certification before
            accepting transactions.
          </p>
          <h3>Locations</h3>
          {data.connections.length === 0 ? (
            <div className="empty">
              <h3>No SkyTab locations configured</h3>
              <p>
                Awaiting Shift4 access and verified location identifiers. No
                live purchases are being received.
              </p>
            </div>
          ) : (
            data.connections.map((c) => (
              <article className="card" key={c.store_id}>
                <strong>{c.store_id}</strong>
                <p>
                  {data.enabled &&
                  data.credentialsConfigured &&
                  c.enabled &&
                  c.installed &&
                  c.certified
                    ? "Ready to receive"
                    : "Not active"}{" "}
                  · Installed: {c.installed ? "Yes" : "No"} · Certified:{" "}
                  {c.certified ? "Yes" : "No"}
                </p>
                <small>
                  Last success:{" "}
                  {c.last_success_at
                    ? new Date(c.last_success_at).toLocaleString()
                    : "None"}
                </small>
                {c.last_error && <p className="error">{c.last_error}</p>}
              </article>
            ))
          )}
          <h3>Recent activity</h3>
          <p className="muted">
            Latest 50 requests. Failed requests do not change member balances.
          </p>
          {data.events.length === 0 ? (
            <p>No transactions recorded.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table
                style={{
                  width: "100%",
                  textAlign: "left",
                  borderCollapse: "collapse",
                }}
              >
                <thead>
                  <tr>
                    {[
                      "When",
                      "Location",
                      "Action",
                      "Result",
                      "Points change",
                    ].map((t) => (
                      <th key={t} style={{ padding: 12 }}>
                        {t}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.events.map((e) => (
                    <tr key={e.id}>
                      <td style={{ padding: 12 }}>
                        {new Date(e.created_at).toLocaleString()}
                      </td>
                      <td style={{ padding: 12 }}>{e.store_id}</td>
                      <td style={{ padding: 12 }}>
                        {e.operation.replace("/v1/", "")}
                      </td>
                      <td style={{ padding: 12 }}>{e.code || e.outcome}</td>
                      <td style={{ padding: 12 }}>
                        {e.outcome === "applied"
                          ? (Number(e.earned_units || 0) -
                              Number(e.spent_units || 0)) /
                            100
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}