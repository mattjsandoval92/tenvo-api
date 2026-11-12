# Tenvo owner workspace UI

The published `/admin/` and the registered `/tenvo-dashboard/` preview render
`admin/src/App.tsx`. Do not restyle the unused legacy dashboard application.

## Shared visual language

- Interface: **Instrument Sans**, with system sans-serif fallback.
- Money, metrics, dates, identifiers: **DM Mono**, tabular numerals.
- Preserve the Tenvo wordmark and Hospitality Workspace palette: navy navigation,
  warm cream surfaces, restrained terracotta primary actions and botanical status
  accents. Both light and dark semantic tokens live in `src/styles/theme.css`.
- Reusable shadcn/ui-pattern components live in `src/components/ui`. Button uses
  CVA/Radix Slot; Sheet uses Radix Dialog for modal keyboard behavior. Components
  consume the same theme tokens rather than a competing palette.
- Payments use distinct paid/pending/failed/refund badges and text; color is
  never the only status cue. Unknown financial values must remain unknown.

## Interaction and layout

- Group navigation by task: daily service, members/revenue, guest engagement,
  and setup. Keep existing role and operating-mode restrictions intact.
- Retain `?panel=square`, `?panel=payments`, and navigation history behavior.
- Payments switches from a desktop table to compact records on tablet/phone.
  Details use a focus-trapped Sheet with Escape/close and explicit focus return.
- Label inputs, preserve keyboard-visible focus, maintain touch targets and
  respect reduced motion. Use shared loading, error, empty and retry states.
- Tenant switching must remount sensitive panels and clear stale results.
- Do not change the independent staff PWA workflows when improving owner UI.

## Financial display boundaries

Payment actions are read-only. All data comes from the tenant-scoped owner API,
never from client-supplied account IDs or invented sample payments. Display
currencies separately and use Stripe minor-unit rules, including zero/three
decimal currencies and ISK/UGX exceptions.

See `src/server/services/owner-payments.md` (relative to the API package) for
provider scope, date/accounting semantics, incomplete refund allocation and
read-permission dependencies.
