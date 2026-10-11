# Tappass Instagram Login

This implementation uses Meta's **Instagram API with Instagram Login**, not Facebook Login or the retired Instagram Basic Display API. It supports Business and Creator accounts. It requests only `instagram_business_basic`: profile and media reads, no publishing, messaging, comments, or insights.

## Configuration

| Name | Type | Value / purpose |
| --- | --- | --- |
| `TENVO_INSTAGRAM_APP_ID` | Non-secret config | `28789592924017071` (Instagram application ID) |
| `TENVO_INSTAGRAM_APP_SECRET` | Secret | Instagram App Secret from Instagram → API setup with Instagram login → Business login settings |
| `TENVO_INSTAGRAM_TOKEN_ENCRYPTION_KEY` | Secret | Independent, randomly generated 32-byte key, encoded as exactly 64 hexadecimal characters |
| `TENVO_INSTAGRAM_REDIRECT_URI` | Non-secret config | Exact callback registered with Meta |
| `TENVO_INSTAGRAM_DASHBOARD_URL` | Non-secret config | Canonical dashboard URL, same HTTPS origin as callback, no query/hash |

The parent Meta app is `2290280358396778`. Do not substitute this parent ID or its Facebook Login secret for the Instagram application's credentials.

Production callback to register, with **no trailing slash**:

`https://tenvo.app/api/admin/socials/instagram/callback`

Production dashboard:

`https://tenvo.app/admin/`

Preview uses the workspace's current HTTPS preview origin with the same callback path; its dashboard URL ends in `/tenvo-dashboard/`. Register the exact preview callback separately in Meta. The environment-specific preview config is not production config.

The callback intentionally uses the **dashboard origin** (tenvo.app), not the separate API host (api.tenvo.app). Owner authorization is bound to the staff session's host-only cookie. Starting on one host and returning to another would lose that binding; never fix this by accepting an unbound state or broadening cookie scope.

Do not put secrets in chat, frontend configuration, source control, or a URL. Add them through Replit Secrets. Never collect an Instagram password in Tenvo. Generate the encryption key privately, for example with `openssl rand -hex 32`, and enter it directly in the secret form. Keep the key stable; changing it makes existing tokens unreadable and requires owners to reconnect.

## Meta configuration / remaining external steps

1. Add/configure Instagram Login in the parent Meta app.
2. Register exact production and preview OAuth redirect URIs in Instagram Business login settings. Authorize only `instagram_business_basic`.
3. In development/Standard Access, add the professional account you own/manage as an Instagram tester/account and accept the invitation.
4. To serve merchant professional accounts you do not own/manage, complete Meta App Review and obtain Advanced Access. Configure Meta's required privacy/deletion details and app mode.
5. After secrets are set, sign in to the owner dashboard on its configured origin and use Connect Instagram. Complete Meta authorization and return to Socials. Real provider authorization cannot be verified with mocked tests.

In an embedded workspace preview, Connect first opens the dashboard in a standalone tab. Sign in there if necessary, then connect. This avoids both Meta's iframe restrictions and third-party cookie partitioning; the OAuth flow starts only after that tab has its own staff session.

## Meta deauthorization and data deletion

In **Instagram → API setup with Instagram login → Business login settings**, register:

- Deauthorize callback: `https://4e93a57d-ab60-4e32-92c8-620eecb87383-00-17qkhh3l7qwzu.janeway.replit.dev/api/integrations/instagram/deauthorize`
- Data deletion request: `https://4e93a57d-ab60-4e32-92c8-620eecb87383-00-17qkhh3l7qwzu.janeway.replit.dev/api/integrations/instagram/data-deletion`

Both are POST endpoints. Do not register a dashboard disconnect endpoint or a receipt status URL as the callback. These are preview-only URLs, not production registrations. The preview server must be awake and reachable by Meta without a workspace protection screen; a browser-accessible preview alone does not prove server-to-server reachability.

- Verify the base64url signed request using HMAC-SHA256 with the Instagram App Secret and constant-time signature comparison before any write. Require the declared algorithm, valid app-scoped user ID and issue time; reject expired/future/incorrect-app payloads, duplicate form fields and oversized bodies. The encryption key is not needed for cleanup.
- Persist the **app-scoped ID returned by the OAuth token exchange**, independently of the Graph profile ID. Never guess the account from a username, tenant header, Graph ID, or browser-supplied provenance.
- Erase matching account tokens, cached media, provider-derived selected posts, linked profile metadata and hidden IDs across all affected tenants, including historical imports after account switches. Invalidate pending flows on affected connections; preserve unrelated connections, manual content, membership and billing data.
- Server-owned source metadata is retained on owner saves. Stale drafts cannot restore erased imports. Connections created before this mapping existed require reconnection; do not backfill by assuming Graph and app-scoped IDs are identical.
- Cleanup and receipt persistence are one transaction. Identical signed requests return the same confirmation; older events do not erase newer consent. Account locks and minimal privacy tombstones prevent an in-flight OAuth callback from restoring deleted data.
- Deauthorization returns `{"success":true}`. Deletion returns Meta's `{"url":"…","confirmation_code":"…"}` only after committed cleanup. The returned HTTPS URL ends in `/api/integrations/instagram/data-deletion/status/<confirmation_code>` and displays completion without sign-in, account identity or tenant identifiers. Unknown codes return 404; failures return retryable 503, never false completion.
- Retain only an opaque confirmation code, request digest, HMAC-protected account key and request/completion timing for receipts and anti-replay protection. No raw account ID, username, token or signed payload is retained in the receipt. Status pages disable caching/referrers/indexing and use no third-party assets; logs omit signed bodies and confirmation codes.

Use the existing private Replit Secrets flow for both credentials. The Instagram App Secret is provided by Meta; the encryption key is an independent 64-character hexadecimal key generated privately with `openssl rand -hex 32`. Do not replace either with the other or rotate the encryption key casually. No secret values should be pasted into chat.

## Lifecycle and security

- Only authenticated owner-or-higher staff in a tenant context can connect, inspect status, synchronize, or disconnect.
- Mutating OAuth actions require the configured dashboard origin. Redirect destinations are configured, same-origin, and not supplied by a browser query.
- Random, hashed OAuth state lasts ten minutes, is consumed atomically once, and is bound to owner, tenant, and staff session.
- Exchange a single-use code server-side, require basic permission, exchange the short token for a long-lived token, then fetch the account and latest usable media.
- Store long-lived tokens with AES-256-GCM and tenant/account authenticated data. No access token, secret, authorization code, or raw state is logged or returned through settings/public endpoints.
- A refresh can occur only after the token is at least 24 hours old. The owner Refresh action can still synchronize newer tokens. An hourly scheduler checks cached feeds (normally sync every six hours) and approaching expiry; a successful refresh is retained even if a later media request fails.
- Expired/revoked tokens require authorization again. Provider errors are sanitized. Transient errors do not erase a valid connection.
- Disconnect deletes Tenvo's token and media cache and invalidates pending authorization attempts. Concurrent callbacks/sync cannot resurrect a disconnected connection. This is local unlinking: to also revoke Meta permissions, remove Tappass in Instagram Apps and websites.
- Imported media is cached server-side, not scraped. Videos use thumbnails; unavailable media URLs are skipped. Current Instagram CDN URLs are renewed on synchronization.
- Selected mode retains ordered curated/manual posts; latest mode projects cached Instagram posts minus hidden IDs. Disconnected/expired latest feeds are empty rather than silently substituted. Connecting updates the Instagram profile link and preserves all other settings.
- Native response stays `socials: {show_on_home, show_follow_button, profiles, posts}` with the existing post fields. Provider/account/authorization metadata stays owner-only.

## Database and verification

Apply the explicit Socials and Instagram migrations through the existing deployment migration process before running the updated API in a production database. No production migration or publish was performed for this work. Startup/public reads only verify schema; they do not create tables or seed tenant content.

The preview launcher runs a built bundle. Build current API/admin source before restarting it. `scripts/src/prepare-pinned-socials-preview.mjs` explicitly adds just the two Socials migrations to the verified existing synthetic pinned preview; it refuses production and does not change membership/billing rows or switch/drop the preview database.

Run database-backed verification **only** through the isolated harness:

```sh
pnpm --filter @workspace/scripts exec node src/verify-club.mjs \
   --suite=socials.integration.test.ts --suite=instagram.integration.test.ts \
   --suite=instagram-privacy.integration.test.ts
```

It creates a disposable database, pushes the schema, applies migrations, strips real provider credentials, runs fake-provider tests, and force-drops that database. Never point these tests at the pinned preview or a customer database.

## Official references

- [Instagram API with Instagram Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login)
- [Business Login: client ID, scope, exchanges and refresh requirements](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login)
- [Get started: profile and media endpoints](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started)
- [IG Media: optional media URL and video thumbnail fields](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media)
- [Instagram app setup: deauthorize and data-deletion registration](https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app)
- [Meta signed data-deletion callback and confirmation contract](https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback)
