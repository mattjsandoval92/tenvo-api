// Apple Wallet: builds and signs the member's .pkpass, and tells registered iPhones to refresh it.
import { createHash } from "node:crypto";
import http2 from "node:http2";
import forge from "node-forge";
import sharp from "sharp";
import { absoluteUrl, baseUrls } from "../../config/base-urls";
import { logger } from "../../lib/logger";
import type { AppleWalletConfig } from "./config";
import type { WalletCard } from "./passes";
import { zipFiles } from "./zip";

/** "#1F4E5F" → "rgb(31, 78, 95)", the color format Wallet expects. */
export function rgb(hex: string): string {
  const clean = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1] ?? "000000";
  const n = Number.parseInt(clean, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** Where Apple's devices reach this server (it must be https outside local tests). */
export function appleWebServiceUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!baseUrls.api) return null;
  const url = absoluteUrl("api", "/api/wallet/apple");
  if (url.startsWith("https://") || env.APPLE_PASS_ALLOW_HTTP === "true") return url;
  return null;
}

const imageCache = new Map<string, { at: number; bytes: Buffer | null }>();

/** Fetches a brand image (https, or this server's own media) with a size and time limit. */
export async function loadBrandImage(url: string | null): Promise<Buffer | null> {
  if (!url) return null;
  let resolved: string;
  try {
    resolved = url.startsWith("/") && baseUrls.api ? absoluteUrl("api", url) : new URL(url).toString();
  } catch {
    return null;
  }
  const ownOrigin = baseUrls.api ? new URL(baseUrls.api).origin : null;
  const parsed = new URL(resolved);
  if (parsed.protocol !== "https:" && parsed.origin !== ownOrigin) return null;
  const cached = imageCache.get(resolved);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.bytes;
  let bytes: Buffer | null = null;
  try {
    const response = await fetch(resolved, { signal: AbortSignal.timeout(4000), redirect: "follow" });
    const length = Number(response.headers.get("content-length") ?? 0);
    if (response.ok && length <= 3_000_000) {
      const body = Buffer.from(await response.arrayBuffer());
      if (body.length <= 3_000_000) bytes = body;
    }
  } catch (error) {
    logger.warn({ err: error, url: resolved }, "Wallet card image could not be loaded");
  }
  imageCache.set(resolved, { at: Date.now(), bytes });
  return bytes;
}

/** Square app icon in three sizes: the venue's mark, or a plain tile in its color. */
async function iconImages(card: WalletCard): Promise<Record<string, Buffer>> {
  const source = await loadBrandImage(card.brand.markUrl ?? card.brand.logoUrl);
  const out: Record<string, Buffer> = {};
  for (const [name, size] of [["icon.png", 29], ["icon@2x.png", 58], ["icon@3x.png", 87]] as const) {
    try {
      if (source) {
        out[name] = await sharp(source, { density: 288 })
          .resize(size, size, { fit: "contain", background: card.brand.primary })
          .flatten({ background: card.brand.primary })
          .png()
          .toBuffer();
        continue;
      }
    } catch {
      // fall back to the plain tile
    }
    out[name] = await sharp({ create: { width: size, height: size, channels: 4, background: card.brand.primary } }).png().toBuffer();
  }
  return out;
}

/** Logo across the card's top left (max 160×50 points), or nothing so the venue name shows as text. */
async function logoImages(card: WalletCard): Promise<Record<string, Buffer> | null> {
  const source = await loadBrandImage(card.brand.logoUrl);
  if (!source) return null;
  try {
    const out: Record<string, Buffer> = {};
    for (const [name, scale] of [["logo.png", 1], ["logo@2x.png", 2], ["logo@3x.png", 3]] as const) {
      out[name] = await sharp(source, { density: 288 })
        .resize(160 * scale, 50 * scale, { fit: "inside", withoutEnlargement: false })
        .png()
        .toBuffer();
    }
    return out;
  } catch {
    return null;
  }
}

export function passJson(card: WalletCard, config: AppleWalletConfig, options: { hasLogo: boolean; appUrl: string | null }) {
  const webServiceURL = appleWebServiceUrl();
  const ready = card.ready.at(-1);
  // Same order as the join page: a reward they can have now beats one they are working toward.
  const progress = ready
    ? { key: "next", label: "READY NOW", value: ready.name }
    : card.next
      ? { key: "next", label: "NEXT REWARD", value: `${card.next.name} · ${card.next.needed} to go` }
      : { key: "next", label: "REWARDS", value: "Earn 1 point per $1" };
  const rewardLines = card.rewards.map((reward) => `${reward.name}: ${reward.points} points${reward.description ? ` (${reward.description})` : ""}`);
  return {
    formatVersion: 1,
    passTypeIdentifier: config.passTypeId,
    teamIdentifier: config.teamId,
    serialNumber: card.serialNumber,
    ...(webServiceURL ? { webServiceURL, authenticationToken: card.authToken } : {}),
    organizationName: card.tenant.name,
    description: `${card.tenant.name} rewards card`,
    ...(options.hasLogo ? {} : { logoText: card.tenant.name }),
    backgroundColor: rgb(card.brand.primary),
    foregroundColor: rgb(card.brand.onPrimary),
    labelColor: rgb(card.brand.onPrimary),
    sharingProhibited: true,
    barcodes: [{ format: "PKBarcodeFormatQR", message: card.qrPayload, messageEncoding: "iso-8859-1", altText: `Staff code ${card.lookupCode}` }],
    barcode: { format: "PKBarcodeFormatQR", message: card.qrPayload, messageEncoding: "iso-8859-1", altText: `Staff code ${card.lookupCode}` },
    storeCard: {
      headerFields: [{ key: "points", label: "POINTS", value: card.points, changeMessage: "You now have %@ points." }],
      secondaryFields: [{ key: "member", label: "MEMBER", value: card.member.name }, progress],
      auxiliaryFields: [{ key: "code", label: "STAFF CODE", value: card.lookupCode }],
      backFields: [
        { key: "how", label: "How it works", value: "Show this card when you pay. You earn 1 point per $1, and staff redeem rewards from your points." },
        { key: "rewards", label: "Rewards", value: rewardLines.join("\n") || "Rewards are coming soon." },
        ...(options.appUrl ? [{ key: "link", label: "Your card online", value: options.appUrl, attributedValue: `<a href="${options.appUrl}">Open your card</a>` }] : []),
      ],
    },
  };
}

/** Detached PKCS #7 signature of manifest.json with the pass certificate, as Wallet requires. */
export function signManifest(manifest: Buffer, config: AppleWalletConfig): Buffer {
  const certificate = forge.pki.certificateFromPem(config.certPem);
  const wwdr = forge.pki.certificateFromPem(config.wwdrPem);
  const key = config.keyPassphrase
    ? forge.pki.decryptRsaPrivateKey(config.keyPem, config.keyPassphrase)
    : forge.pki.privateKeyFromPem(config.keyPem);
  if (!key) throw new Error("Apple pass key could not be read (check APPLE_PASS_KEY_PASSPHRASE).");
  const signed = forge.pkcs7.createSignedData();
  signed.content = forge.util.createBuffer(manifest.toString("binary"));
  signed.addCertificate(certificate);
  signed.addCertificate(wwdr);
  signed.addSigner({
    key,
    certificate,
    digestAlgorithm: forge.pki.oids.sha256!,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType!, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest! },
      { type: forge.pki.oids.signingTime!, value: new Date() as unknown as string },
    ],
  });
  signed.sign({ detached: true });
  return Buffer.from(forge.asn1.toDer(signed.toAsn1()).getBytes(), "binary");
}

/** The finished .pkpass file. */
export async function buildApplePass(card: WalletCard, config: AppleWalletConfig, appUrl: string | null): Promise<Buffer> {
  const logo = await logoImages(card);
  const files: Record<string, Buffer> = {
    "pass.json": Buffer.from(JSON.stringify(passJson(card, config, { hasLogo: !!logo, appUrl }))),
    ...(await iconImages(card)),
    ...(logo ?? {}),
  };
  const manifest = Buffer.from(JSON.stringify(Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, createHash("sha1").update(bytes).digest("hex")]),
  )));
  return zipFiles({ ...files, "manifest.json": manifest, signature: signManifest(manifest, config) });
}

export type ApplePushResult = { pushToken: string; status: number };
export type ApplePushSender = (config: AppleWalletConfig, pushTokens: string[]) => Promise<ApplePushResult[]>;

/** Empty push to each device: Wallet then asks this server which cards changed and fetches them. */
export const sendApplePushes: ApplePushSender = async (config, pushTokens) => {
  if (!pushTokens.length) return [];
  const session = http2.connect(config.apnsHost, {
    cert: config.certPem,
    key: config.keyPem,
    passphrase: config.keyPassphrase,
  });
  session.on("error", (error) => logger.warn({ err: error }, "Apple Wallet push connection failed"));
  try {
    return await Promise.all(pushTokens.map((pushToken) => new Promise<ApplePushResult>((resolve) => {
      const request = session.request({
        ":method": "POST",
        ":path": `/3/device/${encodeURIComponent(pushToken)}`,
        "apns-topic": config.passTypeId,
        "content-type": "application/json",
      });
      let status = 0;
      request.setTimeout(10_000, () => request.close());
      request.on("response", (headers) => { status = Number(headers[":status"] ?? 0); });
      request.on("error", () => resolve({ pushToken, status: 0 }));
      request.on("close", () => resolve({ pushToken, status }));
      request.resume();
      request.end("{}");
    })));
  } finally {
    session.close();
  }
};
