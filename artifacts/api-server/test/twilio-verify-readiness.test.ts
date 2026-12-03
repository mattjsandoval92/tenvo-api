import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkTenvoTwilioVerifyReadiness,
  createTenvoTwilioVerifier,
  isMemberSmsConfigured,
} from "../src/server/member-sms-auth";

// Synthetic identifiers, built at runtime so no real-looking value lives in the source.
const ACCOUNT_SID = "AC" + "0".repeat(32);
const SERVICE_SID = "VA" + "0".repeat(32);

const originalAccountSid = process.env.TENVO_TWILIO_ACCOUNT_SID;
const originalServiceSid = process.env.TENVO_TWILIO_VERIFY_SERVICE_SID;
beforeEach(() => {
  process.env.TENVO_TWILIO_ACCOUNT_SID = ACCOUNT_SID;
  process.env.TENVO_TWILIO_VERIFY_SERVICE_SID = SERVICE_SID;
});

const originalKeySid = process.env.TENVO_TWILIO_API_KEY_SID;
const originalKeySecret = process.env.TENVO_TWILIO_API_KEY_SECRET;
const originalSmsReady = process.env.TWILIO_SMS_READY;

afterEach(() => {
  vi.restoreAllMocks();
  if (originalAccountSid === undefined) delete process.env.TENVO_TWILIO_ACCOUNT_SID;
  else process.env.TENVO_TWILIO_ACCOUNT_SID = originalAccountSid;
  if (originalServiceSid === undefined) delete process.env.TENVO_TWILIO_VERIFY_SERVICE_SID;
  else process.env.TENVO_TWILIO_VERIFY_SERVICE_SID = originalServiceSid;
  if (originalKeySid === undefined) delete process.env.TENVO_TWILIO_API_KEY_SID;
  else process.env.TENVO_TWILIO_API_KEY_SID = originalKeySid;
  if (originalKeySecret === undefined) delete process.env.TENVO_TWILIO_API_KEY_SECRET;
  else process.env.TENVO_TWILIO_API_KEY_SECRET = originalKeySecret;
  if (originalSmsReady === undefined) delete process.env.TWILIO_SMS_READY;
  else process.env.TWILIO_SMS_READY = originalSmsReady;
});

describe("dedicated Tenvo Twilio Verify readiness", () => {
  it("keeps SMS disabled even when dedicated credentials are present", () => {
    process.env.TENVO_TWILIO_API_KEY_SID = "SK_test";
    process.env.TENVO_TWILIO_API_KEY_SECRET = "test-secret";
    delete process.env.TWILIO_SMS_READY;

    expect(isMemberSmsConfigured()).toBe(false);
  });

  it("checks only the configured Verify service and validates its account", async () => {
    process.env.TENVO_TWILIO_API_KEY_SID = "SK_test";
    process.env.TENVO_TWILIO_API_KEY_SECRET = "test-secret";
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ sid: SERVICE_SID, account_sid: ACCOUNT_SID }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(checkTenvoTwilioVerifyReadiness()).resolves.toEqual({
      ready: true,
      accountMatches: true,
      serviceMatches: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `https://verify.twilio.com/v2/Services/${SERVICE_SID}`,
    );
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBeUndefined();
  });

  it("reports a provider failure without exposing provider response details", async () => {
    process.env.TENVO_TWILIO_API_KEY_SID = "SK_test";
    process.env.TENVO_TWILIO_API_KEY_SECRET = "test-secret";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ message: "sensitive provider detail" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(checkTenvoTwilioVerifyReadiness()).resolves.toEqual({
      ready: false,
      reason: "provider_unavailable",
    });
  });

  it("creates verifications and checks codes with the restricted Verify endpoints", async () => {
    process.env.TENVO_TWILIO_API_KEY_SID = "SK_test";
    process.env.TENVO_TWILIO_API_KEY_SECRET = "private-test-secret";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sid: "VE_test" }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "approved" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "pending" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    const verifier = createTenvoTwilioVerifier();

    await expect(verifier.start("+14155550188")).resolves.toEqual({
      sid: "VE_test",
    });
    await expect(verifier.check("+14155550188", "246810")).resolves.toBe(
      "approved",
    );
    await expect(verifier.check("+14155550188", "000000")).resolves.toBe(
      "invalid",
    );

    const start = fetchMock.mock.calls[0]!;
    expect(start[0]).toBe(
      `https://verify.twilio.com/v2/Services/${SERVICE_SID}/Verifications`,
    );
    expect(start[1]?.method).toBe("POST");
    expect(String(start[1]?.body)).toBe("To=%2B14155550188&Channel=sms");

    for (const call of fetchMock.mock.calls.slice(1)) {
      expect(call[0]).toBe(
        `https://verify.twilio.com/v2/Services/${SERVICE_SID}/VerificationCheck`,
      );
      expect(call[1]?.method).toBe("POST");
    }
    expect(String(fetchMock.mock.calls[1]?.[1]?.body)).toBe(
      "To=%2B14155550188&Code=246810",
    );
  });

  it("throws only a sanitized provider error", async () => {
    process.env.TENVO_TWILIO_API_KEY_SID = "SK_test";
    process.env.TENVO_TWILIO_API_KEY_SECRET = "private-test-secret";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          message: "raw provider detail",
          credential: "private-test-secret",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      createTenvoTwilioVerifier().start("+14155550188"),
    ).rejects.toThrow("Twilio Verify request failed (403)");
    await expect(
      createTenvoTwilioVerifier().start("+14155550188"),
    ).rejects.not.toThrow(/raw provider detail|private-test-secret/);
  });
});