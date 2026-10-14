export type PrivacySection = { title: string; paragraphs: string[] };

export const privacySections: PrivacySection[] = [
  { title: "About this policy", paragraphs: [
    "Tappass/Tenvo provides restaurant membership services and an operations dashboard. This policy describes information used by those services, including the optional Instagram integration. Individual restaurants may have their own privacy notices and practices.",
    "Restaurant-managed member information and platform-managed integration data are different. The restaurant manages its membership program and member relationship; Tappass/Tenvo operates the software, authentication, billing integrations and optional Instagram connections. These descriptions explain operational responsibilities, not a statement of unconfirmed legal entity or controller status.",
  ] },
  { title: "Member accounts and restaurant operations", paragraphs: [
    "Depending on the features used, we process names, email addresses, phone numbers and verification status; account and membership identifiers; plan and membership status; and membership, benefit redemption, visit and billing history. Optional signup preferences include email/SMS marketing choices, consent records and birthday information for birthday offers.",
    "Authorized restaurant staff can access information for their restaurant to manage members, validate benefits and support the membership program. Staff accounts, roles, password hashes, authentication challenges and sessions are used to control access. Contact the restaurant about its member records, offers and communications; contact platform support for help routing a request.",
  ] },
  { title: "Payments and service providers", paragraphs: [
    "Stripe processes membership payments through provider-hosted checkout. The platform stores provider identifiers and subscription, invoice or payment-status information needed to administer membership billing. Payment details entered into provider-hosted checkout are handled by that provider; those details are not collected as raw card numbers by the membership application. Where enabled, the Shift4/Skytab restaurant integration exchanges restaurant user, purchase and rewards information; restaurant point-of-sale commerce remains separate from platform membership billing.",
    "Resend/email delivery and Twilio phone verification services support account messages and verification where configured. Expo's push service delivers notifications where enabled. Hosting, database and file-storage services support operation of the application. Providers receive information needed for the feature being used and have their own privacy practices. Instagram/Meta receives authorization and API requests when an owner connects Instagram.",
  ] },
  { title: "Optional marketing and birthday preferences", paragraphs: [
    "Signup records separate choices for marketing email, marketing SMS and birthday offers. These choices are distinct from account verification and service messages. Birthday benefit eligibility may depend on the restaurant's offer conditions and selected preferences.",
    "To ask to change marketing preferences or stop restaurant marketing, contact the restaurant or email platform support. This policy does not claim that every channel has an automated unsubscribe workflow. Stopping marketing does not by itself delete an account or cancel a paid membership.",
  ] },
  { title: "Instagram profile, media and tokens", paragraphs: [
    "A restaurant owner can choose to connect a professional Business or Creator Instagram account. OAuth requests only instagram_business_basic for basic profile and media access. This integration does not request permission to send messages, manage comments or publish Instagram posts.",
    "We process the app-scoped Instagram account ID, Graph profile ID and username; media IDs, captions, media types, image/video thumbnail URLs, post permalinks, timestamps and carousel media information. Media is cached to support the feed. Owners can select imported posts, edit their presentation and choose whether to display selected content in the restaurant's customer-facing Home feed. Published captions, images/thumbnails and post links can therefore be visible to customers without a staff login.",
    "Access tokens are stored encrypted server-side using AES-256-GCM, with expiry, refresh, authorization and synchronization information. Tokens are used to retrieve and refresh permitted profile/media information, not displayed in the public feed or returned as dashboard credentials. Integration provenance associates imported content with the authorizing account for later cleanup.",
  ] },
  { title: "Disconnect is not the same as deletion", paragraphs: [
    "Dashboard Disconnect unlinks the restaurant's current connection: it clears the stored token, current media cache and pending authorization states and stops that connection from synchronizing. It does not itself revoke permissions at Meta. Previously imported posts and integration-linked profile links can remain in saved feed settings, along with account identity/provenance used for privacy cleanup. Disconnect is not a promise to erase historical imports.",
    "Remove Tappass through Instagram's Apps and websites controls to revoke Meta permissions. When Meta delivers a valid signed deauthorization or data-deletion request, the platform removes matching account-associated tokens, cached media, imported posts, integration-linked profile links and affected pending authorizations, including matching historical imports across restaurants. Cleanup preserves unrelated accounts and manual content not sourced from that integration.",
    "Older requests do not erase data authorized again afterward. Instagram deletion does not delete restaurant member accounts, memberships or billing records and does not delete the original posts from Instagram.",
  ] },
  { title: "Cookies, operational information and storage", paragraphs: [
    "Session cookies and authentication information keep users signed in and help protect access. Operational logs, request metadata and device or push-notification identifiers, where used, support troubleshooting, security and notifications. Third-party Instagram links take users to Instagram; content served from third-party media URLs involves requests to those providers.",
    "Stored information supports the features above and applicable recordkeeping or operational needs. This notice does not specify a universal retention period. Deletion can leave minimal privacy-request receipts containing hashed account/request identifiers, request type, timestamps and a confirmation code; receipts do not store the raw signed payload, token or username. Membership, billing, consent, security and operational records may require separate assessment, and historical backups or provider-held records are not promised to disappear immediately.",
  ] },
  { title: "Questions and deletion requests", paragraphs: [
    "For restaurant-managed member information, contact the restaurant running your membership. For platform-managed Instagram integration data, or if you need help identifying the responsible restaurant, email matt@getslate.us. Explain the restaurant, the account or Instagram username concerned, and the information you want reviewed or deleted. Never send passwords, access tokens, payment card details or Instagram login codes.",
    "We may need to verify that you control the affected account before acting. A request does not itself cancel billing or a membership: ask the restaurant about cancellation separately. See the data deletion instructions for the available Instagram and member-data request paths and the records that can remain.",
  ] },
];

export const deletionSections: PrivacySection[] = [
  { title: "1. Restaurant member information", paragraphs: [
    "Contact the restaurant that operates your membership to request review or deletion of your member information. Include the restaurant name and an account identifier, such as the email or phone number used for signup. If you need help routing your request, email matt@getslate.us.",
    "The restaurant manages its member relationship and records. Deleting Instagram integration data does not delete a membership, and a deletion request does not itself cancel subscriptions or stop billing. Ask the restaurant about cancellation separately. Billing, transaction, benefit, consent or other operational records may require separate assessment rather than removal of every record.",
  ] },
  { title: "2. Dashboard Disconnect: local unlinking", paragraphs: [
    "An authenticated restaurant owner can use Socials → Instagram → Disconnect. This clears the current connection token, media cache and pending OAuth authorizations and stops synchronization for that connection.",
    "Disconnect does not revoke permissions at Meta and does not erase historical imported posts or saved integration-linked profile links. Account identity/provenance can remain for later cleanup. Manual content remains. Use Meta's removal/deletion controls or contact support when you want integration data removed, not just a connection stopped.",
  ] },
  { title: "3. Revoke access or request deletion through Instagram", paragraphs: [
    "Use Instagram's Apps and websites controls to find and remove Tappass. Use Meta/Instagram's available data-deletion option for the app if offered. The exact menu can vary. Revocation at Meta prevents further authorized access; platform cleanup occurs when a valid signed deauthorization or deletion request is delivered to our callback.",
    "Both valid Meta request types remove matching account-associated integration data: stored access tokens, cached media, imported posts (including historical imports across affected restaurants), integration-linked profile links and affected pending authorizations. Other Instagram accounts, unrelated manual content, memberships and billing records are not deleted. An older request does not cover a later new authorization.",
    "A successful Meta data-deletion callback returns a confirmation code and public status link. Open the exact link provided to see whether deletion completed. The status page does not expose an account ID or username. The callback URL itself is a machine-to-machine POST endpoint, not a form for customers to submit personal information.",
  ] },
  { title: "4. Request help by email", paragraphs: [
    "Email matt@getslate.us with the subject “Tappass Instagram data deletion” for integration data, or “Tenvo member data request” for help with member information. Include the restaurant/workspace name, your Instagram username if applicable, and what you want reviewed or deleted. For an existing Meta deletion request, you may include its confirmation code.",
    "Do not send secrets, passwords, access tokens, card details or authentication codes. Support may request verification of account ownership and coordinate with the restaurant for restaurant-managed records. Email requests require review; this page does not promise automatic processing or a fixed completion deadline.",
  ] },
  { title: "What may remain", paragraphs: [
    "Minimal Meta privacy-request receipts retain hashed account/request identifiers, request type, timestamps and a confirmation code to support confirmation, repeated-request handling and safeguards against restoring deleted data. They do not contain the raw request payload, access token or username.",
    "Other accounts, manual content not sourced from the removed integration, restaurant memberships and billing records are outside an Instagram-only deletion. Consent, transaction, security and operational records may need separate assessment. Backups and records held by Meta, payment providers or other service providers are not promised to be erased immediately by this application. No universal retention period is specified here.",
    "Removal here does not delete your original Instagram account or posts. You can contact support if a status link is unavailable or imported content still appears after a completed request.",
  ] },
];
