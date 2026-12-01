// ==============================================================================
// ClickBarry Supabase Edge Function: razorpay-webhook
// File: supabase/functions/razorpay-webhook/index.ts
// Verifies x-razorpay-signature using RAZORPAY_WEBHOOK_SECRET against the raw
// request body, deduplicates by event ID, fetches live payment from Razorpay API,
// and activates or reverses Seller ₹999 Lifetime Membership & ₹100 referral bonus.
// ==============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MEMBERSHIP_AMOUNT_PAISE = 99900;
const MEMBERSHIP_CURRENCY = "INR";

function jsonResponse(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function computeHmacSha256Hex(secret: string, rawPayload: string): Promise<string> {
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

function timingSafeHexEqual(a: string, b: string): boolean {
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
  supabaseAdmin: ReturnType<typeof createClient>,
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
  } catch (err) {
    console.warn("referral_fraud_logs insert exception:", err);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResponse(405, { success: false, error: "Method not allowed" });
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const RAZORPAY_KEY_ID = Deno.env.get("RAZORPAY_KEY_ID") || "";
    const RAZORPAY_KEY_SECRET = Deno.env.get("RAZORPAY_KEY_SECRET") || "";
    const RAZORPAY_WEBHOOK_SECRET = Deno.env.get("RAZORPAY_WEBHOOK_SECRET") || "";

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

    const headerEventId = (req.headers.get("x-razorpay-event-id") || "").trim();
    const derivedEventId =
      headerEventId ||
      (eventName && paymentId ? `${eventName}:${paymentId}:${refundEntity?.id || payload?.created_at || ""}` : "");

    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 2. Webhook idempotency check
    if (derivedEventId) {
      const { data: existingEvent } = await supabaseAdmin
        .from("razorpay_transactions")
        .select("id")
        .eq("razorpay_event_id", derivedEventId)
        .limit(1)
        .maybeSingle();

      if (existingEvent) {
        return jsonResponse(200, {
          success: true,
          duplicate_event: true,
          razorpay_event_id: derivedEventId,
        });
      }
    }

    if (!paymentId) {
      return jsonResponse(200, { success: true, ignored: true, reason: "No payment_id in event" });
    }

    // 3. Fetch authoritative live payment state from Razorpay API
    const basicAuth = btoa(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`);
    const rzpPayRes = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
      {
        method: "GET",
        headers: { "Authorization": `Basic ${basicAuth}` },
      }
    );

    const livePayment = await rzpPayRes.json();
    if (!rzpPayRes.ok || !livePayment?.id || livePayment.id !== paymentId) {
      return jsonResponse(502, { success: false, error: "Failed to verify payment with Razorpay API." });
    }

    const razorpayOrderId = String(livePayment.order_id || orderIdFromEntity || "").trim();
    if (!razorpayOrderId) {
      return jsonResponse(200, { success: true, ignored: true, reason: "Non-order payment ignored" });
    }

    // Fetch Razorpay order to inspect authoritative order amount/currency & server notes
    const rzpOrderRes = await fetch(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`,
      {
        method: "GET",
        headers: { "Authorization": `Basic ${basicAuth}` },
      }
    );
    const liveOrder = rzpOrderRes.ok ? await rzpOrderRes.json() : null;
    if (!rzpOrderRes.ok || !liveOrder?.id || liveOrder.id !== razorpayOrderId || livePayment.order_id !== razorpayOrderId) {
      return jsonResponse(502, { success: false, error: "Failed to verify order with Razorpay API." });
    }

    // Resolve seller_id from DB order record first, then cross-check Razorpay notes
    const { data: existingOrderRow } = await supabaseAdmin
      .from("seller_membership_payments")
      .select("id, seller_id, status, signature_verified, verification_source")
      .eq("razorpay_order_id", razorpayOrderId)
      .maybeSingle();

    const orderNotesSellerId = String(liveOrder?.notes?.seller_id || "").trim();
    const paymentNotesSellerId = String(livePayment?.notes?.seller_id || "").trim();
    const notesSellerId = paymentNotesSellerId || orderNotesSellerId;

    if (
      existingOrderRow?.seller_id &&
      ((orderNotesSellerId && existingOrderRow.seller_id !== orderNotesSellerId) ||
        (paymentNotesSellerId && existingOrderRow.seller_id !== paymentNotesSellerId))
    ) {
      await safeLogFraud(supabaseAdmin, {
        user_id: existingOrderRow.seller_id,
        event_type: "payment_ownership_mismatch",
        severity: "critical",
        details: "Webhook payment/order notes.seller_id mismatched existing seller_membership_payments owner.",
        metadata: {
          razorpay_order_id: razorpayOrderId,
          order_notes_seller_id: orderNotesSellerId,
          payment_notes_seller_id: paymentNotesSellerId,
        },
      });
      return jsonResponse(400, { success: false, error: "Seller ownership mismatch." });
    }

    // Never activate or reverse membership from Razorpay notes alone. The order
    // must match an intent created and stored by our authenticated server.
    if (!existingOrderRow?.seller_id) {
      return jsonResponse(200, { success: true, ignored: true, reason: "No trusted membership order record" });
    }
    const sellerId = existingOrderRow.seller_id;

    // 4. Handle captured payment events
    if (eventName === "payment.captured" || eventName === "order.paid") {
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
          p_razorpay_event_id: derivedEventId || null,
          p_gateway_method: livePayment.method || null,
          p_bank_rrn: bankRrn,
          p_raw_payload: {
            ...livePayment,
            webhook_event: eventName,
            raw_webhook_event_id: derivedEventId || null,
          },
        }
      );

      if (rpcErr || !rpcResult?.success) {
        console.error("razorpay-webhook membership RPC failure:", rpcErr || rpcResult?.error);
        return jsonResponse(500, {
          success: false,
          error: "Webhook processing failed. Razorpay may retry this event.",
        });
      }

      return jsonResponse(200, {
        success: true,
        event: eventName,
        already_processed: Boolean(rpcResult.already_processed),
        membership_payment_id: rpcResult.membership_payment_id,
      });
    }

    // 5. Log payment.authorized WITHOUT activating membership
    if (eventName === "payment.authorized" && existingOrderRow) {
      const { error: authTxErr } = await supabaseAdmin
        .from("razorpay_transactions")
        .insert({
          membership_payment_id: existingOrderRow.id,
          seller_id: sellerId,
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: paymentId,
          razorpay_event_id: derivedEventId || null,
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
        return jsonResponse(500, { success: false, error: authTxErr.message });
      }

      return jsonResponse(200, {
        success: true,
        event: eventName,
        membership_activated: false,
      });
    }

    // 6. Handle payment failure
    if (eventName === "payment.failed" && existingOrderRow) {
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
          return jsonResponse(500, { success: false, error: failUpdErr.message });
        }
      }

      const { error: failTxErr } = await supabaseAdmin
        .from("razorpay_transactions")
        .insert({
          membership_payment_id: existingOrderRow.id,
          seller_id: sellerId,
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: paymentId,
          razorpay_event_id: derivedEventId || null,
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
        return jsonResponse(500, { success: false, error: failTxErr.message });
      }

      return jsonResponse(200, { success: true, event: eventName });
    }

    // 7. Handle refunds (revokes membership & reverses ₹100 Seller referral bonus via DB trigger)
    if (
      (eventName === "refund.processed" || eventName === "payment.refunded") &&
      existingOrderRow
    ) {
      const liveStatus = String(livePayment.status || "").toLowerCase();
      const refundStatus = String(livePayment.refund_status || "").toLowerCase();
      const refundedAmt = Number(livePayment.amount_refunded || 0);
      // refund.created means a refund was requested, not that money was returned.
      // Revoke membership only after Razorpay confirms the full payment is refunded.
      if (liveStatus === "refunded" && refundedAmt >= MEMBERSHIP_AMOUNT_PAISE &&
          (refundStatus === "full" || refundedAmt === MEMBERSHIP_AMOUNT_PAISE)) {
        const refundId = String(refundEntity?.id || payload?.payload?.refund?.entity?.id || "").trim() || null;

        if (existingOrderRow.status !== "refunded") {
          const { error: refUpdErr } = await supabaseAdmin
            .from("seller_membership_payments")
            .update({
              status: "refunded",
              razorpay_payment_id: paymentId,
              razorpay_signature: signature,
              signature_verified: true,
              verification_source: existingOrderRow.verification_source || "edge_hmac_webhook",
              refund_id: refundId,
              refunded_at: new Date().toISOString(),
              raw_gateway_response: livePayment,
            })
            .eq("id", existingOrderRow.id);

          if (refUpdErr) {
            return jsonResponse(500, { success: false, error: refUpdErr.message });
          }
        }

        if (derivedEventId) {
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
            return jsonResponse(500, { success: false, error: refTxErr.message });
          }
        }
      }

      return jsonResponse(200, { success: true, event: eventName });
    }

    return jsonResponse(200, { success: true, event: eventName, status: "acknowledged" });
  } catch (err) {
    console.error("razorpay-webhook internal error:", err);
    return jsonResponse(500, { success: false, error: "Unexpected webhook error. Please retry." });
  }
});
