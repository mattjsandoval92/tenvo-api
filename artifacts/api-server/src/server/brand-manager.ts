import { HAMMER_PRESET } from "./tenant-module-config";
import { createHash } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";
import { optimize } from "svgo";
import type { BrandTokens } from "@workspace/db/schema";

export const ASSET_KINDS = ["logoMark", "logoWord", "passArt", "heroImage"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const FONT_OPTIONS = ["Switzer", "Anton", "Inter", "Playfair Display", "Space Mono"] as const;
export const RADIUS_OPTIONS = ["none", "sm", "md", "lg", "xl"] as const;

export type BrandConfig = {
  colors: {
    primary: string;
    secondary: string;
    background: string;
    surface: string;
    text: string;
    mutedText: string;
    onPrimary: string;
    success: string;
    foundationBlack: string;
    foundationWhite: string;
  };
  fonts: { display: (typeof FONT_OPTIONS)[number]; body: (typeof FONT_OPTIONS)[number] };
  radius: (typeof RADIUS_OPTIONS)[number];
  cardRadius: (typeof RADIUS_OPTIONS)[number];
  assets: Partial<Record<AssetKind, { url: string; variants?: Record<string, string> }>>;
};

export const DEFAULT_BRAND: BrandConfig = {
  colors: {
    primary: "#C2542D",
    secondary: "#1E293B",
    background: "#F8FAFC",
    surface: "#FFFFFF",
    text: "#0F172A",
    mutedText: "#475569",
    onPrimary: "#FFFFFF",
    success: "#16A34A",
    foundationBlack: "#000000",
    foundationWhite: "#FFFFFF",
  },
  fonts: { display: "Switzer", body: "Inter" },
  radius: "md",
  cardRadius: "lg",
  assets: {},
};

/** The canonical Hammer Burger palette. Keep this tenant-specific. */
export const HAMMER_BURGER_COLORS: BrandConfig["colors"] = {
  primary: "#F1D123",
  secondary: "#409546",
  background: "#000000",
  surface: "#252524",
  text: "#FFFFFF",
  mutedText: "#FFFFFF",
  onPrimary: "#000000",
  success: "#338F3C",
  foundationBlack: "#000000",
  foundationWhite: "#FFFFFF",
};

const HEX = /^#[0-9a-f]{6}$/i;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function normalizeBrandTokens(tokens: BrandTokens, palettePreset?: string | null): BrandConfig {
  const source = object(tokens);
  const colors = object(source.colors);
  // Older tenants stored the same semantic roles under brand.*. Read both
  // shapes, preferring the current flat representation when it is valid.
  const legacyBrand = object(source.brand);
  const fonts = object(source.fonts);
  const legacyType = object(source.type);
  const shape = object(source.shape);
  const assets = object(source.assets);
  const legacyColorKeys: Record<keyof BrandConfig["colors"], string> = {
    primary: "primary", secondary: "accent", background: "background", surface: "surface",
    text: "onSurface", mutedText: "onSurface", onPrimary: "onPrimary",
    success: "success", foundationBlack: "foundationBlack", foundationWhite: "foundationWhite",
  };
  const color = (key: keyof BrandConfig["colors"]) =>
    typeof colors[key] === "string" && HEX.test(colors[key] as string)
      ? (colors[key] as string).toUpperCase()
      : typeof legacyBrand[
          legacyColorKeys[key]
        ] === "string" &&
          HEX.test(legacyBrand[
            legacyColorKeys[key]
          ] as string)
        ? (legacyBrand[
            legacyColorKeys[key]
          ] as string).toUpperCase()
        : DEFAULT_BRAND.colors[key];
  const normalizedColors = {
    primary: color("primary"),
    secondary: color("secondary"),
    background: color("background"),
    surface: color("surface"),
    text: color("text"),
    mutedText: color("mutedText"),
    onPrimary: bestOnColor(color("primary")),
    success: color("success"),
    foundationBlack: color("foundationBlack"),
    foundationWhite: color("foundationWhite"),
  };
  // The Hammer content pack locks its palette.
  // This also repairs records written in either legacy or flat token format.
  if (palettePreset === HAMMER_PRESET) Object.assign(normalizedColors, HAMMER_BURGER_COLORS);
  const displayValue = fonts.display ?? legacyType.displayFamily;
  const bodyValue = fonts.body ?? legacyType.bodyFamily;
  const display = FONT_OPTIONS.includes(displayValue as never) ? displayValue as BrandConfig["fonts"]["display"] : DEFAULT_BRAND.fonts.display;
  const body = FONT_OPTIONS.includes(bodyValue as never) ? bodyValue as BrandConfig["fonts"]["body"] : DEFAULT_BRAND.fonts.body;
  const radiusValue = source.radius ?? (typeof shape.radius === "string" ? shape.radius : undefined);
  const cardRadiusValue = source.cardRadius ?? (typeof shape.cardRadius === "string" ? shape.cardRadius : undefined);
  const radius = RADIUS_OPTIONS.includes(radiusValue as never) ? radiusValue as BrandConfig["radius"] : DEFAULT_BRAND.radius;
  const cardRadius = RADIUS_OPTIONS.includes(cardRadiusValue as never) ? cardRadiusValue as BrandConfig["cardRadius"] : DEFAULT_BRAND.cardRadius;
  const normalizedAssets = Object.fromEntries(
    Object.entries(assets).flatMap(([kind, value]) => {
      if (typeof value === "string") return [[kind, { url: value }]];
      if (value && typeof value === "object") return [[kind, value]];
      return [];
    }),
  ) as BrandConfig["assets"];
  return {
    colors: normalizedColors,
    fonts: { display, body },
    radius,
    cardRadius,
    assets: normalizedAssets,
  };
}

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function contrastRatio(foreground: string, background: string): number {
  const rgb = (hex: string) => [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  const luminance = (hex: string) => {
    const [r, g, b] = rgb(hex).map(channel);
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

export function bestOnColor(background: string): string {
  return contrastRatio("#FFFFFF", background) >= contrastRatio("#000000", background) ? "#FFFFFF" : "#000000";
}

export type ContrastFailure = {
  foreground: string;
  background: string;
  ratio: number;
  required: number;
  usage: "body" | "large";
};

export function contrastFailures(config: BrandConfig): ContrastFailure[] {
  const pairs: Array<[keyof BrandConfig["colors"], keyof BrandConfig["colors"], number, "body" | "large"]> = [
    ["text", "background", 4.5, "body"],
    ["text", "surface", 4.5, "body"],
    ["mutedText", "background", 4.5, "body"],
    ["mutedText", "surface", 4.5, "body"],
    ["onPrimary", "primary", 4.5, "body"],
    ["primary", "background", 3, "large"],
    ["secondary", "surface", 3, "large"],
  ];
  return pairs.flatMap(([foreground, background, required, usage]) => {
    const ratio = contrastRatio(config.colors[foreground], config.colors[background]);
    return ratio < required
      ? [{ foreground, background, ratio: Number(ratio.toFixed(2)), required, usage }]
      : [];
  });
}

export function sanitizeSvg(input: Buffer): Buffer {
  let source = input.toString("utf8");
  if (!/<svg[\s>]/i.test(source)) throw new Error("The file is not an SVG image.");
  source = source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject\s*>/gi, "")
    .replace(/\s+on[a-z][\w:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(?:href|xlink:href)\s*=\s*(["'])\s*(?:https?:|\/\/|data:|javascript:)[\s\S]*?\1/gi, "")
    .replace(/url\(\s*(["']?)(?:https?:|\/\/|data:|javascript:)[\s\S]*?\1\s*\)/gi, "none");
  const result = optimize(source, {
    multipass: true,
    plugins: ["preset-default", "removeScripts"],
  });
  return Buffer.from(result.data);
}

export type SniffedImage = { bytes: Buffer; extension: "png" | "jpg" | "webp" | "svg"; mime: string };

export async function sniffAndCleanImage(bytes: Buffer): Promise<SniffedImage> {
  const type = await fileTypeFromBuffer(bytes);
  if (type?.mime === "image/png") return { bytes, extension: "png", mime: type.mime };
  if (type?.mime === "image/jpeg") return { bytes, extension: "jpg", mime: type.mime };
  if (type?.mime === "image/webp") return { bytes, extension: "webp", mime: type.mime };
  if (/<svg[\s>]/i.test(bytes.subarray(0, 4096).toString("utf8"))) {
    return { bytes: sanitizeSvg(bytes), extension: "svg", mime: "image/svg+xml" };
  }
  throw new Error("Only PNG, JPEG, WebP, and SVG images are accepted.");
}

export function contentHash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function rasterVariants(image: SniffedImage, kind: AssetKind): Promise<Record<string, Buffer>> {
  if (kind === "heroImage") return {};
  const source = sharp(image.bytes, { density: 288 });
  const metadata = await source.metadata();
  const baseWidth = Math.min(metadata.width ?? (kind === "passArt" ? 1200 : 320), kind === "passArt" ? 1200 : 320);
  if (kind === "passArt") {
    return { downscaled: await sharp(image.bytes, { density: 288 }).resize({ width: baseWidth, withoutEnlargement: true }).png().toBuffer() };
  }
  return Object.fromEntries(await Promise.all([1, 2, 3].map(async (scale) => [
    `${scale}x`,
    await sharp(image.bytes, { density: 288 }).resize({ width: baseWidth * scale, withoutEnlargement: false }).png().toBuffer(),
  ])));
}