export type MemberSubscription = {
  id: string;
  tier: string;
  status: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
};

// Read-only display policy. Neither a checkout redirect nor a cancellation
// response can grant access: only the refreshed membership snapshot can.
export function subscriptionDisplay(
  membership: MemberSubscription | null | undefined,
  now = Date.now(),
) {
  const end = membership ? Date.parse(membership.currentPeriodEnd) : NaN;
  const validEnd = Number.isFinite(end);
  const active = membership?.status === "active" && validEnd && end > now;
  const terminal = membership?.status === "canceled" || membership?.status === "expired";
  const scheduled = !!membership?.cancelAtPeriodEnd && !terminal;
  return {
    active,
    scheduled,
    canCancel: active && !scheduled,
    paidThrough: validEnd ? new Date(end).toISOString() : null,
  };
}