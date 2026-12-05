import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
/* v2 Socials: what the member app shows in its Socials section. Logic is the same as the old
   SocialsPanel (drafts never overwritten by a refresh, Instagram sign-in outside the preview frame). */
import { ArrowDown, ArrowUp, Camera, ExternalLink, Eye, EyeOff, Link2, Plus, RefreshCw, Trash2, Unplug } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, EmptyState, Field, LoadingRows, Message, Segmented, UploadButton } from "./index";
import "./brand.css";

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

export function SocialsPage({ role }: { role: string }) {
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
    return <Card><EmptyState title="Owner access required" body="Only the business owner can manage what the app shows in Socials." /></Card>;
  }
  if (!settings) return error ? <Message>{error}</Message> : <LoadingRows label="Loading socials" />;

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

  const fieldErr = (text: string, show: boolean) => (show && text ? text : undefined);
  const statusTone = connected ? "success" : authorization?.status === "expired" ? "danger" : "neutral";

  return <div className="tv-socials">
    <div className={`tv-brand__bar${dirty ? " is-draft" : ""}`} role="status">
      <span><span className="tv-label">{dirty ? "Unsaved changes" : "All changes saved"}</span><span className="tv-meta tv-faint">{dirty ? "Members see these after you save." : "This is what members see in the app."}</span></span>
      <Button size="sm" variant="primary" disabled={saving || !dirty} onClick={save}>{saving ? "Saving…" : "Save"}</Button>
    </div>
    {outcome && <Message tone={outcome.ok ? "ok" : "error"}>{outcome.text}</Message>}
    {error && <Message>{error}</Message>}
    {message && <Message tone="ok">{message}</Message>}

    <Card title="On the home screen">
      <div className="tv-form">
        <label className="tv-check"><input type="checkbox" className="tv-check__box" checked={settings.showOnHome} onChange={(e) => setDraft({ ...settings, showOnHome: e.target.checked })} /><span><span className="tv-label">Show Socials on Home</span><span className="tv-meta tv-faint">When off, the app hides this section.</span></span></label>
        <label className="tv-check"><input type="checkbox" className="tv-check__box" checked={settings.showFollowButton} onChange={(e) => setDraft({ ...settings, showFollowButton: e.target.checked })} /><span><span className="tv-label">Show a Follow button</span><span className="tv-meta tv-faint">Links to the Instagram profile saved below.</span></span></label>
      </div>
    </Card>

    <Card title={<span className="tv-inline"><Camera size={18} aria-hidden /> Instagram</span>} action={<Badge tone={statusTone}>{authorization ? statusLabel[authorization.status] : "Checking…"}</Badge>}>
      <div className="tv-form">
        <p className="tv-body-sm tv-muted tv-flush">{connected && authorization?.username ? `Connected as @${authorization.username}. ` : ""}{authorization?.message ?? "Checking the connection."}</p>
        {connected && <p className="tv-meta tv-faint tv-flush">{authorization?.lastSyncedAt ? `Last synced ${fmt(authorization.lastSyncedAt)}. ` : "Not synced yet. "}{authorization?.expiresAt ? `Access expires ${fmt(authorization.expiresAt)}.` : ""}</p>}
        {authorization?.status === "expired" && <Message>Instagram access expired. Reconnect to keep the feed updating.</Message>}
        {role === "platform_admin" && authorization && authorization.requiredSetup.length > 0 && <ul className="tv-setup">{authorization.requiredSetup.map((item) => <li key={item} className="tv-body-sm">{item}</li>)}</ul>}
        {role === "platform_admin" && authorization?.callbackUrl && !connected && <p className="tv-meta tv-faint tv-flush">Callback URL: <code>{authorization.callbackUrl}</code></p>}
        <div className="tv-form__actions tv-form__actions--start">
          {authorization?.status !== "connected" && <Button size="sm" variant="primary" icon={<Link2 size={16} aria-hidden />} onClick={connect} disabled={!authorization?.canConnect || !!busy}>{busy === "connect" ? "Opening Instagram…" : authorization?.status === "expired" ? "Reconnect Instagram" : "Connect Instagram"}</Button>}
          {connected && <Button size="sm" icon={<RefreshCw size={16} aria-hidden />} onClick={() => action("refresh")} disabled={!!busy}>{busy === "refresh" ? "Refreshing…" : "Refresh feed"}</Button>}
          {authorization && !connected && <Button size="sm" icon={<RefreshCw size={16} aria-hidden />} onClick={() => action("refresh")} disabled={!!busy}>{busy === "refresh" ? "Checking…" : "Check status"}</Button>}
          {(connected || authorization?.status === "expired") && <Button size="sm" variant="danger" icon={<Unplug size={16} aria-hidden />} onClick={() => setConfirm({ kind: "disconnect" })} disabled={!!busy}>Disconnect</Button>}
        </div>
        {confirm?.kind === "disconnect" && <div className="tv-confirm" role="alertdialog" aria-label="Confirm disconnect">
          <p className="tv-body-sm">Disconnect Instagram? Synced posts stop showing and “Latest from Instagram” stops working. Posts you added yourself are kept.</p>
          <div className="tv-form__actions"><Button size="sm" variant="ghost" onClick={() => setConfirm(undefined)}>Cancel</Button><Button size="sm" variant="danger" onClick={() => action("disconnect")}>Disconnect</Button></div>
        </div>}
        <p className="tv-meta tv-faint tv-flush">Profile link: {instagramUrl ? <a href={instagramUrl} target="_blank" rel="noreferrer">{instagramUrl} <ExternalLink size={12} aria-hidden /></a> : "none saved yet (add it under Profile links)."}</p>
      </div>
    </Card>

    <Card title="What members see">
      <div className="tv-form">
        <Segmented label="Feed source" value={mode} onChange={(m) => setDraft({ ...settings, instagramFeedMode: m })} options={[{ value: "selected", label: "Posts you pick" }, { value: "latest", label: "Latest from Instagram" }]} />
        {mode === "latest" && !connected && <p className="tv-body-sm tv-muted tv-flush">Instagram isn't connected, so there's nothing to show yet. Connect it above, or switch to posts you pick.</p>}
        {mode === "latest" && connected && (media.length === 0 ? <p className="tv-body-sm tv-muted tv-flush">No posts synced yet. Try Refresh feed.</p>
          : <div className="tv-media">{media.map((m) => { const off = hidden.includes(m.id); return <div key={m.id} className={`tv-media__item${off ? " is-off" : ""}`}>
            <img src={m.imageUrl} alt={m.altText} loading="lazy" /><span className="tv-meta tv-clamp2">{m.caption || m.altText}</span>
            <Button size="sm" icon={off ? <Eye size={14} aria-hidden /> : <EyeOff size={14} aria-hidden />} onClick={() => toggleHidden(m.id)}>{off ? "Show" : "Hide"}</Button>
          </div>; })}</div>)}
        {mode === "selected" && connected && media.length > 0 && <>
          <span className="tv-label">From your Instagram</span>
          <div className="tv-media">{media.map((m) => { const has = selectedIds.has(m.id); return <div key={m.id} className="tv-media__item">
            <img src={m.imageUrl} alt={m.altText} loading="lazy" /><span className="tv-meta tv-clamp2">{m.caption || m.altText}</span>
            <Button size="sm" disabled={has} icon={has ? undefined : <Plus size={14} aria-hidden />} onClick={() => addSynced(m)}>{has ? "Added" : "Add"}</Button>
          </div>; })}</div>
        </>}
        <span className="tv-label">Preview</span>
        {previewPosts.length === 0
          ? <p className="tv-body-sm tv-muted tv-flush">Nothing to show yet. Add a post below{mode === "latest" ? " or connect Instagram" : ""}. The app shows nothing here until you save with Socials on.</p>
          : <div className="tv-track" aria-label="App preview of social posts">{previewPosts.map((post) => <a key={post.id} className="tv-track__card" href={isHttps(post.postUrl) ? post.postUrl : undefined} target="_blank" rel="noreferrer" aria-label={`${post.caption || post.altText} (opens in a new tab)`}>
            <img src={post.imageUrl} alt={post.altText} loading="lazy" /><span className="tv-meta tv-clamp2">{post.caption || "Social post"}</span>
          </a>)}</div>}
      </div>
    </Card>

    <Card title="Posts you pick" action={<span className="tv-meta tv-faint">{settings.posts.length} {settings.posts.length === 1 ? "post" : "posts"}</span>}>
      {settings.posts.length > 0 && <ul className="tv-rows">{settings.posts.map((post, index) => { const e = postErr(post); return <li key={post.id} className={`tv-postedit${post.visible ? "" : " is-hidden"}`}>
        <img className="tv-postedit__thumb" src={post.imageUrl} alt="" />
        <div className="tv-postedit__fields">
          <Field label="Image link" type="url" value={post.imageUrl} onChange={(ev) => changePost(index, { imageUrl: ev.target.value })} error={fieldErr(e.imageUrl, showErrors || !!post.imageUrl)} />
          <Field label="Post link" type="url" value={post.postUrl} onChange={(ev) => changePost(index, { postUrl: ev.target.value })} error={fieldErr(e.postUrl, showErrors || !!post.postUrl)} />
          <Field label="Caption" maxLength={500} value={post.caption} onChange={(ev) => changePost(index, { caption: ev.target.value })} />
          <Field label="Image description" maxLength={300} value={post.altText} onChange={(ev) => changePost(index, { altText: ev.target.value })} error={fieldErr(e.altText, true)} help="Read aloud by screen readers." />
        </div>
        <div className="tv-postedit__actions">
          <Button size="sm" variant="ghost" aria-label={`Move post ${index + 1} up`} onClick={() => movePost(index, -1)} disabled={index === 0}><ArrowUp size={16} /></Button>
          <Button size="sm" variant="ghost" aria-label={`Move post ${index + 1} down`} onClick={() => movePost(index, 1)} disabled={index === settings.posts.length - 1}><ArrowDown size={16} /></Button>
          <Button size="sm" icon={post.visible ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />} onClick={() => changePost(index, { visible: !post.visible })}>{post.visible ? "Hide" : "Show"}</Button>
          <Button size="sm" variant="danger" icon={<Trash2 size={14} aria-hidden />} onClick={() => setConfirm({ kind: "post", id: post.id })}>Remove</Button>
        </div>
        {confirm?.kind === "post" && confirm.id === post.id && <div className="tv-confirm tv-postedit__confirm" role="alertdialog" aria-label="Confirm remove post">
          <p className="tv-body-sm">Remove this post? It leaves the app when you save.</p>
          <div className="tv-form__actions"><Button size="sm" variant="ghost" onClick={() => setConfirm(undefined)}>Cancel</Button><Button size="sm" variant="danger" onClick={() => removePost(post.id)}>Remove post</Button></div>
        </div>}
      </li>; })}</ul>}
      <form className="tv-form" onSubmit={addPost} noValidate>
        <span className="tv-label">Add a post</span>
        <p className="tv-meta tv-faint tv-flush">Use an https image link you have permission to show and a link to the public post. Works without connecting Instagram.</p>
        {(() => { const e = postErr(newPost); return <div className="tv-form__row">
          <div className="tv-field"><span className="tv-field__label">Photo</span>
            {newPost.imageUrl ? <div className="tv-media-pick"><img src={newPost.imageUrl} alt="" /><span className="tv-form__actions tv-form__actions--start"><UploadButton accept="image" label="Replace" onUploaded={(m) => setNewPost({ ...newPost, imageUrl: m.url })} /><Button size="sm" variant="ghost" onClick={() => setNewPost({ ...newPost, imageUrl: "" })}>Remove</Button></span></div>
              : <UploadButton accept="image" label="Upload photo" onUploaded={(m) => setNewPost({ ...newPost, imageUrl: m.url })} />}
            {addTried && e.imageUrl && <span className="tv-field__help tv-err">Upload a photo for this post.</span>}</div>
          <Field label="Post link" type="url" placeholder="https://www.instagram.com/p/…" value={newPost.postUrl} onChange={(ev) => setNewPost({ ...newPost, postUrl: ev.target.value })} error={fieldErr(e.postUrl, addTried)} />
          <Field label="Caption (optional)" maxLength={500} value={newPost.caption} onChange={(ev) => setNewPost({ ...newPost, caption: ev.target.value })} />
          <Field label="Image description" maxLength={300} value={newPost.altText} onChange={(ev) => setNewPost({ ...newPost, altText: ev.target.value })} error={fieldErr(e.altText, addTried)} />
        </div>; })()}
        <div className="tv-form__actions tv-form__actions--start"><Button size="sm" type="submit" icon={<Plus size={14} aria-hidden />}>Add post</Button></div>
      </form>
    </Card>

    <Card title="Profile links">
      <div className="tv-form">
        <p className="tv-meta tv-faint tv-flush">Public profile links shown in the app. Saving a link doesn't connect the account.</p>
        <div className="tv-form__row">{platforms.map(({ value, label }) => { const url = settings.profiles.find((p) => p.platform === value)?.url ?? ""; return <Field key={value} label={label} type="url" inputMode="url" placeholder={`https://${value === "x" ? "x.com" : `${value}.com`}/…`} value={url} onChange={(e) => updateProfile(value, e.target.value)} error={profileErr(url) || undefined} />; })}</div>
      </div>
    </Card>
  </div>;
}
