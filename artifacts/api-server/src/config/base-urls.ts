export type BaseUrlKey = "app" | "admin" | "api";

function normalizeUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;

  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Base URL must use http or https: ${value}`);
  }

  return url.toString().replace(/\/$/, "");
}

function replitDeploymentUrl(): string | undefined {
  const domain = process.env.REPLIT_DOMAINS?.split(",")[0]?.trim();
  if (!domain) return undefined;

  return normalizeUrl(
    domain.startsWith("http://") || domain.startsWith("https://")
      ? domain
      : `https://${domain}`,
  );
}

const fallbackUrl = replitDeploymentUrl();

export const baseUrls: Record<BaseUrlKey, string> = {
  app: normalizeUrl(process.env.APP_BASE_URL) ?? fallbackUrl ?? "",
  admin: normalizeUrl(process.env.ADMIN_BASE_URL) ?? fallbackUrl ?? "",
  api: normalizeUrl(process.env.API_BASE_URL) ?? fallbackUrl ?? "",
};

export function absoluteUrl(base: BaseUrlKey, pathname: string): string {
  if (!baseUrls[base]) {
    throw new Error(`Base URL is not configured: ${base}`);
  }

  return new URL(pathname, `${baseUrls[base]}/`).toString();
}