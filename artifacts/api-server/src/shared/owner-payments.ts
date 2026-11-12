/** Read-only owner API contract. All amounts use the currency's Stripe minor unit. */
export type PaymentStatus = "paid" | "pending" | "failed" | "refunded" | "partially_refunded" | "draft" | "void";
export type MembershipPayment = {
  id: string;
  number: string | null;
  createdAt: string;
  paidAt: string | null;
  member: { id: string; name: string };
  membershipId: string;
  planName: string;
  subscriptionId: string;
  currency: string;
  amountDue: number;
  amountPaid: number;
  amountRemaining: number;
  amountRefunded: number | null;
  status: PaymentStatus;
  collectionStatus: "paid" | "pending" | "failed" | "draft" | "void";
  stripeStatus: string;
  attempted: boolean;
  attemptCount: number;
  receiptUrl: string | null;
  invoiceUrl: string | null;
  dashboardUrl: string;
};
export type PaymentTotals = {
  currency: string;
  paid: number;
  pending: number;
  failed: number;
  refunded: number | null;
  netCollected: number | null;
  count: number;
};
export type OwnerPaymentsResponse = {
  mode: "live" | "sandbox";
  source: "stripe";
  availability: "ready" | "not_linked" | "no_memberships";
  from: string;
  to: string;
  status: PaymentStatus | "all";
  fetchedAt: string;
  payments: MembershipPayment[];
  totals: PaymentTotals[];
  warnings: string[];
};
