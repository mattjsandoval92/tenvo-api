import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkTenvoTwilioVerifyReadiness,
  isMemberSmsConfigured,
} from "../src/server/member-sms-auth";

const ACCOUNT_SID = "AC7dd6c45c0d0f4fcdc163eb9119311af8";
const SERVICE_SID = "VA69a67ae11c9b8994a2dc9ca161ea1b86";

const originalKeySid = process.env.TENVO_TWILIO_API_KEY_SID;
const originalKeySecret = process.env.TENVO_TWILIO_API_KEY_SECRET;
const originalSmsReady = process.env.TWILIO_SMS_READY;

afterEach(() => {
  vi.restoreAllMocks();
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
});