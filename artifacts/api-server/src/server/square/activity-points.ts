type LoyaltyEvent = Record<string, any>;

const whole = (value: unknown): number | null =>
  Number.isSafeInteger(value) ? Number(value) : null;

/**
 * Signed change to the member's balance for one Square loyalty event.
 *
 * Square reports most amounts unsigned, so the sign comes from the event type:
 * earning and returned rewards add points, creating a reward and expiry take
 * them away, and an adjustment keeps the sign Square gives it. A redemption
 * moves no points (they left the balance when the reward was created), so it
 * has no amount.
 */
export function squareActivityPoints(event: LoyaltyEvent): number | null {
  const gain = (value: unknown) => {
    const n = whole(value);
    return n === null ? null : Math.abs(n);
  };
  const loss = (value: unknown) => {
    const n = whole(value);
    return n === null ? null : -Math.abs(n);
  };
  switch (event?.type) {
    case "ACCUMULATE_POINTS":
      return gain(event.accumulate_points?.points);
    case "ACCUMULATE_PROMOTION_POINTS":
      return gain(event.accumulate_promotion_points?.points);
    case "CREATE_REWARD":
      return loss(event.create_reward?.points);
    case "DELETE_REWARD":
      return gain(event.delete_reward?.points);
    case "EXPIRE_POINTS":
      return loss(event.expire_points?.points);
    case "ADJUST_POINTS":
      return whole(event.adjust_points?.points);
    case "REDEEM_REWARD":
      return null;
    default:
      return null;
  }
}
