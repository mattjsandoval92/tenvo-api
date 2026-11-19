import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { Alert, Button, Card, CardContent, CardHeader, CardTitle, Input, Label } from "./components/ui";
import type { RewardsTestOperation } from "../../src/shared/rewards-test";

type Workspace = { id: string; merchantId: string; locationId: string; programId: string;
  retiredAt: string | null; operationCount: number; unresolvedCount: number };
const BASE = "/api/admin/rewards-test";
export function RewardsMigrationControl({ onChanged, onHistory, workspaceId }: { onChanged: () => void; onHistory?: (ids: string[]) => void; workspaceId?: string }) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<RewardsTestOperation[] | null>(null);
  const load = useCallback(async () => {
    try {
      const result = await api<{ workspaces: Workspace[] }>(BASE + "/migration");
      setWorkspaces(result.workspaces); onHistory?.(result.workspaces.filter(w => w.retiredAt).map(w => w.id)); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Migration status unavailable"); }
  }, [onHistory]);
  useEffect(() => { void load(); }, [load, workspaceId]);
  const active = workspaces.find(w => !w.retiredAt);
  const act = async (action: "retire" | "reconcile") => {
    if (!active) return;
    setBusy(true); setNotice("");
    try {
      await api(`${BASE}/workspaces/${active.id}/${action}`, { method: "POST", body: JSON.stringify({ confirmed: true }) });
      setConfirmation("");
      setNotice(action === "retire"
        ? "Workspace retired; history preserved and pairing access revoked. Update Sandbox credentials privately, then prepare a new workspace."
        : "Read-only reconciliation finished. Uncertain operations remain blocked; no Square transactions were performed.");
      await load(); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "Migration control failed"); }
    finally { setBusy(false); }
  };
  const showHistory = async (id: string) => {
    setBusy(true);
    try { setHistory((await api<{ operations: RewardsTestOperation[] }>(`${BASE}/workspaces/${id}/history`)).operations); }
    catch (e) { setError(e instanceof Error ? e.message : "History unavailable"); }
    finally { setBusy(false); }
  };
  return <Card data-testid="rewards-migration-control">
    <CardHeader><CardTitle>Sandbox account migration</CardTitle>
      <Button variant="outline" disabled={busy} onClick={() => void load()}>Refresh migration status</Button></CardHeader>
    <CardContent>
      <p>Retirement preserves all synthetic history, revokes paired devices and expires pairing codes. It does not change Square balances, live connections, or program rules.</p>
      {error && <Alert tone="error">{error}</Alert>}
      {notice && <Alert tone="info">{notice}</Alert>}
      {active ? <>
        <p style={{ overflowWrap: "anywhere" }}>Current merchant: {active.merchantId}. Unresolved operations: {active.unresolvedCount}.</p>
        <Button variant="outline" disabled={busy} onClick={() => void act("reconcile")}>Reconcile existing operations (read only)</Button>
        <p>Keep the old Sandbox credentials until reconciliation is complete. Uncertain outcomes cannot be dismissed to force migration.</p>
        <Label htmlFor="retire-sandbox-confirm">Type RETIRE to confirm ending this workspace’s pairing access</Label>
        <Input id="retire-sandbox-confirm" value={confirmation} onChange={e => setConfirmation(e.target.value)} autoComplete="off" />
        <Button className="rt-mt" disabled={busy || confirmation !== "RETIRE" || active.unresolvedCount > 0}
          onClick={() => void act("retire")}>Retire synthetic workspace</Button>
      </> : <p>No active workspace. After updating dedicated Sandbox settings privately, use “Prepare synthetic workspace” below. Old merchant credentials cannot be reused.</p>}
      <ul className="rt-list">{workspaces.map(w => <li key={w.id} style={{ overflowWrap: "anywhere" }}>
        {w.retiredAt ? "Retired" : "Active"} · {w.merchantId} · {w.operationCount} operations{" "}
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void showHistory(w.id)}>View preserved history</Button>
      </li>)}</ul>
      {history && <div aria-live="polite"><h4>Preserved synthetic operations</h4>
        {!history.length && <p>No operations recorded.</p>}
        <ul className="rt-list">{history.map(op => <li key={op.id} style={{ overflowWrap: "anywhere" }}>{op.id} · {op.kind} · {op.state}</li>)}</ul>
      </div>}
    </CardContent>
  </Card>;
}
