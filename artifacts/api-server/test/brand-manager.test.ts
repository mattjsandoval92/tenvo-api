import { describe, expect, it } from "vitest";
import {
  HAMMER_BURGER_COLORS,
  normalizeBrandTokens,
  contrastFailures,
} from "../src/server/brand-manager";

describe("brand token normalization", () => {
  it("maps legacy nested semantic roles without changing other tenants", () => {
    const result = normalizeBrandTokens({
      brand: {
        primary: "#123456",
        accent: "#338f3c",
        background: "#ffffff",
        surface: "#252524",
        onSurface: "#000000",
      },
      type: { displayFamily: "Anton", bodyFamily: "Inter" },
      assets: { logoWord: "https://example.test/logo.svg" },
    });

    expect(result.colors).toMatchObject({
      primary: "#123456",
      secondary: "#338F3C",
      background: "#FFFFFF",
      surface: "#252524",
      text: "#000000",
    });
    expect(result.assets.logoWord).toEqual({ url: "https://example.test/logo.svg" });
    expect(result.fonts).toEqual({ display: "Anton", body: "Inter" });
  });

  it("enforces Hammer Burger palette and black text on yellow actions", () => {
    const result = normalizeBrandTokens({
      brand: { primary: "#e23b2e", accent: "#f2c14e", background: "#0b0b0b" },
    }, "hammer-burger");

    expect(result.colors).toEqual(HAMMER_BURGER_COLORS);
    expect(result.colors.success).toBe("#338F3C");
    expect(result.colors.foundationBlack).toBe("#000000");
    expect(result.colors.foundationWhite).toBe("#FFFFFF");
    expect(result.colors.onPrimary).toBe("#000000");
    expect(contrastFailures(result)).toEqual([]);
  });
});