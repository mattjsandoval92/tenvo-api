/* Program settings Tenvo sets for one client: operating mode, member-app words, tabs, point of sale and
   plain feature flags. Owners only see the result on their Business settings page. */
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { Button, Field, Message, Select, errorText } from "./ui2";
import { POS_NAMES } from "./ui2/PointOfSalePage";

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
      .catch((e) => setError(errorText(e)));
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
    } catch (e) { setError(errorText(e)); } finally { setSaving(false); }
  }
  return <form className="client-settings" onSubmit={save} data-testid={`client-settings-${clientId}`}>
    {error && <Message>{error}</Message>}
    {message && <Message tone="ok">{message}</Message>}
    {!value ? (!error && <p className="tv-pg-note">Loading…</p>) : <>
      <div className="tv-pg-grid2">
        <Select label="Program" value={value.operatingMode} onChange={(e) => setValue({ ...value, operatingMode: e.target.value as ClientSettingsValue["operatingMode"] })} data-testid="client-settings-mode"><option value="club">Club memberships</option><option value="loyalty">Memberships and rewards</option></Select>
        <Select label="Point of sale" value={value.orderingMode} onChange={(e) => setValue({ ...value, orderingMode: e.target.value })} data-testid="client-settings-pos" help="Which POS they use. Clover connects from their Point of sale page; Square and Shift4 from their own pages.">
          {!(value.orderingMode in POS_NAMES) && <option value={value.orderingMode}>{value.orderingMode}</option>}
          {Object.entries(POS_NAMES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </Select>
      </div>
      <Field label="Member app tabs" value={tabsText} onChange={(e) => setTabsText(e.target.value)} data-testid="client-settings-tabs" help="Comma separated, up to 12." />
      <KeyValueEditor title="Member app words" value={value.vocabulary} onChange={(v) => setValue({ ...value, vocabulary: v })} />
      <KeyValueEditor title="Feature flags" value={value.flags} onChange={(v) => setValue({ ...value, flags: v })} />
      <div className="tv-pg-actions"><Button type="submit" variant="primary" disabled={saving}>{saving ? "Saving…" : "Save program settings"}</Button></div>
    </>}
  </form>;
}

function KeyValueEditor({ title, value, onChange }: { title: string; value: Flat; onChange: (value: Flat) => void }) {
  const entries = Object.entries(value);
  const rename = (from: string, to: string) => onChange(Object.fromEntries(entries.map(([k, v]) => [k === from ? to : k, v])));
  return <fieldset className="client-kv"><legend>{title}</legend>
    {entries.map(([key, item], i) => <div className="client-kv__row" key={i}>
      <input className="tv-field__control" aria-label={`${title} name`} value={key} onChange={(e) => rename(key, e.target.value)} maxLength={60} />
      <input className="tv-field__control" aria-label={`${title} value`} value={String(item ?? "")} onChange={(e) => onChange({ ...value, [key]: e.target.value })} maxLength={200} />
      <Button size="sm" variant="ghost" aria-label={`Remove ${key}`} onClick={() => { const next = { ...value }; delete next[key]; onChange(next); }}>Remove</Button>
    </div>)}
    <div><Button size="sm" onClick={() => onChange({ ...value, [`new_${entries.length + 1}`]: "" })}>Add</Button></div>
  </fieldset>;
}
