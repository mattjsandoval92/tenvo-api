// Wallet cards: signed Apple .pkpass, Apple's refresh web service, Google save links and updates.
// Uses throwaway certificates and keys made here; nothing is sent to Apple or Google.
import { createHash, createVerify, generateKeyPairSync, randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import forge from "node-forge";
import { pool } from "@workspace/db";
import app from "../src/app";
import { zipFiles } from "../src/server/wallet/zip";
import { rgb } from "../src/server/wallet/apple";
import { signJwt } from "../src/server/wallet/google";
import { googleWalletConfig, appleWalletConfig } from "../src/server/wallet/config";
import { syncWalletPasses } from "../src/server/wallet/passes";
import { setApplePushSenderForTests, setGoogleFetchForTests } from "../src/routes/wallet";

/** Reads a zip made by zipFiles back into name → bytes. */
function unzip(zip: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i += 1) {
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32), offset = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const body = zip.subarray(start, start + size);
    out[name] = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

function makeCert(subject: string, keys: forge.pki.rsa.KeyPair, issuer?: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey }) {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = String(Date.now() % 1e9);
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  cert.setSubject([{ name: "commonName", value: subject }]);
  cert.setIssuer(issuer ? issuer.cert.subject.attributes : [{ name: "commonName", value: subject }]);
  cert.sign(issuer?.key ?? keys.privateKey, forge.md.sha256.create());
  return cert;
}

describe("wallet building blocks", () => {
  it("writes zips that read back byte for byte", () => {
    const files = { "pass.json": Buffer.from(JSON.stringify({ a: "x".repeat(500) })), "icon.png": Buffer.from([1, 2, 3]) };
    expect(unzip(zipFiles(files))).toEqual(files);
  });

  it("turns brand hex into Wallet colors", () => {
    expect(rgb("#1F4E5F")).toBe("rgb(31, 78, 95)");
    expect(rgb("nope")).toBe("rgb(0, 0, 0)");
  });

  it("signs Google links with RS256 that the public key verifies", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwt = signJwt({ hello: "wallet" }, privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    const [head, body, sig] = jwt.split(".");
    expect(createVerify("RSA-SHA256").update(`${head}.${body}`).verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(body!, "base64url").toString())).toEqual({ hello: "wallet" });
  });

  it("stays off until every setting is present", () => {
    expect(appleWalletConfig({ APPLE_PASS_TYPE_ID: "pass.x" })).toBeNull();
    expect(googleWalletConfig({ GOOGLE_WALLET_ISSUER_ID: "123", GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: "{}" })).toBeNull();
    expect(googleWalletConfig({ GOOGLE_WALLET_ISSUER_ID: "abc", GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "a", private_key: "b" }) })).toBeNull();
  });
});

describe.runIf(process.env.CLUB_TEST_DATABASE === "true")("Wallet cards", () => {
  const suffix = randomUUID().slice(0, 8);
  const saved = { ...process.env };
  const passTypeId = "pass.test.tenvo.rewards";
  let tenant: string, member: string, auth: Record<string, string>;
  let wwdrPem: string, certPem: string;
  let googlePublicKey: string;
  const pushes: string[][] = [];
  const googleCalls: { url: string; body: any }[] = [];
  const setBalance = async (points: number) => {
    await pool.query("INSERT INTO shift4_ledgers(tenant_id,state) VALUES($1,$2) ON CONFLICT (tenant_id) DO UPDATE SET state=$2",
      [tenant, { version: 1, balances: [[JSON.stringify([tenant, member]), points * 100]], offers: [], purchases: [] }]);
  };

  beforeAll(async () => {
    // Throwaway "Apple WWDR" authority, pass certificate, and Google service account.
    const caKeys = forge.pki.rsa.generateKeyPair(1024), passKeys = forge.pki.rsa.generateKeyPair(1024);
    const ca = makeCert("Test WWDR", caKeys);
    const pass = makeCert(`Pass Type ID: ${passTypeId}`, passKeys, { cert: ca, key: caKeys.privateKey });
    wwdrPem = forge.pki.certificateToPem(ca);
    certPem = forge.pki.certificateToPem(pass);
    const google = generateKeyPairSync("rsa", { modulusLength: 2048 });
    googlePublicKey = google.publicKey.export({ type: "spki", format: "pem" }).toString();
    Object.assign(process.env, {
      DEV_ECHO_AUTH_CODE: "true",
      APPLE_PASS_TYPE_ID: passTypeId,
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_PASS_CERT_PEM: Buffer.from(certPem).toString("base64"),
      APPLE_PASS_KEY_PEM: forge.pki.privateKeyToPem(passKeys.privateKey),
      APPLE_WWDR_CERT_PEM: wwdrPem,
      APPLE_PASS_ALLOW_HTTP: "true",
      GOOGLE_WALLET_ISSUER_ID: "3388000000012345678",
      GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: "wallet@test.iam.gserviceaccount.com",
        private_key: google.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      }),
    });
    setApplePushSenderForTests(async (_config, tokens) => {
      pushes.push(tokens);
      return tokens.map((pushToken) => ({ pushToken, status: pushToken.startsWith("gone") ? 410 : 200 }));
    });
    setGoogleFetchForTests((async (url: string, init: RequestInit) => {
      if (String(url).includes("oauth2")) return new Response(JSON.stringify({ access_token: "test-token", expires_in: 3600 }), { status: 200 });
      googleCalls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }) as typeof fetch);

    const hash = await bcrypt.hash("Synthetic-Wallet-2026", 10);
    tenant = (await pool.query(
      `INSERT INTO tenants(slug,name,features) VALUES($1,'Synthetic Wallet Bar','{"modules":{"points":{"enabled":true}}}'::jsonb) RETURNING id`,
      ["wallet-" + suffix])).rows[0].id;
    await pool.query("INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES($1,$2,'Synthetic owner','owner',$3)",
      [tenant, `wallet-owner-${suffix}@example.test`, hash]);
    const email = `wallet-guest-${suffix}@example.test`;
    const sent = await request(app).post("/api/auth/request-code").set("X-Tenant-Id", tenant).send({ email }).expect(200);
    const verified = await request(app).post("/api/auth/verify-code").set("X-Tenant-Id", tenant)
      .send({ email, code: sent.body.code, deviceLabel: "Join page" }).expect(200);
    auth = { Authorization: `Bearer ${verified.body.token}` };
    await request(app).patch("/api/me/profile").set(auth).send({ name: "Synthetic Riley" }).expect(200);
    member = (await pool.query("SELECT id FROM members WHERE tenant_id=$1", [tenant])).rows[0].id;
    await setBalance(120);
  }, 60_000);

  afterAll(() => {
    process.env = saved;
    setApplePushSenderForTests(null);
    setGoogleFetchForTests(null);
  });

  let serial = "", token = "", lastModified = "";

  it("tells the join page which wallets are on", async () => {
    const join = await request(app).get(`/api/loyalty/wallet-${suffix}/join`).expect(200);
    expect(join.body.wallet).toEqual({ apple: true, google: true });
  });

  it("gives a signed Apple Wallet card with the member's points and staff QR", async () => {
    const links = await request(app).get("/api/me/wallet").set(auth).expect(200);
    expect(links.body.apple).toMatch(/\/api\/wallet\/apple\/download\/[A-Za-z0-9_-]+\?expires=\d+&sig=/);
    const url = new URL(links.body.apple);
    const res = await request(app).get(url.pathname + url.search).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = []; r.on("data", (c: Buffer) => chunks.push(c)); r.on("end", () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(res.headers["content-type"]).toBe("application/vnd.apple.pkpass");
    lastModified = res.headers["last-modified"];
    const files = unzip(res.body as Buffer);
    expect(Object.keys(files).sort()).toEqual(["icon.png", "icon@2x.png", "icon@3x.png", "manifest.json", "pass.json", "signature"]);
    const pass = JSON.parse(files["pass.json"]!.toString());
    serial = pass.serialNumber; token = pass.authenticationToken;
    expect(pass).toMatchObject({ passTypeIdentifier: passTypeId, teamIdentifier: "TEAM123456", organizationName: "Synthetic Wallet Bar", logoText: "Synthetic Wallet Bar" });
    expect(pass.webServiceURL).toMatch(/\/api\/wallet\/apple$/);
    expect(pass.storeCard.headerFields[0]).toMatchObject({ label: "POINTS", value: 120 });
    expect(pass.storeCard.secondaryFields[0]).toMatchObject({ value: "Synthetic Riley" });
    expect(pass.storeCard.secondaryFields[1]).toMatchObject({ label: "NEXT REWARD", value: "Fries · 30 to go" });
    expect(pass.barcodes[0].message).toMatch(/^tenvo:member:/);
    // Manifest lists every file's SHA-1; the signature is PKCS #7 over the manifest by the pass cert.
    const manifest = JSON.parse(files["manifest.json"]!.toString());
    for (const name of ["pass.json", "icon.png", "icon@2x.png", "icon@3x.png"])
      expect(manifest[name]).toBe(createHash("sha1").update(files[name]!).digest("hex"));
    const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(files.signature!.toString("binary"))) as forge.pkcs7.PkcsSignedData;
    expect(p7.certificates.map((c) => forge.pki.certificateToPem(c))).toEqual([certPem, wwdrPem]);
    // Old or forged links are refused.
    await request(app).get(url.pathname + url.search.replace(/sig=[^&]+/, "sig=forged")).expect(403);
    await request(app).get(`/api/wallet/apple/download/${serial}?expires=1&sig=x`).expect(403);
  });

  it("serves Apple's web service only with the card's own token", async () => {
    const path = `/api/wallet/apple/v1/devices/device-${suffix}/registrations/${passTypeId}/${serial}`;
    await request(app).post(path).set("Authorization", "ApplePass wrong-token").send({ pushToken: "push-1" }).expect(401);
    await request(app).post(path).set("Authorization", `ApplePass ${token}`).send({ pushToken: "push-1" }).expect(201);
    await request(app).post(path).set("Authorization", `ApplePass ${token}`).send({ pushToken: "push-1" }).expect(200);
    await request(app).post(`/api/wallet/apple/v1/devices/old-${suffix}/registrations/${passTypeId}/${serial}`)
      .set("Authorization", `ApplePass ${token}`).send({ pushToken: "gone-1" }).expect(201);
    const list = await request(app).get(`/api/wallet/apple/v1/devices/device-${suffix}/registrations/${passTypeId}`).expect(200);
    expect(list.body.serialNumbers).toEqual([serial]);
    await request(app).get(`/api/wallet/apple/v1/devices/device-${suffix}/registrations/${passTypeId}?passesUpdatedSince=${list.body.lastUpdated}`).expect(204);
    await request(app).get(`/api/wallet/apple/v1/passes/${passTypeId}/${serial}`).set("Authorization", `ApplePass ${token}`)
      .set("If-Modified-Since", lastModified).expect(304);
    await request(app).get(`/api/wallet/apple/v1/passes/${passTypeId}/${serial}`).set("Authorization", "ApplePass nope").expect(401);
    await request(app).post("/api/wallet/apple/v1/log").send({ logs: ["test line"] }).expect(200);
  });

  it("gives a Google Wallet link carrying the same card", async () => {
    const links = await request(app).get("/api/me/wallet").set(auth).expect(200);
    const jwt = String(links.body.google).replace("https://pay.google.com/gp/v/save/", "");
    const [head, body, sig] = jwt.split(".");
    expect(createVerify("RSA-SHA256").update(`${head}.${body}`).verify(googlePublicKey, Buffer.from(sig!, "base64url"))).toBe(true);
    const claims = JSON.parse(Buffer.from(body!, "base64url").toString());
    expect(claims).toMatchObject({ iss: "wallet@test.iam.gserviceaccount.com", aud: "google", typ: "savetowallet" });
    const object = claims.payload.loyaltyObjects[0];
    expect(object).toMatchObject({ accountName: "Synthetic Riley", loyaltyPoints: { balance: { int: 120 } } });
    expect(object.id).toBe(`3388000000012345678.${serial}`);
    expect(claims.payload.loyaltyClasses[0]).toMatchObject({ id: `3388000000012345678.tenvo-wallet-${suffix}`, programName: "Synthetic Wallet Bar Rewards" });
  });

  it("refreshes saved cards when points change, and forgets devices Apple says are gone", async () => {
    const list = await request(app).get(`/api/wallet/apple/v1/devices/device-${suffix}/registrations/${passTypeId}`).expect(200);
    pushes.length = 0; googleCalls.length = 0;
    expect(await syncWalletPasses(tenant)).toEqual([]); // Nothing moved yet.
    await setBalance(310);
    const changes = await syncWalletPasses(tenant);
    expect(changes.map((c) => c.points)).toEqual([310]);
    expect(pushes.flat().sort()).toEqual(["gone-1", "push-1"]);
    expect(googleCalls[0]?.url).toContain(`loyaltyObject/3388000000012345678.${serial}`);
    expect(googleCalls[0]?.body.loyaltyPoints).toEqual({ label: "Points", balance: { int: 310 } });
    const gone = await pool.query("SELECT count(*)::int AS n FROM wallet_device_registrations WHERE push_token='gone-1'");
    expect(gone.rows[0].n).toBe(0);
    const updated = await request(app).get(`/api/wallet/apple/v1/devices/device-${suffix}/registrations/${passTypeId}?passesUpdatedSince=${list.body.lastUpdated}`).expect(200);
    expect(updated.body.serialNumbers).toEqual([serial]);
    const fresh = await request(app).get(`/api/wallet/apple/v1/passes/${passTypeId}/${serial}`).set("Authorization", `ApplePass ${token}`)
      .buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on("data", (d: Buffer) => c.push(d)); r.on("end", () => cb(null, Buffer.concat(c))); })
      .expect(200);
    const freshPass = JSON.parse(unzip(fresh.body as Buffer)["pass.json"]!.toString());
    expect(freshPass.storeCard.headerFields[0].value).toBe(310);
    expect(freshPass.storeCard.secondaryFields[1]).toMatchObject({ label: "READY NOW", value: "Classic Burger" });
    await request(app).delete(`/api/wallet/apple/v1/devices/device-${suffix}/registrations/${passTypeId}/${serial}`)
      .set("Authorization", `ApplePass ${token}`).expect(200);
  });

  it("offers no wallet links when the accounts are not set up", async () => {
    delete process.env.APPLE_PASS_TYPE_ID;
    delete process.env.GOOGLE_WALLET_ISSUER_ID;
    const links = await request(app).get("/api/me/wallet").set(auth).expect(200);
    expect(links.body).toEqual({ apple: null, google: null });
    const join = await request(app).get(`/api/loyalty/wallet-${suffix}/join`).expect(200);
    expect(join.body.wallet).toEqual({ apple: false, google: false });
  });
});
