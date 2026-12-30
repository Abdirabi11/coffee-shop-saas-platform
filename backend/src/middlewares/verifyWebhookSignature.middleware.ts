import type { Request, Response, NextFunction } from "express";
import { logWithContext } from "../infrastructure/observability/Logger.ts";
import { WebhookVerifier } from "../infrastructure/webhooks/webhookVerifier.ts";

export const webhookSignatureGuard = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
  try {
    const provider = req.path.split("/").pop() || "unknown";
  
    let signature: string | undefined;

    // Different providers use different signature headers
    switch (provider.toLowerCase()) {
      case "stripe":
        signature = req.headers["stripe-signature"] as string;
        break;
      case "evc_plus":
      case "zaad":
      case "edahab":
        signature = req.headers["x-signature"] as string;
        break;
      default:
        signature = req.headers["x-signature"] as string;
    };

    if (!signature) {
      logWithContext("warn", "Webhook rejected - missing signature", {
        provider,
        path: req.path,
      });
      return res.status(401).json({ error: "Missing webhook signature" });
    };

    // const sig = req.headers["stripe-signature"] as string;
    // const event = stripe.webhooks.constructEvent(
    //   req.rawBody!,  // NOT req.body
    //   sig,
    //   process.env.STRIPE_WEBHOOK_SECRET!
    // );

    if (!req.rawBody) throw new Error("RAW_BODY_MISSING");

    // Nothing downstream reads the event from here: the handler parses it again
    await WebhookVerifier.verify({
      provider,
      signature,
      rawBody: req.rawBody,
    });

    next();
  } catch (error: any) {
    logWithContext("error", "Webhook signature verification failed", {
      error: error.message,
      path: req.path,
    });

    return res.status(401).json({ error: "Invalid webhook signature" });
  }
};


