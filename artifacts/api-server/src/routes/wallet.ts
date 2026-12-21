// Wallet cards for points members: "Add to Apple Wallet" / "Add to Google Wallet" links, the
// web service Apple Wallet calls to keep a card current, and the push that tells it to.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Router, type Response } from "express";
import sharp from "sharp";
import { pool } from "@workspace/db";
import { requireMember, type AuthenticatedMemberRequest } from "../middlewares/auth";
import { hasModule } from "../server/tenant-modules";
import { absoluteUrl, baseUrls } from "../config/base-urls";
import { appleWalletConfig, googleWalletConfig } from "../server/wallet/config";
import { buildApplePass, sendApplePushes, type ApplePushSender } from "../server/wallet/apple";
import { googleSaveUrl, updateGoogleObject } from "../server/wallet/google";
import {
  ensureWalletPass,
  findWalletPass,
  setWalletNotifier,
  walletCard,
  type WalletCard,
  type WalletChange,
} from "../server/wallet/passes";
import { logger } from "../lib/logger";

const router = Router();

const linkSecret = process.env.SESSION_SECRET || process.env.MEMBER_SESSION_SECRET || randomBytes(32).toString("hex");
const LINK_TTL_SECONDS = 15 * 60;

const sign = (serial: string, expires: number) =>
  createHmac("sha256", linkSecret).update(`wallet:${serial}:${expires}`).digest("base64url");

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const cardUrl = (card: WalletCard) => (baseUrls.app ? absoluteUrl("app", card.joinPath) : null);

/** Links the member's own page uses for the Wallet buttons. Each provider is null until set up. */
router.get("/me/wallet", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  res.set("Cache-Control", "no-store");
  const apple = appleWalletConfig();
  const google = googleWalletConfig();
  if (!(await hasModule(req.tenantId, "points"))) {
    return res.status(404).json({ error: "POINTS_NOT_AVAILABLE", message: "This business has no points card." });
  }
  if (!apple && !google) return res.json({ apple: null, google: null });
  const pass = await ensureWalletPass(req.tenantId!, req.memberId);
  const card = await walletCard(pass);
  if (!card) return res.status(404).json({ error: "MEMBER_NOT_FOUND", message: "Member was not found." });
  let appleUrl: string | null = null;
  if (apple && baseUrls.api) {
    const expires = Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS;
    appleUrl = absoluteUrl(
      "api",
      `/api/wallet/apple/download/${encodeURIComponent(card.serialNumber)}?expires=${expires}&sig=${sign(card.serialNumber, expires)}`,
    );
  }
  let googleUrl: string | null = null;
  if (google) {
    googleUrl = googleSaveUrl(google, card, cardUrl(card));
    if (!pass.google_object_issued) {
      await pool.query("UPDATE wallet_passes SET google_object_issued=true WHERE id=$1", [pass.id]);
    }
  }
  return res.json({ apple: appleUrl, google: googleUrl });
});

async function sendPass(res: Response, card: WalletCard) {
  const config = appleWalletConfig();
  if (!config) return res.status(404).json({ error: "WALLET_NOT_AVAILABLE", message: "Apple Wallet is not set up." });
  const bytes = await buildApplePass(card, config, cardUrl(card));
  res.set({
    "Content-Type": "application/vnd.apple.pkpass",
    "Content-Disposition": `attachment; filename="${card.tenant.slug}-rewards.pkpass"`,
    "Cache-Control": "no-store",
    "Last-Modified": card.updatedAt.toUTCString(),
  });
  return res.send(bytes);
}

/** The signed, short-lived download the "Add to Apple Wallet" button opens. */
router.get("/wallet/apple/download/:serial", async (req, res) => {
  const serial = String(req.params.serial);
  const expires = Number(req.query.expires);
  const sig = typeof req.query.sig === "string" ? req.query.sig : "";
  if (!Number.isInteger(expires) || expires < Date.now() / 1000 || !sameText(sig, sign(serial, expires))) {
    return res.status(403).json({ error: "LINK_EXPIRED", message: "This link has expired. Open your card again to get a new one." });
  }
  const pass = await findWalletPass(serial);
  const card = pass ? await walletCard(pass) : null;
  if (!card) return res.status(404).json({ error: "PASS_NOT_FOUND", message: "Card not found." });
  return sendPass(res, card);
});

// --- Apple Wallet web service (the URLs and replies Apple's devices expect) ---

async function authorizedPass(req: { get(name: string): string | undefined; params: Record<string, string> }) {
  const config = appleWalletConfig();
  if (!config || req.params.passTypeId !== config.passTypeId) return null;
  const pass = await findWalletPass(String(req.params.serial));
  const token = /^ApplePass (.+)$/.exec(req.get("Authorization") ?? "")?.[1] ?? "";
  if (!pass || !token || !sameText(token, pass.auth_token)) return null;
  return pass;
}

router.post("/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId/:serial", async (req, res) => {
  const pass = await authorizedPass(req as never);
  if (!pass) return res.sendStatus(401);
  const pushToken = typeof req.body?.pushToken === "string" ? req.body.pushToken.trim() : "";
  const deviceId = String(req.params.deviceId);
  if (!pushToken || pushToken.length > 256 || deviceId.length > 128) return res.sendStatus(400);
  const result = await pool.query(
    `INSERT INTO wallet_device_registrations(device_library_id,serial_number,push_token) VALUES($1,$2,$3)
     ON CONFLICT (device_library_id,serial_number) DO UPDATE SET push_token=EXCLUDED.push_token
     RETURNING (xmax = 0) AS inserted`,
    [deviceId, pass.serial_number, pushToken],
  );
  return res.sendStatus(result.rows[0]?.inserted ? 201 : 200);
});

router.delete("/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId/:serial", async (req, res) => {
  const pass = await authorizedPass(req as never);
  if (!pass) return res.sendStatus(401);
  await pool.query(
    "DELETE FROM wallet_device_registrations WHERE device_library_id=$1 AND serial_number=$2",
    [String(req.params.deviceId), pass.serial_number],
  );
  return res.sendStatus(200);
});

router.get("/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId", async (req, res) => {
  const config = appleWalletConfig();
  if (!config || req.params.passTypeId !== config.passTypeId) return res.sendStatus(404);
  const since = typeof req.query.passesUpdatedSince === "string" && /^\d{1,20}$/.test(req.query.passesUpdatedSince)
    ? req.query.passesUpdatedSince
    : "0";
  const result = await pool.query(
    `SELECT p.serial_number, floor(extract(epoch from p.updated_at)*1000000)::bigint::text AS tag
       FROM wallet_device_registrations r JOIN wallet_passes p ON p.serial_number=r.serial_number
      WHERE r.device_library_id=$1 AND floor(extract(epoch from p.updated_at)*1000000)::bigint > $2::bigint`,
    [String(req.params.deviceId), since],
  );
  if (!result.rows.length) return res.sendStatus(204);
  const lastUpdated = result.rows.map((row) => BigInt(row.tag)).reduce((a, b) => (a > b ? a : b)).toString();
  return res.json({ serialNumbers: result.rows.map((row) => row.serial_number), lastUpdated });
});

router.get("/wallet/apple/v1/passes/:passTypeId/:serial", async (req, res) => {
  const pass = await authorizedPass(req as never);
  if (!pass) return res.sendStatus(401);
  const since = req.get("If-Modified-Since");
  if (since && !Number.isNaN(Date.parse(since)) && Math.floor(new Date(pass.updated_at).getTime() / 1000) <= Math.floor(Date.parse(since) / 1000)) {
    return res.sendStatus(304);
  }
  const card = await walletCard(pass);
  if (!card) return res.sendStatus(401);
  return sendPass(res, card);
});

router.post("/wallet/apple/v1/log", (req, res) => {
  const logs = Array.isArray(req.body?.logs) ? req.body.logs.slice(0, 20).map((line: unknown) => String(line).slice(0, 500)) : [];
  if (logs.length) logger.info({ logs }, "Apple Wallet device log");
  res.sendStatus(200);
});

/** Fallback program logo for Google Wallet when the business has no https logo: a tile in its color. */
router.get("/wallet/icon/:file", async (req, res) => {
  const serial = String(req.params.file).replace(/\.png$/, "");
  const pass = await findWalletPass(serial);
  const card = pass ? await walletCard(pass) : null;
  if (!card) return res.sendStatus(404);
  const png = await sharp({ create: { width: 660, height: 660, channels: 4, background: card.brand.primary } }).png().toBuffer();
  res.set({ "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
  return res.send(png);
});

// --- Keeping saved cards current ---

let applePush: ApplePushSender = sendApplePushes;
export function setApplePushSenderForTests(sender: ApplePushSender | null) {
  applePush = sender ?? sendApplePushes;
}
let googleFetch: typeof fetch = fetch;
export function setGoogleFetchForTests(fetcher: typeof fetch | null) {
  googleFetch = fetcher ?? fetch;
}

export async function notifyWalletChanges(changes: WalletChange[]): Promise<void> {
  const apple = appleWalletConfig();
  if (apple) {
    const serials = changes.map((change) => change.pass.serial_number);
    const registrations = await pool.query(
      "SELECT device_library_id,serial_number,push_token FROM wallet_device_registrations WHERE serial_number=ANY($1::text[])",
      [serials],
    );
    const tokens = [...new Set(registrations.rows.map((row) => row.push_token as string))];
    const results = await applePush(apple, tokens);
    const gone = results.filter((result) => result.status === 410).map((result) => result.pushToken);
    if (gone.length) await pool.query("DELETE FROM wallet_device_registrations WHERE push_token=ANY($1::text[])", [gone]);
    const failed = results.filter((result) => result.status !== 200 && result.status !== 410);
    if (failed.length) logger.warn({ failed: failed.length }, "Some Apple Wallet pushes failed");
  }
  const google = googleWalletConfig();
  if (google) {
    for (const change of changes.filter((item) => item.pass.google_object_issued)) {
      try {
        const card = await walletCard(change.pass);
        if (card) await updateGoogleObject(google, card, cardUrl(card), googleFetch);
      } catch (error) {
        logger.warn({ err: error }, "Google Wallet card update failed");
      }
    }
  }
}

setWalletNotifier(notifyWalletChanges);

export default router;
