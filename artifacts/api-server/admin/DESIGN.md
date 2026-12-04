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

## Tenvo Service UI v2 (approved 3 Dec 2026, rolling out)

Source of truth: Figma "Tenvo — Dashboard Overhaul" (pages 03 Foundations, 04 Components, 05/06 Screens).
Code: `admin/src/ui2/` — `tokens.css` (all values, light and dark, scoped to `.tv`), `ui2.css`, and `index.tsx`
(Button, Badge, Chip, TempPill, Field, TextArea, BarRow, Card, PageHeader, StatTile, Money, NavItem, TabItem/TabBar,
Stepper, Segmented, VideoTile, EmptyState, DataTable, TopBar, BusinessMark). Wrap a screen in `<TvRoot>` to use them.
Live preview for platform admins: `/admin/?panel=design`.

Rules: Geist for all text; Geist Mono only for money (`<Money>`). Tenvo indigo is the one product colour for actions,
links, focus and the current page; a business's own colour appears only as its workspace mark and in customer previews.
Phone controls ≥ 44 px, desktop toolbars 32 px; content text ≥ 14 px. One video per bar.
Screens move to v2 one at a time (shell and navigation next); until then the legacy styles above still apply.

## v2 pages: shared pieces and ownership (Dec 2026)

Two sessions build v2 pages in parallel. To avoid building the same thing twice:

- **Shared pieces live in `src/ui2/index.tsx` and `ui2.css`.** Use `Message`, `BackLink`, `LoadingRows` and `errorText` instead of page-local versions, and add any new piece used on more than one page there. Additive only: don't change an existing component's props or class names.
- **Page sets and their files:**
  - Today, Bars, Members, Content: `ui2/BarsPage.tsx`, `ui2/ColdBeerToday.tsx`, `ui2/coldbeer-data.ts`, `ui2/bars.css` (Cold Beer session).
  - Settings, club and money pages (Business settings, Locations, Staff, Check-in, Attendance, Reports, Catalog, Club tiers, Payments, Square): `ui2/SettingsPages.tsx`, `ui2/ClubPages.tsx`, `ui2/ReportsCatalogPages.tsx`, `ui2/pages.css` (platform session).
- **`App.tsx`, `navigation.ts`, `ui2/Shell.tsx`, `ui2/shell.css`:** one-line panel swaps only. The bridge block in `shell.css` restyles pages not yet on v2; leave it alone.
- **Inside the shell**, old global element rules (bare `button`, `header`, `nav`, `input`) still apply. Give every v2 control a `tv-` class, and use `grid-template-columns: minmax(0, 1fr)` on page grids so phones don't scroll sideways.
- **Replit:** one publish at a time. Check the Republish panel isn't already publishing.
