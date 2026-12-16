// Apple Wallet and Google Wallet settings. Both stay off until every value they need is set,
// so a deployment without the accounts behaves exactly as before.

/** Reads a PEM or JSON secret given either as-is or base64 encoded (easier to paste into a secret). */
export function readSecret(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  // A PEM pasted on one line keeps its line breaks as "\n"; JSON already escapes them itself.
  if (trimmed.startsWith("-----BEGIN")) return trimmed.replace(/\\n/g, "\n");
  if (trimmed.startsWith("{")) return trimmed;
  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
    if (decoded.startsWith("-----BEGIN") || decoded.startsWith("{")) return decoded;
  } catch {
    // fall through
  }
  return undefined;
}

export type AppleWalletConfig = {
  passTypeId: string;
  teamId: string;
  certPem: string;
  keyPem: string;
  keyPassphrase?: string;
  wwdrPem: string;
  /** api.push.apple.com in production, the sandbox host only for development passes. */
  apnsHost: string;
};

export type GoogleWalletConfig = {
  issuerId: string;
  clientEmail: string;
  privateKeyPem: string;
};

export function appleWalletConfig(env: NodeJS.ProcessEnv = process.env): AppleWalletConfig | null {
  const passTypeId = env.APPLE_PASS_TYPE_ID?.trim();
  const teamId = env.APPLE_TEAM_ID?.trim();
  const certPem = readSecret(env.APPLE_PASS_CERT_PEM);
  const keyPem = readSecret(env.APPLE_PASS_KEY_PEM);
  const wwdrPem = readSecret(env.APPLE_WWDR_CERT_PEM);
  if (!passTypeId || !teamId || !certPem || !keyPem || !wwdrPem) return null;
  return {
    passTypeId,
    teamId,
    certPem,
    keyPem,
    keyPassphrase: env.APPLE_PASS_KEY_PASSPHRASE || undefined,
    wwdrPem,
    apnsHost: env.APPLE_APNS_HOST?.trim() || "https://api.push.apple.com",
  };
}

export function googleWalletConfig(env: NodeJS.ProcessEnv = process.env): GoogleWalletConfig | null {
  const issuerId = env.GOOGLE_WALLET_ISSUER_ID?.trim();
  const raw = readSecret(env.GOOGLE_WALLET_SERVICE_ACCOUNT_JSON);
  if (!issuerId || !/^\d+$/.test(issuerId) || !raw) return null;
  try {
    const account = JSON.parse(raw) as { client_email?: string; private_key?: string };
    if (!account.client_email || !account.private_key) return null;
    return { issuerId, clientEmail: account.client_email, privateKeyPem: account.private_key };
  } catch {
    return null;
  }
}

export function walletStatus(env: NodeJS.ProcessEnv = process.env) {
  return { apple: !!appleWalletConfig(env), google: !!googleWalletConfig(env) };
}
