import { normalizeSimpleOrder } from "./normalize-order";
import { LocalLoyaltyLedger, LoyaltyError, type Order } from "./local-ledger";

/** Provider contract mapping, called after authentication and inside the ledger transaction. */
export class LocalShift4Adapter {
  constructor(
    private ledger: LocalLoyaltyLedger,
    private stores: readonly string[],
    private normalizeOrder: (raw: unknown) => Order = normalizeSimpleOrder,
  ) {}
  handle(path: string, body: any): unknown {
    const store = body?.meta?.storeId;
    if (typeof store !== "string" || !this.stores.includes(store))
      throw new LoyaltyError("UNKNOWN_LOCATION");
    if (path === "/v1/configuration")
      return {
        lookupOptions: [
          { idType: "phoneNumber", displayValue: "Phone Number" },
        ],
        posFlow: {
          rewardToDiscountConversion: "MONETARY_VALUE",
          sendNonLoyaltyCheck: false,
        },
      };
    if (path === "/v1/user") {
      if (body.user?.idType !== "phoneNumber")
        throw new LoyaltyError("UNSUPPORTED_LOOKUP");
      return { users: this.ledger.lookup(store, body.user.id) };
    }
    if (typeof body.memberGuid !== "string" || !body.memberGuid)
      throw new LoyaltyError("INVALID_MEMBER");
    switch (path) {
      case "/v1/rewards":
        return {
          rewards: this.ledger.rewards(
            store,
            body.memberGuid,
            this.normalizeOrder(body.order),
          ),
        };
      case "/v1/purchase/submit":
        return this.ledger.submit(
          store,
          body.memberGuid,
          this.normalizeOrder(body.order),
        );
      case "/v1/purchase/void":
        if (typeof body.purchaseGuid !== "string")
          throw new LoyaltyError("INVALID_PURCHASE");
        this.ledger.void(store, body.memberGuid, body.purchaseGuid);
        return {};
      default:
        throw new LoyaltyError("UNSUPPORTED_OPERATION");
    }
  }
}