/* Program settings Tenvo sets for one client: operating mode, member-app words, tabs, ordering mode and
   plain feature flags. Owners only see the result on their Business settings page. */
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";

type Flat = Record<string, string | number | boolean | null>;
type ClientSettingsValue = { operatingMode: "loyalty" | "club"; vocabulary: Flat; flags: Flat; tabs: string[]; orderingMode: string };

export function ClientSettings({ clientId, clientName, onSaved }: { clientId: string; clientName: string; onSaved: () => void }) {
  const [value, setValue] = useState<ClientSettingsValue>();
  const [savedMode, setSavedMode] = useState<string>();
  // Typed as text so commas survive while typing; split into tabs on save.
  const [tabsText, setTabsText] = useState("");
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [saving, setSaving] = useState(false);
  useEffect(() => {
    api<{ settings: ClientSettingsValue }>(`/api/platform/tenants/${clientId}/settings`)
      .then((r) => { setValue(r.settings); setSavedMode(r.settings.operatingMode); setTabsText(r.settings.tabs.join(", ")); })
      .catch((e) => setError(e.message));
  }, [clientId]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!value) return;
    if (value.operatingMode !== savedMode && !confirm(value.operatingMode === "club"
      ? `Switch ${clientName} to club memberships? Points, reward redemption and POS turn off for this business.`
      : `Switch ${clientName} to memberships and rewards? Club check-in and tiers turn off for this business.`)) return;
    setSaving(true); setError(""); setMessage("");
    try {
      const strings = (o: Flat) => Object.fromEntries(Object.entries(o).filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), String(v ?? "")]));
      const r = await api<{ settings: ClientSettingsValue }>(`/api/platform/tenants/${clientId}/settings`, {
        method: "PUT",
        body: JSON.stringify({ operatingMode: value.operatingMode, orderingMode: value.orderingMode, tabs: tabsText.split(",").map((t) => t.trim()).filter(Boolean), vocabulary: strings(value.vocabulary), flags: Object.fromEntries(Object.entries(value.flags).filter(([k]) => k.trim())) }),
      });
      setValue(r.settings); setSavedMode(r.settings.operatingMode); setTabsText(r.settings.tabs.join(", ")); setMessage("Program settings saved."); onSaved();
    } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  }
  return <form className="client-settings" onSubmit={save} data-testid={`client-settings-${clientId}`}>
    {error && <p role="alert" className="error">{error}</p>}
    {message && <p className="success">{message}</p>}
    {!value ? (!error && <p className="muted">Loading…</p>) : <>
      <label>Program<select value={value.operatingMode} onChange={(e) => setValue({ ...value, operatingMode: e.target.value as ClientSettingsValue["operatingMode"] })} data-testid="client-settings-mode"><option value="club">Club memberships</option><option value="loyalty">Memberships and rewards</option></select></label>
      <label>Ordering mode<input value={value.orderingMode} onChange={(e) => setValue({ ...value, orderingMode: e.target.value })} maxLength={80} /></label>
      <label>Member app tabs (comma separated, up to 12)<input value={tabsText} onChange={(e) => setTabsText(e.target.value)} data-testid="client-settings-tabs" /></label>
      <KeyValueEditor title="Member app words" value={value.vocabulary} onChange={(v) => setValue({ ...value, vocabulary: v })} />
      <KeyValueEditor title="Feature flags" value={value.flags} onChange={(v) => setValue({ ...value, flags: v })} />
      <div><button className="primary" disabled={saving}>{saving ? "Saving…" : "Save program settings"}</button></div>
    </>}
  </form>;
}

function KeyValueEditor({ title, value, onChange }: { title: string; value: Flat; onChange: (value: Flat) => void }) {
  const entries = Object.entries(value);
  const rename = (from: string, to: string) => onChange(Object.fromEntries(entries.map(([k, v]) => [k === from ? to : k, v])));
  return <fieldset style={{ display: "grid", gap: 6 }}><legend>{title}</legend>
    {entries.map(([key, item], i) => <div className="key-value" key={i} style={{ display: "flex", gap: 6 }}>
      <input aria-label={`${title} name`} value={key} onChange={(e) => rename(key, e.target.value)} maxLength={60} />
      <input aria-label={`${title} value`} value={String(item ?? "")} onChange={(e) => onChange({ ...value, [key]: e.target.value })} maxLength={200} />
      <button type="button" aria-label={`Remove ${key}`} onClick={() => { const next = { ...value }; delete next[key]; onChange(next); }}>×</button>
    </div>)}
    <button type="button" onClick={() => onChange({ ...value, [`new_${entries.length + 1}`]: "" })}>+ Add</button>
  </fieldset>;
}
