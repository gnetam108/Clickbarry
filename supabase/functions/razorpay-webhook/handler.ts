// ==============================================================================
// ClickBarry Edge Function Handler: razorpay-webhook
// File: supabase/functions/razorpay-webhook/handler.ts
// ==============================================================================

export const MEMBERSHIP_AMOUNT_PAISE = 99900;
export const MEMBERSHIP_CURRENCY = "INR";

export interface WebhookDeps {
  getEnv: (name: string) => string | undefined;
  createSupabaseAdmin: (url: string, serviceRoleKey: string) => any;
  fetchImpl?: typeof fetch;
}

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function computeHmacSha256Hex(secret: string, rawPayload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(rawPayload));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function computeSha256Hex(rawPayload: string): Promise<string> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(rawPayload));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (normA.length === 0 || normA.length !== normB.length) return false;
  let diff = 0;
  for (let i = 0; i < normA.length; i++) {
    diff |= normA.charCodeAt(i) ^ normB.charCodeAt(i);
  }
  return diff === 0;
}

async function safeLogFraud(
  supabaseAdmin: any,
  entry: {
    user_id: string | null;
    event_type: string;
    severity: "low" | "medium" | "high" | "critical";
    details: string;
    metadata: Record<string, unknown>;
  }
) {
  try {
    const { error } = await supabaseAdmin.from("referral_fraud_logs").insert(entry);
    if (error) {
      console.warn("referral_fraud_logs insert warning:", error.message);
    }
  } catch {
    // Non-blocking audit log
  }
}

export async function handleWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  const { getEnv, createSupabaseAdmin } = deps;
  const fetchFn = deps.fetchImpl || fetch;

  if (req.method !== "POST") {
    return jsonResponse(405, { success: false, error: "Method not allowed" });
  }

  let supabaseAdmin: any = null;
  let claimedEventId = "";

  const finalizeClaim = async (status: "processed" | "ignored" | "release") => {
    if (!supabaseAdmin || !claimedEventId) return;
    try {
      const { data: finData, error: finErr } = await supabaseAdmin.rpc(
        "finalize_razorpay_webhook_event",
        {
          p_event_id: claimedEventId,
          p_status: status,
        }
      );
      if (finErr || finData?.success === false) {
        console.warn(
          "finalize_razorpay_webhook_event warning:",
          finErr?.message || finData?.error || status
        );
      }
    } catch {
      // Best-effort cleanup/finalization; stale lease_expires_at recovers crashed workers automatically
    }
  };

  try {
    const SUPABASE_URL = getEnv("SUPABASE_URL") || "";
    const SUPABASE_SERVICE_ROLE_KEY = getEnv("SUPABASE_SERVICE_ROLE_KEY") || "";
    const RAZORPAY_KEY_ID = getEnv("RAZORPAY_KEY_ID") || "";
    const RAZORPAY_KEY_SECRET = getEnv("RAZORPAY_KEY_SECRET") || "";
    const RAZORPAY_WEBHOOK_SECRET = getEnv("RAZORPAY_WEBHOOK_SECRET") || "";

    if (
      !SUPABASE_URL ||
      !SUPABASE_SERVICE_ROLE_KEY ||
      !RAZORPAY_KEY_ID ||
      !RAZORPAY_KEY_SECRET ||
      !RAZORPAY_WEBHOOK_SECRET
    ) {
      return jsonResponse(500, { success: false, error: "Webhook server configuration incomplete." });
    }

    // 1. Read raw body BEFORE parsing JSON & verify x-razorpay-signature
    const signature = (req.headers.get("x-razorpay-signature") || "").trim();
    if (!signature) {
      return jsonResponse(401, { success: false, error: "Missing x-razorpay-signature header." });
    }

    const rawBody = await req.text();
    const expectedSig = await computeHmacSha256Hex(RAZORPAY_WEBHOOK_SECRET, rawBody);
    if (!timingSafeHexEqual(expectedSig, signature)) {
      return jsonResponse(401, { success: false, error: "Invalid webhook signature." });
    }

    let payload: Record<string, any>;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return jsonResponse(400, { success: false, error: "Malformed webhook JSON body." });
    }

    const eventName = String(payload?.event || "").trim();
    const paymentEntity = payload?.payload?.payment?.entity || null;
    const refundEntity = payload?.payload?.refund?.entity || null;
    const orderEntity = payload?.payload?.order?.entity || null;

    const paymentId = String(paymentEntity?.id || refundEntity?.payment_id || "").trim();
    const orderIdFromEntity = String(paymentEntity?.order_id || orderEntity?.id || "").trim();

    if (!paymentId) {
      return jsonResponse(200, { success: true, ignored: true, reason: "No payment_id in event" });
    }

    const headerEventId = (req.headers.get("x-razorpay-event-id") || "").trim();
    const derivedEventId =
      headerEventId ||
      (eventName && paymentId
        ? `${eventName}:${paymentId}:${refundEntity?.id || payload?.created_at || ""}`
        : `sha256:${await computeSha256Hex(rawBody)}`);

    supabaseAdmin = createSupabaseAdmin(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // 2. Atomic event claim BEFORE processing so concurrent duplicate webhook deliveries never race
    const { data: claimResult, error: claimErr } = await supabaseAdmin.rpc(
      "claim_razorpay_webhook_event",
      {
        p_event_id: derivedEventId,
        p_event_name: eventName || "unknown",
        p_order_id: orderIdFromEntity || null,
        p_payment_id: paymentId,
      }
    );

    if (claimErr || !claimResult?.success) {
      return jsonResponse(500, {
        success: false,
        error: "Unable to claim webhook event idempotently.",
      });
    }

    if (claimResult.duplicate_event || !claimResult.claimed) {
      return jsonResponse(200, {
        success: true,
        duplicate_event: true,
        razorpay_event_id: derivedEventId,
      });
    }

    claimedEventId = derivedEventId;

    // 3. Fetch authoritative live payment & order state from Razorpay API
    const basicAuth = btoa(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`);
    const rzpPayRes = await fetchFn(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
      {
        method: "GET",
        headers: { Authorization: `Basic ${basicAuth}` },
      }
    );

    const livePayment = await rzpPayRes.json();
    if (!rzpPayRes.ok || !livePayment?.id) {
      await finalizeClaim("release");
      return jsonResponse(502, { success: false, error: "Failed to verify payment with Razorpay API." });
    }

    const razorpayOrderId = String(livePayment.order_id || orderIdFromEntity || "").trim();
    if (!razorpayOrderId) {
      await finalizeClaim("ignored");
      return jsonResponse(200, { success: true, ignored: true, reason: "Non-order payment ignored" });
    }

    const rzpOrderRes = await fetchFn(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`,
      {
        method: "GET",
        headers: { Authorization: `Basic ${basicAuth}` },
      }
    );
    const liveOrder = rzpOrderRes.ok ? await rzpOrderRes.json() : null;
    if (!rzpOrderRes.ok || !liveOrder?.id) {
      await finalizeClaim("release");
      return jsonResponse(502, { success: false, error: "Failed to verify order with Razorpay API." });
    }

    // 4. Strictly require a trusted server-created order record in seller_membership_payments.
    //    NEVER activate membership based only on notes.seller_id.
    const { data: existingOrderRow, error: existingOrderErr } = await supabaseAdmin
      .from("seller_membership_payments")
      .select("id, seller_id, status, amount_paise, currency, signature_verified, verification_source")
      .eq("razorpay_order_id", razorpayOrderId)
      .maybeSingle();

    if (existingOrderErr) {
      await finalizeClaim("release");
      return jsonResponse(500, { success: false, error: "Failed to verify server order record." });
    }

    if (!existingOrderRow?.id || !existingOrderRow?.seller_id) {
      await safeLogFraud(supabaseAdmin, {
        user_id: null,
        event_type: "unverified_payment_blocked",
        severity: "high",
        details:
          "Ignored webhook for Razorpay order without a trusted server-created seller_membership_payments record.",
        metadata: {
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: paymentId,
          event: eventName,
        },
      });
      await finalizeClaim("ignored");
      return jsonResponse(200, {
        success: true,
        ignored: true,
        reason: "Trusted server-created order record not found.",
      });
    }

    const sellerId = String(existingOrderRow.seller_id).trim();
    const orderNotesSellerId = String(liveOrder?.notes?.seller_id || "").trim();
    const paymentNotesSellerId = String(livePayment?.notes?.seller_id || "").trim();

    if (
      (orderNotesSellerId && orderNotesSellerId !== sellerId) ||
      (paymentNotesSellerId && paymentNotesSellerId !== sellerId) ||
      Number(existingOrderRow.amount_paise) !== MEMBERSHIP_AMOUNT_PAISE ||
      String(existingOrderRow.currency || "").toUpperCase() !== MEMBERSHIP_CURRENCY
    ) {
      await safeLogFraud(supabaseAdmin, {
        user_id: sellerId,
        event_type: "payment_ownership_mismatch",
        severity: "critical",
        details:
          "Webhook payment/order metadata mismatched trusted server-created seller_membership_payments record.",
        metadata: {
          razorpay_order_id: razorpayOrderId,
          order_notes_seller_id: orderNotesSellerId,
          payment_notes_seller_id: paymentNotesSellerId,
        },
      });
      await finalizeClaim("ignored");
      return jsonResponse(400, { success: false, error: "Seller order ownership mismatch." });
    }

    // 5. Handle captured payment events
    if (eventName === "payment.captured" || eventName === "order.paid") {
      if (existingOrderRow.status === "refunded") {
        await finalizeClaim("ignored");
        return jsonResponse(200, {
          success: true,
          ignored: true,
          reason: "Order is already refunded; stale capture ignored.",
        });
      }

      if (
        Number(liveOrder.amount) !== MEMBERSHIP_AMOUNT_PAISE ||
        String(liveOrder.currency || "").toUpperCase() !== MEMBERSHIP_CURRENCY ||
        Number(livePayment.amount) !== MEMBERSHIP_AMOUNT_PAISE ||
        String(livePayment.currency || "").toUpperCase() !== MEMBERSHIP_CURRENCY ||
        String(livePayment.status || "").toLowerCase() !== "captured" ||
        livePayment.captured === false ||
        Number(livePayment.amount_refunded || 0) > 0 ||
        Boolean(livePayment.refund_status)
      ) {
        await finalizeClaim("ignored");
        return jsonResponse(400, {
          success: false,
          error: "Live payment failed ₹999 INR captured validation.",
        });
      }

      const bankRrn =
        livePayment?.acquirer_data?.rrn ||
        livePayment?.acquirer_data?.upi_transaction_id ||
        livePayment?.acquirer_data?.bank_transaction_id ||
        null;

      const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc(
        "verify_razorpay_seller_membership",
        {
          p_seller_id: sellerId,
          p_razorpay_order_id: razorpayOrderId,
          p_razorpay_payment_id: paymentId,
          p_razorpay_signature: signature,
          p_verification_source: "edge_hmac_webhook",
          p_payment_status: "captured",
          p_amount_paise: MEMBERSHIP_AMOUNT_PAISE,
          p_currency: MEMBERSHIP_CURRENCY,
          p_razorpay_event_id: derivedEventId,
          p_gateway_method: livePayment.method || null,
          p_bank_rrn: bankRrn,
          p_raw_payload: {
            ...livePayment,
            webhook_event: eventName,
            raw_webhook_event_id: derivedEventId,
          },
        }
      );

      if (rpcErr) {
        await finalizeClaim("release");
        return jsonResponse(500, {
          success: false,
          error: "Temporary database error verifying webhook payment. Safe to retry.",
        });
      }

      if (!rpcResult?.success) {
        await finalizeClaim("ignored");
        return jsonResponse(400, {
          success: false,
          error: rpcResult?.error || "Webhook verification failed.",
        });
      }

      await finalizeClaim("processed");
      return jsonResponse(200, {
        success: true,
        event: eventName,
        already_processed: Boolean(rpcResult.already_processed),
        membership_payment_id: rpcResult.membership_payment_id,
      });
    }

    // 6. Log payment.authorized WITHOUT activating membership
    if (eventName === "payment.authorized") {
      const { error: authTxErr } = await supabaseAdmin.from("razorpay_transactions").insert({
        membership_payment_id: existingOrderRow.id,
        seller_id: sellerId,
        razorpay_order_id: razorpayOrderId,
        razorpay_payment_id: paymentId,
        razorpay_event_id: derivedEventId,
        event_type: "payment_authorized",
        status: String(livePayment.status || "authorized").toLowerCase(),
        amount: 999.0,
        amount_paise: MEMBERSHIP_AMOUNT_PAISE,
        currency: MEMBERSHIP_CURRENCY,
        signature_verified: true,
        verification_source: "edge_hmac_webhook",
        raw_payload: livePayment,
      });

      if (authTxErr && authTxErr.code !== "23505") {
        await finalizeClaim("release");
        return jsonResponse(500, { success: false, error: "Failed to log authorized payment event." });
      }

      await finalizeClaim("processed");
      return jsonResponse(200, {
        success: true,
        event: eventName,
        membership_activated: false,
      });
    }

    // 7. Handle payment failure (never downgrade an already captured or refunded order)
    if (eventName === "payment.failed") {
      if (existingOrderRow.status !== "captured" && existingOrderRow.status !== "refunded") {
        const { error: failUpdErr } = await supabaseAdmin
          .from("seller_membership_payments")
          .update({
            status: "failed",
            razorpay_payment_id: paymentId,
            failure_reason:
              livePayment.error_description || livePayment.error_reason || "Payment failed",
            raw_gateway_response: livePayment,
          })
          .eq("id", existingOrderRow.id);

        if (failUpdErr) {
          await finalizeClaim("release");
          return jsonResponse(500, { success: false, error: "Failed to record failed payment status." });
        }
      }

      const { error: failTxErr } = await supabaseAdmin.from("razorpay_transactions").insert({
        membership_payment_id: existingOrderRow.id,
        seller_id: sellerId,
        razorpay_order_id: razorpayOrderId,
        razorpay_payment_id: paymentId,
        razorpay_event_id: derivedEventId,
        event_type: "payment_failed",
        status: "failed",
        amount: 999.0,
        amount_paise: MEMBERSHIP_AMOUNT_PAISE,
        currency: MEMBERSHIP_CURRENCY,
        signature_verified: true,
        verification_source: "edge_hmac_webhook",
        raw_payload: payload,
      });

      if (failTxErr && failTxErr.code !== "23505") {
        await finalizeClaim("release");
        return jsonResponse(500, { success: false, error: "Failed to append payment failure audit row." });
      }

      await finalizeClaim("processed");
      return jsonResponse(200, { success: true, event: eventName });
    }

    // 8. Handle refunds (revokes membership & safely handles stale/duplicate events)
    if (
      eventName === "refund.processed" ||
      eventName === "refund.created" ||
      eventName === "payment.refunded"
    ) {
      const liveStatus = String(livePayment.status || "").toLowerCase();
      const refundStatus = String(livePayment.refund_status || "").toLowerCase();
      const refundedAmt = Number(livePayment.amount_refunded || 0);

      if (liveStatus === "refunded" || refundStatus === "full" || refundedAmt >= MEMBERSHIP_AMOUNT_PAISE) {
        const refundId =
          String(refundEntity?.id || payload?.payload?.refund?.entity?.id || "").trim() || null;

        if (existingOrderRow.status !== "refunded") {
          const { error: refUpdErr } = await supabaseAdmin
            .from("seller_membership_payments")
            .update({
              status: "refunded",
              razorpay_payment_id: paymentId,
              razorpay_signature: signature,
              signature_verified: true,
              verification_source:
                existingOrderRow.verification_source === "edge_hmac_checkout"
                  ? "edge_hmac_checkout"
                  : "edge_hmac_webhook",
              refund_id: refundId,
              refunded_at: new Date().toISOString(),
              raw_gateway_response: livePayment,
            })
            .eq("id", existingOrderRow.id);

          if (refUpdErr) {
            await finalizeClaim("release");
            return jsonResponse(500, { success: false, error: "Failed to record membership refund." });
          }
        }

        const { error: refTxErr } = await supabaseAdmin.from("razorpay_transactions").insert({
          membership_payment_id: existingOrderRow.id,
          seller_id: sellerId,
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: paymentId,
          razorpay_refund_id: refundId,
          razorpay_event_id: derivedEventId,
          event_type: "webhook_verified",
          status: "refunded",
          amount: 999.0,
          amount_paise: MEMBERSHIP_AMOUNT_PAISE,
          currency: MEMBERSHIP_CURRENCY,
          signature_verified: true,
          verification_source: "edge_hmac_webhook",
          raw_payload: payload,
        });

        if (refTxErr && refTxErr.code !== "23505") {
          await finalizeClaim("release");
          return jsonResponse(500, { success: false, error: "Failed to log refund transaction." });
        }
      }

      await finalizeClaim("processed");
      return jsonResponse(200, { success: true, event: eventName });
    }

    await finalizeClaim("ignored");
    return jsonResponse(200, { success: true, event: eventName, status: "acknowledged" });
  } catch {
    await finalizeClaim("release");
    return jsonResponse(500, { success: false, error: "Unexpected webhook processing error." });
  }
}
