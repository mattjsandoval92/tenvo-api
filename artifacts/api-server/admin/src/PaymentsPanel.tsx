import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleDollarSign, ExternalLink, FileText, Link2Off, RefreshCw, Receipt, Users } from "lucide-react";
import { api } from "./api";
import type { MembershipPayment, OwnerPaymentsResponse, PaymentStatus, PaymentTotals } from "../../src/shared/owner-payments";
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, Input, Label, NativeSelect, Sheet, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, type BadgeTone } from "./components/ui";
import { formatMinor, safeUrl, utcDate, utcDateTime } from "./payments-format";
import { PAYMENT_DATE, PAYMENT_STATUSES, paymentQuery, readPaymentFilters, restorePaymentFilters, savePaymentFilters, type PaymentFilters as Filters } from "./payment-filters";
import "./PaymentsPanel.css";

type StatusFilter = PaymentStatus | "all";

const STATUS: Record<PaymentStatus, { label: string; tone: BadgeTone }> = {
  paid: { label: "Paid", tone: "sage" },
  pending: { label: "Pending", tone: "ochre" },
  failed: { label: "Failed", tone: "terracotta" },
  refunded: { label: "Refunded", tone: "plum" },
  partially_refunded: { label: "Partially refunded", tone: "plum" },
  draft: { label: "Draft", tone: "neutral" },
  void: { label: "Void", tone: "outline" },
};
// Collection state is independent of refunds (e.g. a partially paid invoice that was later refunded).
const COLLECTION_LABEL: Record<MembershipPayment["collectionStatus"], string> = { paid: "Collected", pending: "Awaiting payment", failed: "Payment failed", draft: "Draft", void: "Void" };
const COLLECTION_TONE: Record<MembershipPayment["collectionStatus"], BadgeTone> = { paid: "sage", pending: "ochre", failed: "terracotta", draft: "neutral", void: "outline" };
export function PaymentsPanel({ scopeKey }: { scopeKey: string }) {
  // null = first load, let the server choose its default (last 30 UTC days).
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
          throw new Error("The payment response did not match your selected filters. Your selection was kept; try again.");
        }
        setData(res);
        setHasLoaded(true);
        if (filters) savePaymentFilters(scopeKey, filters);
        // Only the initial request may initialize defaults. Applying/refreshing
        // must never replace the owner's selection with server defaults.
        if (!filters) {
          const initial = { from: res.from, to: res.to, status: res.status };
          applied.current = initial;
          setDraft(initial);
        }
      })
      .catch((cause: Error) => { if (id === seq.current) setError(cause.message || "Payments could not be loaded."); })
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

  return (
    <div className="payments-panel" aria-busy={loading}>
      <Card className="payments-filters-card">
        <CardHeader>
          <div>
            <p className="eyebrow payments-eyebrow">MEMBERSHIP INVOICES · READ ONLY</p>
            <CardTitle>Payments snapshot</CardTitle>
            <CardDescription>
              Membership invoices <b>created</b> between the selected dates (inclusive, UTC), with their current Stripe status.
              This is a financial snapshot of that invoice period, not a cash-flow or refund-date ledger: a refund issued today on an invoice from last month is counted under last month.
            </CardDescription>
          </div>
          <div className="payments-head-meta">
            {data && <Badge tone={data.mode === "live" ? "sage" : "ochre"} data-testid="badge-payments-mode">{data.mode === "live" ? "Live Stripe" : "Sandbox Stripe"}</Badge>}
            <Button variant="outline" size="sm" onClick={refresh} disabled={loading} data-testid="button-payments-refresh">
              <RefreshCw size={14} className={loading ? "payments-spin" : undefined} aria-hidden="true" />Refresh
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form className="payments-filters" onSubmit={submit} noValidate>
            <Label>From (UTC)<Input name="from" type="date" value={draft.from} max={draft.to || undefined} onChange={(e) => { const from = e.currentTarget.value; setDraft(previous => ({ ...previous, from })); }} aria-invalid={rangeInvalid && !!draft.from} disabled={filtersLocked || loading} data-testid="input-payments-from" /></Label>
            <Label>To (UTC)<Input name="to" type="date" value={draft.to} min={draft.from || undefined} onChange={(e) => { const to = e.currentTarget.value; setDraft(previous => ({ ...previous, to })); }} aria-invalid={rangeInvalid && !!draft.to} disabled={filtersLocked || loading} data-testid="input-payments-to" /></Label>
            <Label>Status
              <NativeSelect name="status" value={draft.status} onChange={(e) => { const status = e.currentTarget.value as StatusFilter; setDraft(previous => ({ ...previous, status })); }} disabled={filtersLocked || loading} data-testid="select-payments-status">
                {PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{s === "all" ? "All statuses" : STATUS[s].label}</option>)}
              </NativeSelect>
            </Label>
            <Button type="submit" disabled={loading || rangeInvalid} data-testid="button-payments-apply">Apply filters</Button>
          </form>
          {filtersLocked && !loading && error && <p className="payments-fetched">Filters become available after the first successful load. Use Try again below.</p>}
          {draft.from && draft.to && draft.from > draft.to && <p className="payments-field-error" role="alert">The start date must be on or before the end date.</p>}
          {data && <p className="payments-fetched">Showing <span className="ui-mono">{data.from}</span> to <span className="ui-mono">{data.to}</span> UTC · fetched <span className="ui-mono">{utcDateTime(data.fetchedAt)}</span></p>}
        </CardContent>
      </Card>

      {error ? (
        <Alert tone="error" title="Payments could not be loaded" data-testid="status-payments-error">
          <p>{error}</p>
          <Button variant="outline" size="sm" className="payments-retry" onClick={refresh}>Try again</Button>
        </Alert>
      ) : loading || !data ? <PaymentsSkeleton /> : <PaymentsBody data={data} onSelect={setSelected} />}

      <Sheet
        open={!!selected}
        onOpenChange={(open) => { if (!open) setSelected(null); }}
        title={selected ? selected.number ?? "Draft invoice" : ""}
        description={selected ? `${selected.member.name} · ${selected.planName}` : undefined}
        footer={selected ? <PaymentLinks payment={selected} /> : undefined}
      >
        {selected && <PaymentDetail payment={selected} />}
      </Sheet>
    </div>
  );
}

function PaymentsBody({ data, onSelect }: { data: OwnerPaymentsResponse; onSelect: (p: MembershipPayment) => void }) {
  if (data.availability === "not_linked") {
    return <Card><CardContent><EmptyState icon={<Link2Off size={22} />} title="Stripe is not linked for this workspace">
      <p>No Stripe account is mapped to this tenant, so membership invoices can't be shown. Contact your Tenvo administrator to verify the tenant's Stripe mapping.</p>
    </EmptyState></CardContent></Card>;
  }
  if (data.availability === "no_memberships") {
    return <>
      {data.warnings.length > 0 && <Alert tone="warning" title="Membership mappings need review"><ul className="payments-warnings">{data.warnings.map(w => <li key={w}>{w}</li>)}</ul></Alert>}
      <Card><CardContent><EmptyState icon={<Users size={22} />} title="No mapped Stripe memberships">
        <p>A Stripe merchant is mapped, but no membership records can be safely matched to its subscriptions. Existing records and billing were not changed.</p>
      </EmptyState></CardContent></Card>
    </>;
  }
  return (
    <>
      {data.warnings.length > 0 && (
        <Alert tone="warning" title={data.warnings.length === 1 ? "One note about this data" : `${data.warnings.length} notes about this data`} data-testid="status-payments-warnings">
          <ul className="payments-warnings">{data.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </Alert>
      )}
      {data.totals.length > 0 && (
        <section aria-label="Totals by currency" className="payments-totals">
          {data.totals.map((t) => <TotalsCard key={t.currency} totals={t} />)}
        </section>
      )}
      <Card>
        <CardHeader>
          <div><CardTitle>Invoices</CardTitle><CardDescription><span className="ui-mono">{data.payments.length}</span> {data.payments.length === 1 ? "invoice" : "invoices"} matching filters. Amounts shown in each invoice's currency.</CardDescription></div>
        </CardHeader>
        <CardContent>
          {data.payments.length === 0 ? (
            <EmptyState icon={<Receipt size={22} />} title="No invoices in this period">
              <p>No membership invoices were created between <span className="ui-mono">{data.from}</span> and <span className="ui-mono">{data.to}</span> UTC{data.status !== "all" ? ` with status "${STATUS[data.status].label}"` : ""}. Try widening the dates or choosing All statuses.</p>
            </EmptyState>
          ) : (
            <>
            <ul className="payments-cards" aria-label="Membership invoices">
              {data.payments.map((p) => (
                <li key={p.id} className="payments-card" data-testid={`card-payment-${p.id}`}>
                  <button type="button" className="payments-card-btn" onClick={() => onSelect(p)} aria-label={`View details for invoice ${p.number ?? p.id}, ${p.member.name}`}>
                    <span className="payments-card-top"><span className="payments-member">{p.member.name}</span><Badge tone={STATUS[p.status]?.tone ?? "neutral"}>{STATUS[p.status]?.label ?? p.status}</Badge></span>
                    <span className="payments-card-sub">{p.planName}</span>
                    <span className="payments-card-meta ui-mono">{utcDate(p.createdAt)} · {p.number ?? "Draft"}</span>
                    <span className="payments-card-amounts">
                      <span><small>Due</small><b className="ui-mono">{formatMinor(p.amountDue, p.currency)}</b></span>
                      <span><small>Paid</small><b className="ui-mono">{formatMinor(p.amountPaid, p.currency)}</b></span>
                      <span><small>Refunded</small><b className={p.amountRefunded === null ? "payments-unknown" : "ui-mono"}>{formatMinor(p.amountRefunded, p.currency)}</b></span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="payments-table">
            <Table label="Membership invoices">
              <TableHeader><TableRow>
                <TableHead>Created (UTC)</TableHead><TableHead>Invoice</TableHead><TableHead>Member</TableHead><TableHead>Plan</TableHead><TableHead>Status</TableHead>
                <TableHead numeric>Due</TableHead><TableHead numeric>Paid</TableHead><TableHead numeric>Refunded</TableHead><TableHead><span className="sr-only">Details</span></TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.payments.map((p) => (
                  <TableRow key={p.id} data-testid={`row-payment-${p.id}`}>
                    <TableCell mono>{utcDate(p.createdAt)}</TableCell>
                    <TableCell mono>{p.number ?? <span className="payments-dim">Draft</span>}</TableCell>
                    <TableCell className="payments-member">{p.member.name}</TableCell>
                    <TableCell className="payments-plan">{p.planName}</TableCell>
                    <TableCell><Badge tone={STATUS[p.status]?.tone ?? "neutral"}>{STATUS[p.status]?.label ?? p.status}</Badge></TableCell>
                    <TableCell numeric>{formatMinor(p.amountDue, p.currency)} <span className="payments-cur">{p.currency.toUpperCase()}</span></TableCell>
                    <TableCell numeric>{formatMinor(p.amountPaid, p.currency)}</TableCell>
                    <TableCell numeric className={p.amountRefunded === null ? "payments-dim" : undefined}>{formatMinor(p.amountRefunded, p.currency)}</TableCell>
                    <TableCell><Button variant="ghost" size="sm" onClick={() => onSelect(p)} aria-label={`View details for invoice ${p.number ?? p.id}`} data-testid={`button-payment-detail-${p.id}`}>Details</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            </div>
            </>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function TotalsCard({ totals: t }: { totals: PaymentTotals }) {
  const cur = t.currency.toUpperCase();
  return (
    <Card className="payments-total" data-testid={`card-payments-totals-${t.currency}`}>
      <div className="payments-total-head"><Badge tone="navy">{cur}</Badge><span><span className="ui-mono">{t.count}</span> invoices</span></div>
      <dl className="payments-metrics">
        <div className="payments-metric-lead"><dt>Gross paid</dt><dd className="ui-mono">{formatMinor(t.paid, t.currency)}</dd><small>Stripe invoice settlements, not bank payouts</small></div>
        <div className="payments-metric-pending"><dt><Badge tone="ochre">Pending</Badge></dt><dd className="ui-mono">{formatMinor(t.pending, t.currency)}</dd><small>Open, not yet collected</small></div>
        <div className="payments-metric-failed"><dt><Badge tone="terracotta">Failed</Badge></dt><dd className="ui-mono">{formatMinor(t.failed, t.currency)}</dd><small>Failed attempt or uncollectible invoice</small></div>
        <div><dt>Refunds</dt><dd className={t.refunded === null ? "payments-unknown" : "ui-mono"}>{formatMinor(t.refunded, t.currency)}</dd>{t.refunded === null && <small>Refund data unavailable for some invoices</small>}</div>
        <div><dt>Net collected</dt><dd className={t.netCollected === null ? "payments-unknown" : "ui-mono"}>{formatMinor(t.netCollected, t.currency)}</dd>{t.netCollected === null && <small>Unknown while refunds are unknown</small>}</div>
      </dl>
    </Card>
  );
}

function PaymentDetail({ payment: p }: { payment: MembershipPayment }) {
  const rows: Array<[string, ReactNode]> = [
    ["Status", <Badge tone={STATUS[p.status]?.tone ?? "neutral"}>{STATUS[p.status]?.label ?? p.status}</Badge>],
    ["Collection", <Badge tone={COLLECTION_TONE[p.collectionStatus] ?? "neutral"}>{COLLECTION_LABEL[p.collectionStatus] ?? p.collectionStatus}</Badge>],
    ["Stripe status", <span className="ui-mono">{p.stripeStatus}</span>],
    ["Created", <span className="ui-mono">{utcDateTime(p.createdAt)}</span>],
    ["Paid", p.paidAt ? <span className="ui-mono">{utcDateTime(p.paidAt)}</span> : <span className="payments-dim">Not paid</span>],
    ["Currency", <span className="ui-mono">{p.currency.toUpperCase()}</span>],
    ["Amount due", <span className="ui-mono">{formatMinor(p.amountDue, p.currency)}</span>],
    ["Amount paid", <span className="ui-mono">{formatMinor(p.amountPaid, p.currency)}</span>],
    ["Amount remaining", <span className="ui-mono">{formatMinor(p.amountRemaining, p.currency)}</span>],
    ["Amount refunded", p.amountRefunded === null ? <span className="payments-unknown">Unknown</span> : <span className="ui-mono">{formatMinor(p.amountRefunded, p.currency)}</span>],
    ["Payment attempts", p.attempted ? <span className="ui-mono">{p.attemptCount}</span> : <span className="payments-dim">Not attempted</span>],
    ["Member", p.member.name],
    ["Member ID", <span className="ui-mono">{p.member.id}</span>],
    ["Plan", p.planName],
    ["Membership ID", <span className="ui-mono">{p.membershipId}</span>],
    ["Subscription ID", <span className="ui-mono">{p.subscriptionId}</span>],
    ["Invoice ID", <span className="ui-mono">{p.id}</span>],
  ];
  return <dl className="payments-detail">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

function PaymentLinks({ payment: p }: { payment: MembershipPayment }) {
  const links = [
    { label: "Open in Stripe", url: safeUrl(p.dashboardUrl), icon: CircleDollarSign },
    { label: "Hosted invoice", url: safeUrl(p.invoiceUrl), icon: FileText },
    { label: "Receipt", url: safeUrl(p.receiptUrl), icon: Receipt },
  ].filter((l) => l.url);
  if (!links.length) return <small className="muted">No Stripe links available for this invoice.</small>;
  return <>{links.map(({ label, url, icon: Icon }) => (
    <a key={label} className="ui-btn ui-btn--outline ui-btn--sm" href={url!} target="_blank" rel="noopener noreferrer">
      <Icon size={14} aria-hidden="true" />{label}<ExternalLink size={12} aria-hidden="true" /><span className="sr-only">(opens in new tab)</span>
    </a>
  ))}</>;
}

function PaymentsSkeleton() {
  return (
    <div className="payments-skeleton" role="status" aria-label="Loading payments">
      <div className="payments-totals">
        {[0, 1].map((i) => <Card key={i} className="payments-total"><Skeleton style={{ width: 70 }} /><Skeleton style={{ width: "60%", height: 28, marginTop: 18 }} /><Skeleton style={{ width: "80%", marginTop: 14 }} /></Card>)}
      </div>
      <Card><CardContent>{[0, 1, 2, 3, 4].map((i) => <div key={i} className="payments-skel-row"><Skeleton style={{ width: 90 }} /><Skeleton style={{ flex: 1 }} /><Skeleton style={{ width: 70 }} /><Skeleton style={{ width: 80 }} /></div>)}</CardContent></Card>
    </div>
  );
}
