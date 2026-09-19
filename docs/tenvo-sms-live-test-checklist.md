# Tenvo SMS live-test checklist

Use this checklist only after Twilio approves the business profile and an authorized operator approves sending to a dedicated test phone.

1. Confirm the dedicated Tenvo API-key secrets are present and the read-only Verify check matches the expected account and service.
2. Choose a non-customer test tenant and an email-authenticated test member with known points, membership, and entitlement values.
3. Record the member ID and those values before testing.
4. Set `TWILIO_SMS_READY=true` in the intended environment and restart or publish so the application reloads it.
5. Confirm `/api/auth/methods` reports both email and SMS available.
6. Link the test phone from the email-authenticated member and complete one real Verify code.
7. Confirm the member ID, points, membership, and entitlements exactly match the values recorded before linking.
8. Sign out, request one phone-login code, and confirm the returning login resolves to the same member.
9. Confirm one wrong code is rejected and an immediate resend is blocked by the cooldown.
10. Check application logs for sanitized failures only. If any check fails, unset `TWILIO_SMS_READY`, restart the app, and keep email login available.