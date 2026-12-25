import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { Modules } from "@medusajs/framework/utils";
import type { IPaymentModuleService } from "@medusajs/framework/types";
import type { Logger } from "@medusajs/framework/types";
import { createHash, timingSafeEqual } from "crypto";

const secretsMatch = (provided: unknown, expected: string): boolean => {
  if (typeof provided !== "string") return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(provided), digest(expected));
};

/**
 * POST /store/mpesa/callback
 *
 * Receives STK Push callback from Safaricom Daraja API.
 * Daraja posts the payment result here after the customer
 * completes (or cancels) the STK Push prompt on their phone.
 *
 * This route must be publicly accessible (no auth middleware).
 */
export const POST = async (
  req: MedusaRequest,
  res: MedusaResponse,
): Promise<void> => {
  const logger = req.scope.resolve<Logger>("logger");

  const expectedSecret = process.env.MPESA_WEBHOOK_SECRET;

  // Daraja echoes the full callback URL — including any query parameters — in the POST it sends.  
  // Check the `secret` query param set at STK Push (Daraja does not support custom headers).  
  // Header-based verification is kept as a fallback so that direct test calls can still pass a secret.
  // (e.g. from curl / Postman)
  const providedSecret =
    req.query?.secret || req.headers["x-mpesa-webhook-secret"];

  if (!expectedSecret || !secretsMatch(providedSecret, expectedSecret)) {
    logger.warn(
      expectedSecret
        ? "[Mpesa] Callback rejected: invalid webhook secret"
        : "[Mpesa] Callback rejected: MPESA_WEBHOOK_SECRET is not set",
    );
    res.status(401).json({ ResultCode: 1, ResultDesc: "Unauthorized" });
    return;
  }

  try {
    const body = req.body as Record<string, unknown>;
    // Log only non-PII identifiers (the full body contains phone, amount, receipt)
    const stkCallback = (body?.Body as Record<string, unknown> | undefined)
      ?.stkCallback as Record<string, unknown> | undefined;
    logger.info(
      `[Mpesa] Callback received — CheckoutRequestID: ${stkCallback?.CheckoutRequestID ?? "unknown"}, 
       ResultCode: ${stkCallback?.ResultCode ?? "unknown"}`,
    );

    const paymentService = req.scope.resolve<IPaymentModuleService>(
      Modules.PAYMENT,
    );

    // Delegate to the mpesa provider webhook handler.
    // Synchronously updates the payment session status (authorized / failed).
    await paymentService.getWebhookActionAndData({
      provider: "pp_mpesa_mpesa",
      payload: {
        data: body,
        rawData: JSON.stringify(body),
        headers: req.headers as Record<string, string>,
      },
    });

    // Persist result_code, result_desc and 
    // on success the M-Pesa receipt number into the payment session data.
    //
    // result_code is informational: authorizePayment always confirms with Daraja.
    // Storing mpesa_receipt_number lets refundPayment issue a B2B reversal later.
    //
    // Runs AFTER getWebhookActionAndData that updates the session status (authorized / failed) first.
    const resultCode = String(stkCallback?.ResultCode ?? "");
    const resultDesc = String(stkCallback?.ResultDesc ?? "");
    const checkoutRequestId = stkCallback?.CheckoutRequestID as
      | string
      | undefined;

    if (checkoutRequestId) {
      const metadata = (
        stkCallback?.CallbackMetadata as Record<string, unknown> | undefined
      )?.Item as Array<{ Name: string; Value: unknown }> | undefined;

      const getMetaValue = (name: string): unknown =>
        metadata?.find((item) => item.Name === name)?.Value;

      const mpesaReceiptNumber =
        resultCode === "0"
          ? (getMetaValue("MpesaReceiptNumber") as string | undefined)
          : undefined;
      const transactionDate =
        resultCode === "0" ? getMetaValue("TransactionDate") : undefined;

      try {
        const [session] = await paymentService.listPaymentSessions(
          {
            provider_id: "pp_mpesa_mpesa",
            data: { checkout_request_id: checkoutRequestId },
          } as any, // to any for ORM JSON field `data` filtering at runtime
          { take: 1 },
        );
        if (session) {
          await paymentService.updatePaymentSession({
            id: session.id,
            amount: session.amount,
            currency_code: session.currency_code,
            data: {
              ...(session.data as Record<string, unknown>),
              result_code: resultCode,
              result_desc: resultDesc,
              ...(mpesaReceiptNumber && {
                mpesa_receipt_number: mpesaReceiptNumber,
                transaction_date: String(transactionDate ?? ""),
              }),
            },
          });
        } else {
          logger.warn(
            `[Mpesa] Session not found for CheckoutRequestID: ${checkoutRequestId} — callback data not stored`,
          );
        }
      } catch (updateErr) {
        logger.error(
          `[Mpesa] Failed to persist callback data: ${(updateErr as Error).message}`,
        );
      }
    }

    // Safaricom expects a 200 with this acknowledgement
    res.status(200).json({
      ResultCode: 0,
      ResultDesc: "Accepted",
    });
  } catch (err) {
    logger.error(
      `[Mpesa] Callback processing error: ${(err as Error).message}`,
    );
    // Still return 200 to prevent Daraja from retrying
    res.status(200).json({
      ResultCode: 0,
      ResultDesc: "Accepted",
    });
  }
};
