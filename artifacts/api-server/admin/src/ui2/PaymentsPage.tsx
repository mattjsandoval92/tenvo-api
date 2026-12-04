/* v2 Payments: read-only membership invoices from Stripe. Loading, filters and their saved state work
   exactly as the old PaymentsPanel (same helpers, same test IDs); the screen moves to v2 and an invoice
   opens as its own page. Money is the only thing set in mono. */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleDollarSign, ExternalLink, FileText, Link2Off, Receipt, RefreshCw, Users } from "lucide-react";
import { api } from "../api";
import type { MembershipPayment, OwnerPaymentsResponse, PaymentStatus, PaymentTotals } from "../../../src/shared/owner-payments";
import { formatMinor, safeUrl, utcDate, utcDateTime } from "../payments-format";
import { PAYMENT_DATE, PAYMENT_STATUSES, paymentQuery, readPaymentFilters, restorePaymentFilters, savePaymentFilters, type PaymentFilters as Filters } from "../payment-filters";
import { Badge, BackLink, Button, Card, DataTable, EmptyState, Field, LoadingRows, Message, type BadgeTone, type Column, Select } from "./index";
import "./pages.css";

type StatusFilter = PaymentStatus | "all";
const STATUS: Record<PaymentStatus, { label: string; tone: BadgeTone }> = {
  paid: { label: "Paid", tone: "success" },
  pending: { label: "Pending", tone: "warning" },
  failed: { label: "Failed", tone: "danger" },
  refunded: { label: "Refunded", tone: "info" },
  partially_refunded: { label: "Partly refunded", tone: "info" },
  draft: { label: "Draft", tone: "neutral" },
  void: { label: "Void", tone: "neutral" },
};
// Collection state is separate from refunds (a partly paid invoice can later be refunded).
const COLLECTION: Record<MembershipPayment["collectionStatus"], { label: string; tone: BadgeTone }> = {
  paid: { label: "Collected", tone: "success" }, pending: { label: "Awaiting payment", tone: "warning" }, failed: { label: "Payment failed", tone: "danger" },
  draft: { label: "Draft", tone: "neutral" }, void: { label: "Void", tone: "neutral" },
};
const statusBadge = (s: PaymentStatus) => <Badge tone={STATUS[s]?.tone ?? "neutral"}>{STATUS[s]?.label ?? s}</Badge>;
/** Money in mono; an unknown amount says so in words. */
const Amount = ({ value, currency, large }: { value: number | null; currency: string; large?: boolean }) =>
  value === null ? <span className="tv-pg-unknown">Unknown</span> : <span className={large ? "tv-money-l" : "tv-money"}>{formatMinor(value, currency)}</span>;
const niceDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function PaymentsPage({ scopeKey }: { scopeKey: string }) {
  // null = first load: the server picks its default (last 30 UTC days).
  const [restored] = useState(() => restorePaymentFilters(scopeKey));
  const applied = useRef<Filters | null>(restored);
  const [draft, setDraft] = useState<Filters>(restored ?? { from: "", to: "", status: "all" });
  const [data, setData] = useState<OwnerPaymentsResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [selected, setSelected] = useState<MembershipPayment | null>(null);
  const seq = useRef(0);

  const load = useCallback((filters: Filters | null) => {
    applied.current = filters;
    const id = ++seq.current;
    setLoading(true); setError(""); setData(null); setSelected(null);
    api<OwnerPaymentsResponse>(paymentQuery(filters))
      .then((res) => {
        if (id !== seq.current) return;
        if (filters && (res.from !== filters.from || res.to !== filters.to || res.status !== filters.status)) {
          throw new Error("The payment response didn't match your filters. Your selection was kept; try again.");
        }
        setData(res);
        setHasLoaded(true);
        if (filters) savePaymentFilters(scopeKey, filters);
        // Only the first request may set defaults; applying or refreshing never replaces the owner's choice.
        if (!filters) {
          const initial = { from: res.from, to: res.to, status: res.status };
          applied.current = initial;
          setDraft(initial);
        }
      })
      .catch((cause: Error) => { if (id === seq.current) setError(cause.message || "Payments couldn't be loaded."); })
      .finally(() => { if (id === seq.current) setLoading(false); });
  }, [scopeKey]);
  useEffect(() => { load(restored); return () => { seq.current++; }; }, [load, restored]);

  const filtersLocked = !hasLoaded;
  const rangeInvalid = !PAYMENT_DATE.test(draft.from) || !PAYMENT_DATE.test(draft.to) || draft.from > draft.to;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const filters = readPaymentFilters(new FormData(event.currentTarget));
    if (!filters) return;
    setDraft(filters);
    load(filters);
  };
  const refresh = () => load(applied.current);

  if (selected) return <PaymentDetail payment={selected} onBack={() => setSelected(null)} />;

  return <div className="tv-pg tv-pg--wide" aria-busy={loading}>
    <form className="tv-pg-toolbar" onSubmit={submit} noValidate>
      <Field label="From (UTC)" name="from" type="date" value={draft.from} max={draft.to || undefined} onChange={(e) => { const from = e.currentTarget.value; setDraft((p) => ({ ...p, from })); }} aria-invalid={rangeInvalid && !!draft.from} disabled={filtersLocked || loading} data-testid="input-payments-from" />
      <Field label="To (UTC)" name="to" type="date" value={draft.to} min={draft.from || undefined} onChange={(e) => { const to = e.currentTarget.value; setDraft((p) => ({ ...p, to })); }} aria-invalid={rangeInvalid && !!draft.to} disabled={filtersLocked || loading} data-testid="input-payments-to" />
      <Select label="Status" name="status" value={draft.status} onChange={(e) => { const status = e.currentTarget.value as StatusFilter; setDraft((p) => ({ ...p, status })); }} disabled={filtersLocked || loading} data-testid="select-payments-status">
        {PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{s === "all" ? "All statuses" : STATUS[s].label}</option>)}
      </Select>
      <Button type="submit" variant="primary" disabled={loading || rangeInvalid} data-testid="button-payments-apply">Apply</Button>
      <Button icon={<RefreshCw size={16} aria-hidden />} onClick={refresh} disabled={loading} data-testid="button-payments-refresh">Refresh</Button>
      {data && <span className="tv-pg-toolbar__end"><Badge tone={data.mode === "live" ? "success" : "warning"}><span data-testid="badge-payments-mode">{data.mode === "live" ? "Live Stripe" : "Stripe sandbox"}</span></Badge></span>}
    </form>
    {draft.from && draft.to && draft.from > draft.to && <Message>The start date has to be on or before the end date.</Message>}
    {filtersLocked && !loading && error && <p className="tv-pg-note">Filters work after the first successful load. Use Try again below.</p>}
    <p className="tv-pg-note">Invoices <strong>created</strong> in these dates (UTC), with their status in Stripe today. A refund made today on last month's invoice counts under last month.{data && <> Updated {utcDateTime(data.fetchedAt)}.</>}</p>

    {error ? <div className="tv-pg-errorbox" data-testid="status-payments-error"><Message>Payments couldn't be loaded. {error}</Message><Button size="sm" onClick={refresh}>Try again</Button></div>
      : loading || !data ? <LoadingRows label="Loading payments" rows={4} />
      : <PaymentsBody data={data} onSelect={setSelected} />}
  </div>;
}

function Notes({ warnings, testid }: { warnings: string[]; testid?: string }) {
  if (!warnings.length) return null;
  return <div className="tv-pg-callout" role="status" data-testid={testid}>
    <strong>{warnings.length === 1 ? "One note about this data" : `${warnings.length} notes about this data`}</strong>
    <ul>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
  </div>;
}

function PaymentsBody({ data, onSelect }: { data: OwnerPaymentsResponse; onSelect: (p: MembershipPayment) => void }) {
  if (data.availability === "not_linked") {
    return <Card><EmptyState icon={<Link2Off size={28} aria-hidden />} title="Stripe isn't linked to this business" body="No Stripe account is linked here, so there are no invoices to show. Ask Tenvo to check this business's Stripe link." /></Card>;
  }
  if (data.availability === "no_memberships") {
    return <><Notes warnings={data.warnings} /><Card><EmptyState icon={<Users size={28} aria-hidden />} title="No memberships matched in Stripe" body="Stripe is linked, but none of its subscriptions could be safely matched to memberships here. Nothing was changed." /></Card></>;
  }
  const columns: Column<MembershipPayment>[] = [
    { key: "date", label: "Created", render: (p) => niceDate(p.createdAt) },
    { key: "member", label: "Member", primary: true, render: (p) => <span data-testid={`row-payment-${p.id}`}>{p.member.name}</span> },
    { key: "plan", label: "Plan", render: (p) => <span className="tv-pg-clip">{p.planName}</span> },
    { key: "status", label: "Status", render: (p) => statusBadge(p.status) },
    { key: "due", label: "Due", numeric: true, render: (p) => <Amount value={p.amountDue} currency={p.currency} /> },
    { key: "paid", label: "Paid", numeric: true, render: (p) => <Amount value={p.amountPaid} currency={p.currency} /> },
    { key: "refunded", label: "Refunded", numeric: true, render: (p) => <Amount value={p.amountRefunded} currency={p.currency} /> },
  ];
  return <>
    <Notes warnings={data.warnings} testid="status-payments-warnings" />
    {data.totals.length > 0 && <section aria-label="Totals by currency" className="tv-pg-totals">{data.totals.map((t) => <Totals key={t.currency} totals={t} />)}</section>}
    <Card title={`${data.payments.length} ${data.payments.length === 1 ? "invoice" : "invoices"}`}>
      {data.payments.length === 0
        ? <EmptyState icon={<Receipt size={28} aria-hidden />} title="No invoices in these dates" body={`No membership invoices were created from ${data.from} to ${data.to}${data.status !== "all" ? ` with status "${STATUS[data.status].label}"` : ""}. Try wider dates or All statuses.`} />
        : <>
          <div className="tv-pg-table tv-pg-desktop"><DataTable columns={columns} rows={data.payments} rowKey={(p) => p.id} onRowClick={onSelect} /></div>
          <ul className="tv-pg-list tv-pg-phone" aria-label="Membership invoices">{data.payments.map((p) => <li key={p.id} data-testid={`card-payment-${p.id}`}>
            <button type="button" className="tv-pg-item" onClick={() => onSelect(p)} aria-label={`Invoice ${p.number ?? p.id}, ${p.member.name}`} data-testid={`button-payment-detail-${p.id}`}>
              <span className="tv-pg-item__main"><strong>{p.member.name}</strong><span>{p.planName} · {niceDate(p.createdAt)}</span></span>
              <span className="tv-pg-item__meta"><Amount value={p.amountDue} currency={p.currency} /></span>
              <span className="tv-pg-item__end">{statusBadge(p.status)}</span>
            </button>
          </li>)}</ul>
        </>}
    </Card>
  </>;
}

function Totals({ totals: t }: { totals: PaymentTotals }) {
  return <Card className="tv-pg-total" title={<>{t.currency.toUpperCase()} <span className="tv-pg-note">· {t.count} {t.count === 1 ? "invoice" : "invoices"}</span></>}>
    <div data-testid={`card-payments-totals-${t.currency}`} className="tv-pg-total__body">
      <div className="tv-pg-total__lead"><span>Paid</span><Amount value={t.paid} currency={t.currency} large /><small>What members paid on these invoices, not bank payouts.</small></div>
      <dl className="tv-pg-dl tv-pg-dl--flush">
        <div><dt>Pending</dt><dd><Amount value={t.pending} currency={t.currency} /></dd></div>
        <div><dt>Failed</dt><dd><Amount value={t.failed} currency={t.currency} /></dd></div>
        <div><dt>Refunded</dt><dd><Amount value={t.refunded} currency={t.currency} /></dd></div>
        <div><dt>Net collected</dt><dd><Amount value={t.netCollected} currency={t.currency} /></dd></div>
      </dl>
      {(t.refunded === null || t.netCollected === null) && <p className="tv-pg-note">Some refund data isn't available, so refunds and net collected are unknown.</p>}
    </div>
  </Card>;
}

function PaymentDetail({ payment: p, onBack }: { payment: MembershipPayment; onBack: () => void }) {
  const rows: Array<[string, ReactNode]> = [
    ["Collection", <Badge tone={COLLECTION[p.collectionStatus]?.tone ?? "neutral"}>{COLLECTION[p.collectionStatus]?.label ?? p.collectionStatus}</Badge>],
    ["Created", utcDateTime(p.createdAt)],
    ["Paid", p.paidAt ? utcDateTime(p.paidAt) : "Not paid"],
    ["Amount due", <Amount value={p.amountDue} currency={p.currency} />],
    ["Amount paid", <Amount value={p.amountPaid} currency={p.currency} />],
    ["Still owed", <Amount value={p.amountRemaining} currency={p.currency} />],
    ["Refunded", <Amount value={p.amountRefunded} currency={p.currency} />],
    ["Payment attempts", p.attempted ? String(p.attemptCount) : "Not attempted"],
    ["Plan", p.planName],
    ["Stripe status", p.stripeStatus],
  ];
  const ids: Array<[string, string]> = [["Invoice", p.id], ["Subscription", p.subscriptionId], ["Membership", p.membershipId], ["Member", p.member.id]];
  const links = [
    { label: "Open in Stripe", url: safeUrl(p.dashboardUrl), icon: CircleDollarSign },
    { label: "Hosted invoice", url: safeUrl(p.invoiceUrl), icon: FileText },
    { label: "Receipt", url: safeUrl(p.receiptUrl), icon: Receipt },
  ].filter((l) => l.url);
  return <div className="tv-pg">
    <BackLink label="Payments" onClick={onBack} />
    <div className="tv-pg-head"><div><h2>{p.member.name}</h2><p className="tv-pg-sub">Invoice {p.number ?? "draft"} · {utcDate(p.createdAt)}</p></div>{statusBadge(p.status)}</div>
    <Card title="Invoice"><dl className="tv-pg-rows">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></Card>
    <Card title="References"><dl className="tv-pg-rows">{ids.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="tv-pg-id">{v}</dd></div>)}</dl></Card>
    <div className="tv-pg-actions">{links.length ? links.map(({ label, url, icon: Icon }) => <a key={label} className="tv-btn tv-btn--secondary tv-btn--md tv-pg-linkbtn" href={url!} target="_blank" rel="noopener noreferrer"><Icon size={16} aria-hidden />{label}<ExternalLink size={14} aria-hidden /><span className="tv-pg-sr">(opens in a new tab)</span></a>) : <p className="tv-pg-note">No Stripe links for this invoice.</p>}</div>
  </div>;
}
