import express, { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { pool } from "@workspace/db";
import { instagramPrivacyConfig, InstagramPrivacyError, processInstagramPrivacyRequest } from "../server/instagram-privacy";

const router: IRouter = Router();
router.use((_req, res, next) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "X-Robots-Tag": "noindex, nofollow" });
  next();
});
router.use(express.urlencoded({ extended: false, limit: "10kb" }));
router.use(express.json({ limit: "10kb" }));
for (const [path, kind] of [["/deauthorize", "deauthorize"], ["/data-deletion", "data_deletion"]] as const) {
  router.post(path, async (req, res) => {
    try {
      const code = await processInstagramPrivacyRequest(kind, req.body?.signed_request);
      req.log.info({ operation: `instagram_${kind}` }, "Instagram privacy request completed");
      if (kind === "deauthorize") { res.json({ success: true }); return; }
      res.json({ url: `${instagramPrivacyConfig().origin}/api/integrations/instagram/data-deletion/status/${code}`, confirmation_code: code });
    } catch (error) {
      const reason = error instanceof InstagramPrivacyError ? error.reason : "storage";
      req.log.warn({ operation: `instagram_${kind}`, reason }, "Instagram privacy request rejected or unavailable");
      res.status(reason === "configuration" || reason === "storage" ? 503 : 400).json({
        error: reason === "invalid_request" ? "INVALID_SIGNED_REQUEST" : "INSTAGRAM_PRIVACY_UNAVAILABLE",
        message: reason === "invalid_request" ? "A valid Meta signed request is required." : "Instagram privacy processing is unavailable. Retry later.",
      });
    }
  });
}
router.get("/data-deletion/status/:code", async (req, res) => {
  try {
    const code = req.params.code;
    const row = /^[a-f0-9]{32}$/.test(code) ? (await pool.query(
      "SELECT completed_at FROM instagram_privacy_requests WHERE confirmation_code=$1 AND kind='data_deletion'", [code])).rows[0] : undefined;
    res.status(row ? 200 : 404).type("html").send(statusPage(row ? code : null));
  } catch {
    req.log.warn({ operation: "instagram_deletion_status", reason: "storage" }, "Deletion status unavailable");
    res.status(503).type("html").send(statusPage(null, true));
  }
});
router.use((error: { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  res.status(error.status === 413 ? 413 : 400).json({ error: "INVALID_REQUEST", message: "A bounded, valid signed request is required." });
});

function statusPage(code: string | null, unavailable = false) {
  const title = code ? "Instagram data deletion completed" : unavailable ? "Status temporarily unavailable" : "Deletion confirmation not found";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="description" content="Check the completion of your Tappass Instagram integration data deletion request.">
  <title>${title} · Tappass</title><style>
  *{box-sizing:border-box}body{margin:0;background:#101f27;color:#f4efe5;font:16px/1.6 system-ui,sans-serif}
  main{width:min(640px,calc(100% - 32px));margin:8vh auto;padding:clamp(20px,5vw,40px);border:1px solid #36464d;border-radius:18px;background:#1d303a}
  h1{font-size:clamp(24px,6vw,34px);line-height:1.2}p{color:#cad1d0}code{display:block;overflow-wrap:anywhere;color:#eea38b}
  .brand{font-weight:700;letter-spacing:.08em;color:#eea38b}</style></head><body><main>
  <div class="brand">TAPPASS · PRIVACY</div><h1>${title}</h1>
  ${code ? `<p>Your request has been completed. Data associated with the requesting Instagram account has been removed from affected Tappass integrations: access tokens, cached media, imported posts, integration-linked profile links, and pending authorization for those connections.</p>
  <p>If no matching integration data was stored, no deletion was necessary. Other Instagram accounts, manually added content not sourced from this integration, memberships, and billing records were not deleted. Data authorized again after this request is not covered by an older request.</p>
  <p>Confirmation code</p><code>${code}</code>` :
    `<p>${unavailable ? "Please retry this same status link later." : "Use the exact status link and confirmation code provided with your deletion request. No account information is available on this page."}</p>`}
  </main></body></html>`;
}
export default router;
