import { describe, expect, it } from "vitest";
import { squareActivityPoints } from "../src/server/square/activity-points";

describe("squareActivityPoints", () => {
  it("adds points the member earned", () => {
    expect(squareActivityPoints({ type: "ACCUMULATE_POINTS", accumulate_points: { points: 25 } })).toBe(25);
    expect(squareActivityPoints({ type: "ACCUMULATE_PROMOTION_POINTS", accumulate_promotion_points: { points: 10 } })).toBe(10);
  });

  it("takes points away when a reward is created, whichever sign Square sends", () => {
    expect(squareActivityPoints({ type: "CREATE_REWARD", create_reward: { points: 100 } })).toBe(-100);
    expect(squareActivityPoints({ type: "CREATE_REWARD", create_reward: { points: -100 } })).toBe(-100);
  });

  it("gives points back when a reward is removed", () => {
    expect(squareActivityPoints({ type: "DELETE_REWARD", delete_reward: { points: 100 } })).toBe(100);
    expect(squareActivityPoints({ type: "DELETE_REWARD", delete_reward: { points: -100 } })).toBe(100);
  });

  it("shows expired points as a loss", () => {
    expect(squareActivityPoints({ type: "EXPIRE_POINTS", expire_points: { points: 40 } })).toBe(-40);
    expect(squareActivityPoints({ type: "EXPIRE_POINTS", expire_points: { points: -40 } })).toBe(-40);
  });

  it("keeps the sign of a manual adjustment", () => {
    expect(squareActivityPoints({ type: "ADJUST_POINTS", adjust_points: { points: -25 } })).toBe(-25);
    expect(squareActivityPoints({ type: "ADJUST_POINTS", adjust_points: { points: 15 } })).toBe(15);
  });

  it("has no amount for a redemption, an unknown type or unreadable data", () => {
    expect(squareActivityPoints({ type: "REDEEM_REWARD", redeem_reward: { reward_id: "r1", order_id: "o1" } })).toBeNull();
    expect(squareActivityPoints({ type: "OTHER", other: { points: 5 } })).toBeNull();
    expect(squareActivityPoints({ type: "ACCUMULATE_POINTS", accumulate_points: { points: "25" } })).toBeNull();
    expect(squareActivityPoints({ type: "ACCUMULATE_POINTS", accumulate_points: { points: 1.5 } })).toBeNull();
    expect(squareActivityPoints({ type: "ACCUMULATE_POINTS" })).toBeNull();
  });

  it("does not read another event type's amount", () => {
    expect(squareActivityPoints({ type: "CREATE_REWARD", accumulate_points: { points: 25 } })).toBeNull();
  });
});
