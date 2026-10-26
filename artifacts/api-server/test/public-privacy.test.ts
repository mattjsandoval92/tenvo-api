import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import publicPrivacyRouter from "../src/routes/public-privacy";

const app = express().use(publicPrivacyRouter);

describe("public privacy notices", () => {
  it.each(["/privacy-policy", "/privacy", "/deletion-instructions", "/data-deletion"])(
    "serves %s without a session or tenant",
    async (path) => {
      const result = await request(app).get(path).expect(200);
      expect(result.headers["content-type"]).toContain("text/html");
      expect(result.headers["set-cookie"]).toBeUndefined();
      expect(result.text).toContain('href="mailto:matt@getslate.us"');
      expect(result.text).toContain('href="/privacy-policy"');
      expect(result.text).toContain('href="/deletion-instructions"');
    },
  );
  it("documents limited scope, encrypted tokens and retained historical imports", async () => {
    const result = await request(app).get("/privacy-policy").expect(200);
    expect(result.text).toContain("instagram_business_basic");
    for (const identity of ["Hammer Burger privacy policy", "HAMMER BURGER LLC", "com.hammerburger.members", "Resident LLC", "info@hammerburger.com"]) expect(result.text).toContain(identity);
    expect(result.text).toContain("AES-256-GCM");
    expect(result.text).toContain("Disconnect is not a promise to erase historical imports");
    expect(result.text).toContain("hashed account/request identifiers");
    expect(result.text).toContain("restaurant-managed member information");
  });
  it("provides separate member, disconnect, Meta and support deletion paths", async () => {
    const result = await request(app).get("/deletion-instructions").expect(200);
    expect(result.text).toContain("does not erase historical imported posts");
    expect(result.text).toContain("cancels or schedules cancellation of subscriptions");
    expect(result.text).toContain("fixed completion deadline");
    expect(result.text).toContain("raw request payload");
  });
});
