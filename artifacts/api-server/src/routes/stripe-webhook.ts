import { processDueAccountDeletions, isDeletedMemberStripeEvent } from "../server/member-deletion";
import type { RequestHandler } from "express";
import { constructStripeEvent } from "../server/stripe-client";
import {
  processStripeEvent,
  stripeClient,
  UnknownStripeConnectedAccountError,
} from "../server/services/stripe-billing";

export const stripeWebhookHandler: RequestHandler = async (req, res) => {
  const signatureHeader = req.headers["stripe-signature"];
  const signature = Array.isArray(signatureHeader)
    ? signatureHeader[0]
    : signatureHeader;
  if (!signature || !Buffer.isBuffer(req.body)) {
    res.status(400).json({
      error: "INVALID_STRIPE_WEBHOOK",
      message: "A signed raw Stripe webhook is required.",
    });
    return;
  }

  let event;
  try {
    event = await constructStripeEvent(req.body, signature);
  } catch (error) {
    req.log.warn(
      { errorType: error instanceof Error ? error.name : typeof error },
      "Stripe webhook signature verification failed",
    );
    res.status(400).json({
      error: "INVALID_STRIPE_SIGNATURE",
      message: "The webhook signature is invalid.",
    });
    return;
  }

  try {
    const stripe = await stripeClient();
    const deletedMember=await isDeletedMemberStripeEvent(event);
    const result = deletedMember?'deleted-member':await processStripeEvent(event, stripe);
    req.log.info(
      { eventId: event.id, eventType: event.type, stripeAccountId: event.account, result },
      "Stripe webhook processed",
    );
    // Await due deletion on the paid-period-end event, including duplicate retries.
    // A failure returns 500 so Stripe retries even if the billing event was already applied.
    if(event.type==='customer.subscription.deleted'){
      const metadata=event.data.object.metadata;
      if(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(metadata?.tenantId??'')&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(metadata?.memberId??''))
        await processDueAccountDeletions({tenantId:metadata.tenantId,memberId:metadata.memberId},stripe);
    }
    res.json({ received: true, duplicate: result === "duplicate",...(deletedMember?{ignored:true}:{}) });
  } catch (error) {
    if (error instanceof UnknownStripeConnectedAccountError) {
      req.log.warn(
        { eventId: event.id, eventType: event.type, stripeAccountId: event.account },
        "Stripe webhook rejected for an unmapped connected account",
      );
      res.status(400).json({
        error: "UNKNOWN_STRIPE_CONNECTED_ACCOUNT",
        message: "This connected account is not mapped to a Tenvo tenant.",
      });
      return;
    }
    req.log.error(
      {
        eventId: event.id,
        eventType: event.type,
        stripeAccountId: event.account,
        errorType: error instanceof Error ? error.name : typeof error,
      },
      "Stripe webhook processing failed",
    );
    res.status(500).json({
      error: "STRIPE_WEBHOOK_PROCESSING_FAILED",
      message: "The webhook could not be processed.",
    });
  }
};