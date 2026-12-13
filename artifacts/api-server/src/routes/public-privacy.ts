import { memberDeletionPage } from "../server/member-deletion-page";
import { Router } from "express";
import { pool } from "@workspace/db";
import { privacySections, deletionSections, type PrivacySection } from "../server/public-privacy-content";

const router = Router();
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function privacyPage(title: string, sections: PrivacySection[]) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escape(title)} · Tappass / Tenvo</title><meta name="description" content="${escape(title)} for Tappass / Tenvo memberships and the optional Instagram integration.">
  <meta property="og:title" content="${escape(title)} · Tappass / Tenvo"><meta property="og:description" content="Member information, Instagram integration data and privacy requests."><meta property="og:type" content="website">
  <style>body{margin:0;background:#101f27;color:#f4efe5;font:18px/1.75 "DM Sans",system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-text-size-adjust:100%}*{box-sizing:border-box}main{max-width:760px;margin:auto;padding:40px 24px 72px}a{color:#f0b09a;text-underline-offset:4px;text-decoration-thickness:1px;overflow-wrap:anywhere;transition:color .15s,background-color .15s}a:hover{color:#ffd2c2;text-decoration-thickness:2px}a:focus-visible{outline:3px solid #f0b09a;outline-offset:4px;border-radius:3px}nav{display:flex;flex-wrap:wrap;gap:4px 24px}nav a{padding:12px 0;min-height:44px}h1{font-family:"Playfair Display",Georgia,serif;font-weight:500;font-size:clamp(32px,6vw,48px);line-height:1.15;margin:32px 0 16px}h2{font-family:"Playfair Display",Georgia,serif;font-weight:500;font-size:clamp(21px,3.5vw,25px);line-height:1.3;margin:0 0 12px}section{border-top:1px solid #3a4b52;padding:28px 0}p{color:#d6dcd9;margin:0 0 14px;max-width:68ch}footer{border-top:1px solid #3a4b52;padding-top:24px}.brand{color:#f0b09a;font-weight:700;letter-spacing:.1em;font-size:15px}.review{background:#1d303a;border:1px solid #3a4b52;border-left:4px solid #f0b09a;border-radius:8px;padding:16px}@media(max-width:480px){body{font-size:17px}main{padding:24px 18px 48px}}@media(prefers-reduced-motion:reduce){a{transition:none}}</style></head><body><main>
  <div class="brand">TAPPASS / TENVO</div><nav aria-label="Privacy navigation"><a href="/privacy-policy">Privacy policy</a><a href="/deletion-instructions">Data deletion instructions</a><a href="/tenvo-dashboard/">Dashboard sign-in</a></nav>
  <h1>${escape(title)}</h1>${process.env.NODE_ENV !== "production" ? '<p class="review">Development preview — prepared for owner review before publication.</p>' : ""}
  ${sections.map(section => `<section><h2>${escape(section.title)}</h2>${section.paragraphs.map(p => `<p>${escape(p)}</p>`).join("")}</section>`).join("")}
  <footer><p>Privacy support: <a href="mailto:matt@getslate.us">matt@getslate.us</a></p><nav aria-label="Footer"><a href="/privacy-policy">Privacy policy</a><a href="/deletion-instructions">Data deletion instructions</a></nav></footer>
  </main></body></html>`;
}
router.get(["/privacy", "/privacy-policy"], (_req, res) => {
  res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).type("html").send(privacyPage("Hammer Burger privacy policy", privacySections));
});
router.get(["/deletion-instructions", "/data-deletion"], (_req, res) => {
  res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).type("html").send(privacyPage("Data deletion instructions", deletionSections));
});
// /delete-account/<slug> (or ?tenant=<slug>) for any business. With no business named it stays Hammer Burger,
// so the link already published in Hammer Burger's app keeps working.
router.get(['/delete-account','/delete-account/:slug'],async(req,res,next)=>{
 try{
  const raw=typeof req.params.slug==='string'?req.params.slug:typeof req.query.tenant==='string'?req.query.tenant:'hammer-burger';
  const slug=/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw)&&raw.length<=60?raw:'';
  const tenant=slug?(await pool.query("SELECT slug,name FROM tenants WHERE slug=$1 AND status='active'",[slug])).rows[0]:undefined;
  if(!tenant){res.status(404).set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).type('html').send(privacyPage('Business not found',[{title:'Check the link',paragraphs:['We couldn’t find that business. Open the account deletion link from your app or its privacy policy, or email matt@getslate.us for help.']}]));return;}
  const page=memberDeletionPage({slug:tenant.slug,name:tenant.name});
  res.set({'Cache-Control':'no-store','Content-Security-Policy':page.csp,'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}).type('html').send(page.html);
 }catch(e){next(e)}
});
export default router;
