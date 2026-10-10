import { useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Camera, ExternalLink, Eye, EyeOff, Plus, Save } from "lucide-react";
import { api } from "./api";

type Platform = "instagram" | "facebook" | "tiktok" | "youtube" | "x";
type SocialPost = {
  id: string;
  imageUrl: string;
  postUrl: string;
  caption: string;
  altText: string;
  visible: boolean;
};
type SocialSettings = {
  showOnHome: boolean;
  showFollowButton: boolean;
  profiles: Array<{ platform: Platform; url: string }>;
  posts: SocialPost[];
};
type Authorization = {
  status: "not_configured";
  message: string;
  requiredSetup: string[];
};
type NewPost = { imageUrl: string; postUrl: string; caption: string; altText: string };

const platforms: Array<{ value: Platform; label: string }> = [
  { value: "instagram", label: "Instagram" },
  { value: "facebook", label: "Facebook" },
  { value: "tiktok", label: "TikTok" },
  { value: "youtube", label: "YouTube" },
  { value: "x", label: "X" },
];
const emptyPost = (): NewPost => ({ imageUrl: "", postUrl: "", caption: "", altText: "" });

export function SocialsPanel({ role }: { role: string }) {
  const [settings, setSettings] = useState<SocialSettings>();
  const [authorization, setAuthorization] = useState<Authorization>();
  const [newPost, setNewPost] = useState<NewPost>(emptyPost);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<{ settings: SocialSettings; instagramAuthorization: Authorization }>("/api/admin/socials")
      .then((payload) => {
        setSettings(payload.settings);
        setAuthorization(payload.instagramAuthorization);
      })
      .catch((cause) => setError((cause as Error).message));
  }, []);

  function updateProfile(platform: Platform, url: string) {
    if (!settings) return;
    const profiles = settings.profiles.filter((profile) => profile.platform !== platform);
    if (url.trim()) profiles.push({ platform, url: url.trim() });
    setSettings({ ...settings, profiles });
  }

  function addPost(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setSettings({
      ...settings,
      posts: [...settings.posts, { ...newPost, id: crypto.randomUUID(), visible: true }],
    });
    setNewPost(emptyPost());
    setMessage("Post added to the draft. Save settings to update the customer app configuration.");
    setError("");
  }

  function changePost(index: number, patch: Partial<SocialPost>) {
    if (!settings) return;
    setSettings({
      ...settings,
      posts: settings.posts.map((post, position) => position === index ? { ...post, ...patch } : post),
    });
  }

  function movePost(index: number, direction: -1 | 1) {
    if (!settings) return;
    const next = [...settings.posts];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setSettings({ ...settings, posts: next });
  }

  async function save() {
    if (!settings || saving) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const response = await api<{ settings: SocialSettings; instagramAuthorization: Authorization }>(
        "/api/admin/socials",
        { method: "PUT", body: JSON.stringify(settings) },
      );
      setSettings(response.settings);
      setAuthorization(response.instagramAuthorization);
      setMessage("Social settings saved for this workspace.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (role !== "owner" && role !== "platform_admin") {
    return <section className="card"><h2>Owner access required</h2><p className="muted">Only a tenant owner can manage social content.</p></section>;
  }
  if (!settings) return <section className="card"><p role={error ? "alert" : undefined}>{error || "Loading social settings…"}</p></section>;

  const instagramUrl = settings.profiles.find((profile) => profile.platform === "instagram")?.url ?? "";
  const visiblePosts = settings.posts.filter((post) => post.visible);

  return <div className="socials-panel">
    <section className="card">
      <div className="card-heading socials-heading">
        <div><p className="eyebrow">CUSTOMER APP · HOME</p><h2>Socials</h2><p className="muted">Choose what customers see. Saved links are not connected accounts.</p></div>
        <button className="primary socials-save" type="button" onClick={save} disabled={saving}><Save size={16}/>{saving ? "Saving…" : "Save settings"}</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="success" role="status">{message}</p>}

      <fieldset className="socials-fieldset">
        <legend>Home page display</legend>
        <label className="social-toggle"><input type="checkbox" checked={settings.showOnHome} onChange={(event) => setSettings({ ...settings, showOnHome: event.target.checked })}/><span><strong>Show Socials on Home</strong><small>When off, the native customer app receives the setting but should hide this section.</small></span></label>
        <label className="social-toggle"><input type="checkbox" checked={settings.showFollowButton} onChange={(event) => setSettings({ ...settings, showFollowButton: event.target.checked })}/><span><strong>Show Follow button</strong><small>The customer app links it to the saved Instagram profile.</small></span></label>
      </fieldset>

      <div className="subsection">
        <div><h3>Social profile links</h3><p className="muted">These are public profile URLs only. They do not authorize or sync a feed.</p></div>
        <div className="social-profile-grid">
          {platforms.map(({ value, label }) => <label key={value}>{label}
            <input type="url" inputMode="url" placeholder={`https://${value === "x" ? "x.com" : `${value}.com`}/…`} value={settings.profiles.find((profile) => profile.platform === value)?.url ?? ""} onChange={(event) => updateProfile(value, event.target.value)} />
          </label>)}
        </div>
      </div>
    </section>

    <section className="card">
      <div className="social-connection">
        <div className="social-connection-icon"><Camera size={20}/></div>
        <div>
          <p className="eyebrow">ACCOUNT CONNECTION</p>
          <h3>Instagram authorization</h3>
          <p>{authorization?.status === "not_configured" ? "Not configured · owner authorization unavailable" : "Checking connection…"}</p>
          <small>{authorization?.message ?? "Checking server authorization status."}</small>
          {authorization?.requiredSetup && <ul className="social-oauth-setup">{authorization.requiredSetup.map((item) => <li key={item}>{item}</li>)}</ul>}
        </div>
      </div>
      <div className="social-profile-saved"><span>Saved profile link</span>{instagramUrl ? <a href={instagramUrl} target="_blank" rel="noreferrer">{instagramUrl}<ExternalLink size={14}/></a> : <span className="muted">No Instagram profile URL saved.</span>}</div>
    </section>

    <section className="card">
      <div className="card-heading"><div><p className="eyebrow">CURATED CONTENT</p><h2>Home preview</h2><p className="muted">A horizontal row of square, rounded post thumbnails. Only visible posts are sent to the customer app.</p></div></div>
      {visiblePosts.length === 0
        ? <div className="empty socials-empty"><h3>No visible posts yet</h3><p>Add a public image URL and its Instagram post link below. Nothing will appear in the customer app until you add posts, enable the section, and save.</p></div>
        : <div className="social-preview-track" aria-label="Customer app social posts preview">
          {visiblePosts.map((post) => <a className="social-preview-card" href={post.postUrl} key={post.id} target="_blank" rel="noreferrer" aria-label={`${post.caption || post.altText} (opens social post in a new tab)`}>
            <img src={post.imageUrl} alt={post.altText} loading="lazy"/><span>{post.caption || "Social post"}</span>
          </a>)}
        </div>}
    </section>

    <section className="card">
      <div className="card-heading"><div><p className="eyebrow">POST ORDER & VISIBILITY</p><h2>Selected posts</h2><p className="muted">Use the arrows to set their left-to-right order. Hide keeps a draft for later.</p></div></div>
      {settings.posts.length === 0
        ? <p className="muted">No curated posts have been added.</p>
        : <div className="social-post-list">{settings.posts.map((post, index) => <article className={`social-post-editor${post.visible ? "" : " is-hidden"}`} key={post.id}>
          <img className="social-post-thumb" src={post.imageUrl} alt=""/>
          <div className="social-post-fields">
            <label>Image URL<input type="url" value={post.imageUrl} onChange={(event) => changePost(index, { imageUrl: event.target.value })}/></label>
            <label>Post link<input type="url" value={post.postUrl} onChange={(event) => changePost(index, { postUrl: event.target.value })}/></label>
            <label>Caption<input maxLength={500} value={post.caption} onChange={(event) => changePost(index, { caption: event.target.value })}/></label>
            <label>Image description<input maxLength={300} required value={post.altText} onChange={(event) => changePost(index, { altText: event.target.value })}/></label>
          </div>
          <div className="social-post-actions">
            <button type="button" aria-label={`Move post ${index + 1} up`} onClick={() => movePost(index, -1)} disabled={index === 0}><ArrowUp size={16}/></button>
            <button type="button" aria-label={`Move post ${index + 1} down`} onClick={() => movePost(index, 1)} disabled={index === settings.posts.length - 1}><ArrowDown size={16}/></button>
            <button type="button" onClick={() => changePost(index, { visible: !post.visible })}>{post.visible ? <><EyeOff size={16}/>Hide</> : <><Eye size={16}/>Show</>}</button>
          </div>
        </article>)}</div>}

      <form className="social-add-form" onSubmit={addPost}>
        <h3><Plus size={18}/> Add a curated post</h3>
        <p className="muted">Use an image URL you have permission to display and a direct public post link. No content is fetched or scraped.</p>
        <div className="social-profile-grid">
          <label>Image URL<input type="url" required placeholder="https://…" value={newPost.imageUrl} onChange={(event) => setNewPost({ ...newPost, imageUrl: event.target.value })}/></label>
          <label>Post link<input type="url" required placeholder="https://www.instagram.com/p/…" value={newPost.postUrl} onChange={(event) => setNewPost({ ...newPost, postUrl: event.target.value })}/></label>
          <label>Caption<input maxLength={500} value={newPost.caption} onChange={(event) => setNewPost({ ...newPost, caption: event.target.value })}/></label>
          <label>Image description<input maxLength={300} required value={newPost.altText} onChange={(event) => setNewPost({ ...newPost, altText: event.target.value })}/></label>
        </div>
        <button type="submit"><Plus size={16}/>Add to draft</button>
      </form>
    </section>
    <div className="socials-bottom-save"><button className="primary" type="button" onClick={save} disabled={saving}><Save size={16}/>{saving ? "Saving…" : "Save settings"}</button></div>
  </div>;
}
