// Google Wallet: a signed "Save to Google Wallet" link, and balance updates through Google's API.
import { createSign } from "node:crypto";
import { absoluteUrl, baseUrls } from "../../config/base-urls";
import type { GoogleWalletConfig } from "./config";
import type { WalletCard } from "./passes";

const b64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export function signJwt(payload: Record<string, unknown>, privateKeyPem: string): string {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKeyPem);
  return `${head}.${body}.${b64url(signature)}`;
}

/** Google ids allow letters, digits, ".", "_" and "-". */
const safeId = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, "_");
export const googleClassId = (config: GoogleWalletConfig, card: WalletCard) => `${config.issuerId}.tenvo-${safeId(card.tenant.slug)}`;
export const googleObjectId = (config: GoogleWalletConfig, card: WalletCard) => `${config.issuerId}.${safeId(card.serialNumber)}`;

/** Google needs a public image for the program logo. */
function programLogoUrl(card: WalletCard): string | null {
  const candidate = card.brand.markUrl ?? card.brand.logoUrl;
  if (candidate) {
    try {
      const url = candidate.startsWith("/") && baseUrls.api ? absoluteUrl("api", candidate) : new URL(candidate).toString();
      if (url.startsWith("https://")) return url;
    } catch {
      // fall through
    }
  }
  return baseUrls.api?.startsWith("https://") ? absoluteUrl("api", `/api/wallet/icon/${encodeURIComponent(card.serialNumber)}.png`) : null;
}

export function googleClass(config: GoogleWalletConfig, card: WalletCard) {
  const logo = programLogoUrl(card);
  return {
    id: googleClassId(config, card),
    issuerName: card.tenant.name,
    programName: `${card.tenant.name} Rewards`,
    reviewStatus: "UNDER_REVIEW",
    hexBackgroundColor: card.brand.primary,
    countryCode: "US",
    ...(logo ? { programLogo: { sourceUri: { uri: logo }, contentDescription: { defaultValue: { language: "en-US", value: card.tenant.name } } } } : {}),
    localizedAccountIdLabel: { defaultValue: { language: "en-US", value: "Staff code" } },
  };
}

export function googleObject(config: GoogleWalletConfig, card: WalletCard, appUrl: string | null) {
  const ready = card.ready.at(-1);
  const progress = ready
    ? `Ready now: ${ready.name}`
    : card.next ? `${card.next.name}: ${card.next.needed} points to go` : "Earn 1 point per $1";
  return {
    id: googleObjectId(config, card),
    classId: googleClassId(config, card),
    state: "ACTIVE",
    accountId: card.lookupCode,
    accountName: card.member.name,
    loyaltyPoints: { label: "Points", balance: { int: card.points } },
    barcode: { type: "QR_CODE", value: card.qrPayload, alternateText: `Staff code ${card.lookupCode}` },
    textModulesData: [
      { id: "next", header: ready ? "Ready now" : card.next ? "Next reward" : "Rewards", body: progress },
      { id: "rewards", header: "Rewards", body: card.rewards.map((reward) => `${reward.name}: ${reward.points} points`).join("\n") || "Rewards are coming soon." },
    ],
    ...(appUrl ? { linksModuleData: { uris: [{ uri: appUrl, description: "Your card online", id: "card" }] } } : {}),
  };
}

/** The "Add to Google Wallet" link. The class and the card travel inside the signed link. */
export function googleSaveUrl(config: GoogleWalletConfig, card: WalletCard, appUrl: string | null): string {
  const origins = baseUrls.app ? [new URL(baseUrls.app).origin] : [];
  const token = signJwt({
    iss: config.clientEmail,
    aud: "google",
    typ: "savetowallet",
    iat: Math.floor(Date.now() / 1000),
    origins,
    payload: { loyaltyClasses: [googleClass(config, card)], loyaltyObjects: [googleObject(config, card, appUrl)] },
  }, config.privateKeyPem);
  return `https://pay.google.com/gp/v/save/${token}`;
}

let cachedToken: { value: string; expires: number; email: string } | null = null;

async function accessToken(config: GoogleWalletConfig, fetcher: typeof fetch): Promise<string> {
  if (cachedToken && cachedToken.email === config.clientEmail && cachedToken.expires > Date.now() + 60_000) return cachedToken.value;
  const now = Math.floor(Date.now() / 1000);
  const assertion = signJwt({
    iss: config.clientEmail,
    scope: "https://www.googleapis.com/auth/wallet_object.issuer",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }, config.privateKeyPem);
  const response = await fetcher("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Google Wallet sign-in failed (${response.status}).`);
  const body = (await response.json()) as { access_token: string; expires_in: number };
  cachedToken = { value: body.access_token, expires: Date.now() + body.expires_in * 1000, email: config.clientEmail };
  return body.access_token;
}

/** Updates a saved card's balance and text. 404 means the member never saved it: not an error. */
export async function updateGoogleObject(
  config: GoogleWalletConfig,
  card: WalletCard,
  appUrl: string | null,
  fetcher: typeof fetch = fetch,
): Promise<"updated" | "not_saved"> {
  const object = googleObject(config, card, appUrl);
  const token = await accessToken(config, fetcher);
  const response = await fetcher(
    `https://walletobjects.googleapis.com/walletobjects/v1/loyaltyObject/${encodeURIComponent(object.id)}`,
    {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ loyaltyPoints: object.loyaltyPoints, textModulesData: object.textModulesData, accountName: object.accountName }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (response.status === 404) return "not_saved";
  if (!response.ok) throw new Error(`Google Wallet update failed (${response.status}).`);
  return "updated";
}

export function resetGoogleTokenCacheForTests() {
  cachedToken = null;
}
