import { describe, expect, it } from "vitest";
import { subscriptionDisplay, type MemberSubscription } from "../admin/src/member-subscription";

const now = Date.parse("2030-01-01T00:00:00.000Z");
const membership: MemberSubscription = {
  id: "synthetic-membership",
  tier: "Burger Club",
  status: "active",
  currentPeriodEnd: "2030-02-01T12:00:00.000Z",
  cancelAtPeriodEnd: true,
};

describe("authoritative member subscription display", () => {
  it.each(["reload", "sign-in", "checkout return"])("restores scheduled paid coverage after %s", () => {
    const restored = JSON.parse(JSON.stringify(membership));
    expect(subscriptionDisplay(restored, now)).toEqual({
      active: true, scheduled: true, canCancel: false,
      paidThrough: "2030-02-01T12:00:00.000Z",
    });
    expect(restored.status).toBe("active");
  });
  it.each(["canceled", "expired"])("never reactivates %s even with a stale cancellation flag", (status) => {
    expect(subscriptionDisplay({ ...membership, status }, now)).toMatchObject({
      active: false, scheduled: false, canCancel: false,
    });
  });
  it("does not promise access for past-due membership", () => {
    expect(subscriptionDisplay({ ...membership, status: "past_due" }, now)).toMatchObject({
      active: false, scheduled: true, canCancel: false,
    });
  });
  it("does not extend access beyond the authoritative period", () => {
    expect(subscriptionDisplay(membership, Date.parse(membership.currentPeriodEnd))).toMatchObject({ active: false, canCancel: false });
  });
  it("allows cancellation only for confirmed active, unscheduled coverage", () => {
    expect(subscriptionDisplay({ ...membership, cancelAtPeriodEnd: false }, now)).toMatchObject({ active: true, scheduled: false, canCancel: true });
    expect(subscriptionDisplay(null, now).canCancel).toBe(false);
    expect(subscriptionDisplay(undefined, now).canCancel).toBe(false);
  });
  it("retains the scheduled flag without inventing a missing paid-through date", () => {
    expect(subscriptionDisplay({ ...membership, currentPeriodEnd: "" }, now)).toEqual({
      active: false, scheduled: true, canCancel: false, paidThrough: null,
    });
  });
});