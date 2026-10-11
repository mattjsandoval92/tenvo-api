import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Camera, ExternalLink, Eye, EyeOff, Link2, Plus, RefreshCw, Save, Trash2, Unplug } from "lucide-react";
import { api } from "./api";

type Platform = "instagram" | "facebook" | "tiktok" | "youtube" | "x";
type SocialPost = { id: string; imageUrl: string; postUrl: string; caption: string; altText: string; visible: boolean };
type SocialSettings = {
  showOnHome: boolean;
  showFollowButton: boolean;
  profiles: Array<{ platform: Platform; url: string }>;
  posts: SocialPost[];
  instagramFeedMode?: "selected" | "latest";
  instagramHiddenPostIds?: string[];
};
type Authorization = {
  status: "not_configured" | "needs_authorization" | "connected" | "expired" | "disconnected";
  message: string;
  requiredSetup: string[];
  username?: string;
  expiresAt?: string;
  lastSyncedAt?: string;
  callbackUrl?: string;
  canConnect: boolean;
};
type Envelope = { settings: SocialSettings; instagramAuthorization: Authorization; instagramMedia: SocialPost[] };
type NewPost = { imageUrl: string; postUrl: string; caption: string; altText: string };

const platforms: Array<{ value: Platform; label: string }> = [
  { value: "instagram", label: "Instagram" },
  { value: "facebook", label: "Facebook" },
  { value: "tiktok", label: "TikTok" },
  { value: "youtube", label: "YouTube" },
  { value: "x", label: "X" },
];
const emptyPost = (): NewPost => ({ imageUrl: "", postUrl: "", caption: "", altText: "" });
const outcomes: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "Instagram authorization completed. Refresh to confirm the connection status shown below." },
  denied: { ok: false, text: "New Instagram access was not granted. The current connection status is shown below." },
  failed: { ok: false, text: "The Instagram connection attempt failed. Check the current status below; you can try again." },
  invalid_state: { ok: false, text: "The connection attempt could not be verified. Start again from this page." },
  expired_state: { ok: false, text: "The connection attempt expired. Start again from this page." },
  reconnect_required: { ok: false, text: "Instagram needs to be reconnected before the feed can sync." },
};
const statusLabel: Record<Authorization["status"], string> = {
  not_configured: "Not configured",
  needs_authorization: "Needs authorization",
  connected: "Connected",
  expired: "Expired",
  disconnected: "Disconnected",
};
const isHttps = (value: string) => {
  try { const url = new URL(value.trim()); return url.protocol === "https:" && !url.username && !url.password; } catch { return false; }
};
const normalize = (s: SocialSettings): SocialSettings => ({
  ...s,
  instagramFeedMode: s.instagramFeedMode ?? "selected",
  instagramHiddenPostIds: s.instagramHiddenPostIds ?? [],
});
const fmt = (iso?: string) => { const d = iso ? new Date(iso) : null; return d && !isNaN(+d) ? d.toLocaleString() : ""; };

export function SocialsPanel({ role }: { role: string }) {
  const [settings, setSettings] = useState<SocialSettings>();
  const [authorization, setAuthorization] = useState<Authorization>();
  const [media, setMedia] = useState<SocialPost[]>([]);
  const [newPost, setNewPost] = useState<NewPost>(emptyPost);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string }>();
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState<{ kind: "post" | "disconnect"; id?: string }>();
  const [showErrors, setShowErrors] = useState(false);
  const [addTried, setAddTried] = useState(false);
  const saved = useRef("");
  const draft = useRef<SocialSettings | undefined>(undefined);
  const savingRef = useRef(false);

  const dirty = !!settings && JSON.stringify(settings) !== saved.current;

  function setDraft(next: SocialSettings) { draft.current = next; setSettings(next); }

  // Adopt a server envelope. Never overwrite unsaved edits (draft differs from the last saved copy).
  const adopt = useCallback((payload: Envelope, force = false) => {
    const incoming = normalize(payload.settings);
    const wasDirty = !!draft.current && JSON.stringify(draft.current) !== saved.current;
    saved.current = JSON.stringify(incoming);
    if (force || !wasDirty) { draft.current = incoming; setSettings(incoming); }
    setAuthorization(payload.instagramAuthorization);
    setMedia(payload.instagramMedia ?? []);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const flag = params.get("instagram");
    if (flag) {
      setOutcome(outcomes[flag] ?? outcomes.failed);
      params.delete("instagram");
      if (!params.has("panel")) params.set("panel", "socials");
      const qs = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
    }
    api<Envelope>("/api/admin/socials")
      .then((payload) => adopt(payload))
      .catch((cause) => setError((cause as Error).message));
  }, [adopt]);

  if (role !== "owner" && role !== "platform_admin") {
    return <section className="card"><h2>Owner access required</h2><p className="muted">Only a tenant owner can manage social content.</p></section>;
  }
  if (!settings) return <section className="card"><p role={error ? "alert" : undefined}>{error || "Loading social settings…"}</p></section>;

  const mode = settings.instagramFeedMode ?? "selected";
  const hidden = settings.instagramHiddenPostIds ?? [];
  const connected = authorization?.status === "connected";
  const instagramUrl = settings.profiles.find((p) => p.platform === "instagram")?.url ?? "";
  const profileErr = (url: string) => (url && !isHttps(url) ? "Use a full https:// link." : "");
  const postErr = (p: NewPost | SocialPost) => ({
    imageUrl: isHttps(p.imageUrl) ? "" : "Image link must be a valid https:// URL.",
    postUrl: isHttps(p.postUrl) ? "" : "Post link must be a valid https:// URL.",
    altText: p.altText.trim() ? "" : "Image description is required.",
  });
  const hasErr = (e: Record<string, string>) => Object.values(e).some(Boolean);
  const invalid = settings.profiles.some((p) => profileErr(p.url)) || settings.posts.some((p) => hasErr(postErr(p)));

  const latestVisible = media.filter((m) => !hidden.includes(m.id));
  const previewPosts = mode === "latest" ? latestVisible : settings.posts.filter((p) => p.visible);
  const selectedIds = new Set(settings.posts.map((p) => p.id));

  function updateProfile(platform: Platform, url: string) {
    const profiles = settings!.profiles.filter((p) => p.platform !== platform);
    if (url.trim()) profiles.push({ platform, url });
    setDraft({ ...settings!, profiles });
  }
  function addPost(event: FormEvent) {
    event.preventDefault();
    setAddTried(true);
    if (hasErr(postErr(newPost))) return;
    const post = { ...newPost, imageUrl: newPost.imageUrl.trim(), postUrl: newPost.postUrl.trim(), altText: newPost.altText.trim(), id: crypto.randomUUID(), visible: true };
    setDraft({ ...settings!, posts: [...settings!.posts, post] });
    setNewPost(emptyPost());
    setAddTried(false);
    setError("");
    setMessage("Post added to the draft. Save settings to publish it.");
  }
  function changePost(index: number, patch: Partial<SocialPost>) {
    setDraft({ ...settings!, posts: settings!.posts.map((p, i) => (i === index ? { ...p, ...patch } : p)) });
  }
  function movePost(index: number, dir: -1 | 1) {
    const next = [...settings!.posts];
    const t = index + dir;
    if (t < 0 || t >= next.length) return;
    [next[index], next[t]] = [next[t]!, next[index]!];
    setDraft({ ...settings!, posts: next });
  }
  function removePost(id: string) {
    setDraft({ ...settings!, posts: settings!.posts.filter((p) => p.id !== id) });
    setConfirm(undefined);
    setMessage("Post removed from the draft. Save settings to apply.");
  }
  function addSynced(item: SocialPost) {
    if (selectedIds.has(item.id)) return;
    setDraft({ ...settings!, posts: [...settings!.posts, { ...item, visible: true }] });
    setMessage("Instagram post added to your curated list. Save settings to apply.");
  }
  function toggleHidden(id: string) {
    setDraft({ ...settings!, instagramHiddenPostIds: hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id] });
  }

  async function save() {
    if (savingRef.current) return;
    setShowErrors(true);
    if (invalid) { setError("Fix the highlighted links and descriptions before saving."); setMessage(""); return; }
    const sent = JSON.stringify(draft.current ?? settings);
    savingRef.current = true;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const body = { ...(draft.current ?? settings), profiles: (draft.current ?? settings)!.profiles.map((p) => ({ ...p, url: p.url.trim() })) };
      const response = await api<Envelope>("/api/admin/socials", { method: "PUT", body: JSON.stringify(body) });
      // Keep edits made while the request was in flight; otherwise adopt server-normalised data.
      const editedMeanwhile = JSON.stringify(draft.current) !== sent;
      adopt(response, !editedMeanwhile);
      setShowErrors(false);
      setMessage(editedMeanwhile ? "Saved. Newer edits made while saving are still unsaved." : "Social settings saved for this workspace.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function action(kind: "refresh" | "disconnect") {
    if (busy) return;
    setBusy(kind);
    setError("");
    setMessage("");
    setConfirm(undefined);
    try {
      const response = kind === "refresh" && authorization?.status !== "connected"
        ? await api<Envelope>("/api/admin/socials")
        : await api<Envelope>(`/api/admin/socials/instagram/${kind}`, { method: "POST", body: "{}" });
      adopt(response);
      setMessage(kind === "refresh" ? "Instagram status refreshed." : "Instagram disconnected. Your curated manual posts were kept.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function connect() {
    if (busy) return;
    if (dirty || Object.values(newPost).some((value) => value.trim())) { setError("Save your changes or finish the new post before connecting Instagram; leaving this page would discard the draft."); return; }
    if (window.self !== window.top) {
      // Meta's login must not run inside the workspace preview iframe. Start only
      // after the owner has a first-party staff session in the standalone dashboard.
      const standalone = new URL(window.location.href);
      standalone.searchParams.set("panel", "socials");
      window.open(standalone.toString(), "_blank", "noopener,noreferrer");
      setMessage("Continue in the dashboard tab, sign in there if needed, then connect Instagram.");
      return;
    }
    setBusy("connect");
    setError("");
    try {
      const { authorizationUrl } = await api<{ authorizationUrl: string }>("/api/admin/socials/instagram/connect", { method: "POST", body: "{}" });
      window.location.assign(authorizationUrl);
    } catch (cause) {
      setError((cause as Error).message);
      setBusy("");
    }
  }

  const saveButton = <button className="primary socials-save" type="button" onClick={save} disabled={saving}><Save size={16} />{saving ? "Saving…" : "Save settings"}</button>;
  const fieldErr = (text: string, show: boolean) => (show && text ? <span className="social-field-error" role="alert">{text}</span> : null);

  return <div className="socials-panel">
    <section className="card">
      <div className="card-heading socials-heading">
        <div><p className="eyebrow">CUSTOMER APP · HOME</p><h2>Socials</h2><p className="muted">Choose what customers see. Saved links are not connected accounts.</p>{dirty && <span className="social-dirty">Unsaved changes</span>}</div>
        {saveButton}
      </div>
      {outcome && <p className={outcome.ok ? "success" : "error"} role="status">{outcome.text}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="success" role="status">{message}</p>}

      <fieldset className="socials-fieldset">
        <legend>Home page display</legend>
        <label className="social-toggle"><input type="checkbox" checked={settings.showOnHome} onChange={(e) => setDraft({ ...settings, showOnHome: e.target.checked })} /><span><strong>Show Socials on Home</strong><small>When off, the customer app hides this section.</small></span></label>
        <label className="social-toggle"><input type="checkbox" checked={settings.showFollowButton} onChange={(e) => setDraft({ ...settings, showFollowButton: e.target.checked })} /><span><strong>Show Follow button</strong><small>The customer app links it to the saved Instagram profile.</small></span></label>
      </fieldset>

      <div className="subsection">
        <div><h3>Social profile links</h3><p className="muted">Public https profile URLs only. They do not authorize or sync a feed.</p></div>
        <div className="social-profile-grid">
          {platforms.map(({ value, label }) => {
            const url = settings.profiles.find((p) => p.platform === value)?.url ?? "";
            const err = profileErr(url);
            return <label key={value}>{label}
              <input type="url" inputMode="url" aria-invalid={!!err} placeholder={`https://${value === "x" ? "x.com" : `${value}.com`}/…`} value={url} onChange={(e) => updateProfile(value, e.target.value)} />
              {fieldErr(err, !!err)}
            </label>;
          })}
        </div>
      </div>
    </section>

    <section className="card">
      <div className="social-connection">
        <div className="social-connection-icon"><Camera size={20} /></div>
        <div>
          <p className="eyebrow">ACCOUNT CONNECTION</p>
          <h3>Instagram authorization</h3>
          <p><span className={`social-status${connected ? " is-connected" : authorization?.status === "expired" ? " is-bad" : ""}`}>{authorization ? statusLabel[authorization.status] : "Checking…"}</span>{connected && authorization?.username ? ` @${authorization.username}` : ""}</p>
          <small>{authorization?.message ?? "Checking server authorization status."}</small>
          {connected && <p><small>{authorization?.lastSyncedAt ? `Last synced ${fmt(authorization.lastSyncedAt)}. ` : "Not synced yet. "}{authorization?.expiresAt ? `Access expires ${fmt(authorization.expiresAt)}.` : ""}</small></p>}
          {authorization?.status === "expired" && <p className="error">Authorization expired. Reconnect to resume syncing.</p>}
          {authorization && authorization.requiredSetup.length > 0 && <ul className="social-oauth-setup">{authorization.requiredSetup.map((item) => <li key={item}>{item}</li>)}</ul>}
          {authorization?.callbackUrl && !connected && <small>Callback URL: <code>{authorization.callbackUrl}</code></small>}
        </div>
      </div>
      <div className="social-conn-actions">
        {authorization?.status !== "connected" && <button className="primary" type="button" onClick={connect} disabled={!authorization?.canConnect || !!busy}><Link2 size={16} />{busy === "connect" ? "Opening Instagram…" : authorization?.status === "expired" ? "Reconnect Instagram" : "Connect Instagram"}</button>}
        {connected && <button type="button" onClick={() => action("refresh")} disabled={!!busy}><RefreshCw size={16} />{busy === "refresh" ? "Refreshing…" : "Refresh feed"}</button>}
        {(connected || authorization?.status === "expired") && <button type="button" className="danger" onClick={() => setConfirm({ kind: "disconnect" })} disabled={!!busy}><Unplug size={16} />Disconnect</button>}
        {authorization && !connected && <button type="button" onClick={() => action("refresh")} disabled={!!busy}><RefreshCw size={16} />{busy === "refresh" ? "Checking…" : "Check status"}</button>}
      </div>
      {confirm?.kind === "disconnect" && <div className="social-confirm" role="alertdialog" aria-label="Confirm disconnect">
        <p>Disconnect Instagram? Synced posts will stop appearing and the latest feed option will stop working. Your curated manual posts are kept.</p>
        <button type="button" className="danger" onClick={() => action("disconnect")}>Disconnect</button>
        <button type="button" onClick={() => setConfirm(undefined)}>Cancel</button>
      </div>}
      <div className="social-profile-saved"><span>Saved profile link</span>{instagramUrl ? <a href={instagramUrl} target="_blank" rel="noreferrer">{instagramUrl}<ExternalLink size={14} /></a> : <span className="muted">No Instagram profile URL saved.</span>}</div>
    </section>

    <section className="card">
      <div className="card-heading"><div><p className="eyebrow">FEED SOURCE</p><h2>What customers see</h2><p className="muted">Latest shows synced Instagram media. Selected shows only the posts you curate.</p></div></div>
      <div className="social-mode" role="group" aria-label="Instagram feed mode">
        <button type="button" aria-pressed={mode === "selected"} onClick={() => setDraft({ ...settings, instagramFeedMode: "selected" })}>Selected posts</button>
        <button type="button" aria-pressed={mode === "latest"} onClick={() => setDraft({ ...settings, instagramFeedMode: "latest" })}>Latest from Instagram</button>
      </div>
      {mode === "latest" && !connected && <p className="muted" style={{ marginTop: 12 }}>Instagram is not connected, so no latest posts are available. Customers will see nothing until it connects.</p>}
      {mode === "latest" && connected && <>
        {media.length === 0 ? <p className="muted" style={{ marginTop: 12 }}>No synced media yet. Try Refresh feed.</p>
          : <div className="social-media-grid">{media.map((m) => {
            const off = hidden.includes(m.id);
            return <div className={`social-media-item${off ? " is-off" : ""}`} key={m.id}>
              <img src={m.imageUrl} alt={m.altText} loading="lazy" />
              <small>{m.caption || m.altText}</small>
              <button type="button" onClick={() => toggleHidden(m.id)}>{off ? <><Eye size={16} />Show</> : <><EyeOff size={16} />Hide</>}</button>
            </div>;
          })}</div>}
      </>}
      {mode === "selected" && connected && media.length > 0 && <>
        <h3 style={{ marginTop: 20 }}>Synced Instagram posts</h3>
        <p className="muted">Add any to your curated list, then reorder or hide them below.</p>
        <div className="social-media-grid">{media.map((m) => {
          const has = selectedIds.has(m.id);
          return <div className="social-media-item" key={m.id}>
            <img src={m.imageUrl} alt={m.altText} loading="lazy" />
            <small>{m.caption || m.altText}</small>
            <button type="button" disabled={has} onClick={() => addSynced(m)}>{has ? "Already added" : <><Plus size={16} />Add</>}</button>
          </div>;
        })}</div>
      </>}
    </section>

    <section className="card">
      <div className="card-heading"><div><p className="eyebrow">PREVIEW</p><h2>Home preview</h2><p className="muted">A horizontal row of square post thumbnails, reflecting your current draft.</p></div></div>
      {previewPosts.length === 0
        ? <div className="empty socials-empty"><h3>No visible posts</h3><p>Add a post below or switch the feed source. Nothing appears in the customer app until you save with the section enabled.</p></div>
        : <div className="social-preview-track" aria-label="Customer app social posts preview">
          {previewPosts.map((post) => <a className="social-preview-card" href={isHttps(post.postUrl) ? post.postUrl : undefined} key={post.id} target="_blank" rel="noreferrer" aria-label={`${post.caption || post.altText} (opens social post in a new tab)`}>
            <img src={post.imageUrl} alt={post.altText} loading="lazy" /><span>{post.caption || "Social post"}</span>
          </a>)}
        </div>}
    </section>

    <section className="card">
      <div className="card-heading"><div><p className="eyebrow">POST ORDER & VISIBILITY</p><h2>Curated posts</h2><p className="muted">Arrows set left-to-right order. Hide keeps a post for later.{mode === "latest" ? " These are used when the feed source is Selected posts." : ""}</p></div></div>
      {settings.posts.length === 0
        ? <p className="muted">No curated posts have been added.</p>
        : <div className="social-post-list">{settings.posts.map((post, index) => {
          const e = postErr(post);
          return <article className={`social-post-editor${post.visible ? "" : " is-hidden"}`} key={post.id}>
            <img className="social-post-thumb" src={post.imageUrl} alt="" />
            <div className="social-post-fields">
              <label>Image URL<input type="url" aria-invalid={showErrors && !!e.imageUrl} value={post.imageUrl} onChange={(ev) => changePost(index, { imageUrl: ev.target.value })} />{fieldErr(e.imageUrl, showErrors || !!post.imageUrl)}</label>
              <label>Post link<input type="url" aria-invalid={showErrors && !!e.postUrl} value={post.postUrl} onChange={(ev) => changePost(index, { postUrl: ev.target.value })} />{fieldErr(e.postUrl, showErrors || !!post.postUrl)}</label>
              <label>Caption<input maxLength={500} value={post.caption} onChange={(ev) => changePost(index, { caption: ev.target.value })} /></label>
              <label>Image description<input maxLength={300} aria-invalid={!!e.altText} value={post.altText} onChange={(ev) => changePost(index, { altText: ev.target.value })} />{fieldErr(e.altText, true)}</label>
            </div>
            <div className="social-post-actions">
              <button type="button" aria-label={`Move post ${index + 1} up`} onClick={() => movePost(index, -1)} disabled={index === 0}><ArrowUp size={16} /></button>
              <button type="button" aria-label={`Move post ${index + 1} down`} onClick={() => movePost(index, 1)} disabled={index === settings.posts.length - 1}><ArrowDown size={16} /></button>
              <button type="button" onClick={() => changePost(index, { visible: !post.visible })}>{post.visible ? <><EyeOff size={16} />Hide</> : <><Eye size={16} />Show</>}</button>
              <button type="button" className="danger" aria-label={`Remove post ${index + 1}`} onClick={() => setConfirm({ kind: "post", id: post.id })}><Trash2 size={16} />Remove</button>
            </div>
            {confirm?.kind === "post" && confirm.id === post.id && <div className="social-confirm" style={{ gridColumn: "1/-1" }} role="alertdialog" aria-label="Confirm remove post">
              <p>Remove this post from your curated list? It is deleted from the customer app after you save.</p>
              <button type="button" className="danger" onClick={() => removePost(post.id)}>Remove post</button>
              <button type="button" onClick={() => setConfirm(undefined)}>Cancel</button>
            </div>}
          </article>;
        })}</div>}

      <form className="social-add-form" onSubmit={addPost} noValidate>
        <h3><Plus size={18} /> Add a curated post</h3>
        <p className="muted">Use an https image URL you have permission to display and a direct public post link. Works without Instagram authorization. Nothing is fetched or scraped.</p>
        <div className="social-profile-grid">
          {(() => {
            const e = postErr(newPost);
            return <>
              <label>Image URL<input type="url" aria-invalid={addTried && !!e.imageUrl} placeholder="https://…" value={newPost.imageUrl} onChange={(ev) => setNewPost({ ...newPost, imageUrl: ev.target.value })} />{fieldErr(e.imageUrl, addTried)}</label>
              <label>Post link<input type="url" aria-invalid={addTried && !!e.postUrl} placeholder="https://www.instagram.com/p/…" value={newPost.postUrl} onChange={(ev) => setNewPost({ ...newPost, postUrl: ev.target.value })} />{fieldErr(e.postUrl, addTried)}</label>
              <label>Caption<input maxLength={500} value={newPost.caption} onChange={(ev) => setNewPost({ ...newPost, caption: ev.target.value })} /></label>
              <label>Image description<input maxLength={300} aria-invalid={addTried && !!e.altText} value={newPost.altText} onChange={(ev) => setNewPost({ ...newPost, altText: ev.target.value })} />{fieldErr(e.altText, addTried)}</label>
            </>;
          })()}
        </div>
        <button type="submit"><Plus size={16} />Add to draft</button>
      </form>
    </section>
    <div className="socials-bottom-save">{saveButton}</div>
  </div>;
}
