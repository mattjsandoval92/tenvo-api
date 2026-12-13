// The web account-deletion page works for every business, named in its link, and signs members in to that business.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { pool } from "@workspace/db";
import app from "../src/app";

describe.runIf(process.env.CLUB_TEST_DATABASE === "true")("account deletion page for any business", () => {
  const suffix = randomUUID().slice(0, 8), slug = `delete-page-${suffix}`;
  beforeAll(async () => {
    await pool.query("INSERT INTO tenants(slug,name) VALUES($1,$2)", [slug, "Synthetic <Brew> Co"]);
    await pool.query("INSERT INTO tenants(slug,name,status) VALUES($1,'Synthetic closed co','archived')", [`delete-closed-${suffix}`]);
  });

  it("names the business from the link and signs in to it", async () => {
    for (const path of [`/delete-account/${slug}`, `/delete-account?tenant=${slug}`]) {
      const r = await request(app).get(path).expect(200);
      expect(r.text).toContain("Delete your member account · Synthetic &lt;Brew&gt; Co");
      expect(r.text).toContain(`const BUSINESS="${slug}"`);
      expect(r.text).not.toContain("hammer-burger");
      expect(r.text).not.toContain('href="/privacy-policy"');
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(r.headers["content-security-policy"]).toContain("connect-src 'self'");
    }
  });

  it("refuses unknown, malformed or inactive businesses with a plain page", async () => {
    await request(app).get(`/delete-account/no-such-business-${suffix}`).expect(404).expect((r) => expect(r.text).toContain("couldn’t find that business"));
    await request(app).get("/delete-account?tenant=%3Cscript%3E").expect(404);
    await request(app).get(`/delete-account/delete-closed-${suffix}`).expect(404);
  });
});
