// ==============================================================================
// ClickBarry Supabase Edge Function: razorpay-verify-payment
// File: supabase/functions/razorpay-verify-payment/index.ts
// Verifies Razorpay Checkout HMAC-SHA256 signature using RAZORPAY_KEY_SECRET,
// fetches live payment & order details from Razorpay API, enforces ownership,
// 99900 paise, INR, non-refunded & captured status, then invokes
// verify_razorpay_seller_membership.
// ==============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MEMBERSHIP_AMOUNT_PAISE = 99900;
const MEMBERSHIP_CURRENCY = "INR";
const ORDER_ID_REGEX = /^order_[A-Za-z0-9]+$/;
const PAYMENT_ID_REGEX = /^pay_[A-Za-z0-9]+$/;
const HEX_SIG_REGEX = /^[a-fA-F0-9]{64}$/;

const DEFAULT_ALLOWED_ORIGINS = [
  "https://clickbarry.com",
  "https://www.clickbarry.com",
  "http://localhost:3000",
  "http://localhost:5173",
];

function isAllowedOrigin(origin: string, allowlist: string[]): boolean {
  if (!origin) return false;
  return allowlist.includes(origin);
}

function getCorsHeaders(req: Request): Record<string, string> {
  const reqOrigin = req.headers.get("origin") || "";
  const configured = (Deno.env.get("ALLOWED_ORIGINS") || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  const allowlist = configured.length > 0 ? configured : DEFAULT_ALLOWED_ORIGINS;
  const isAllowed = isAllowedOrigin(reqOrigin, allowlist);

  return {
    "Access-Control-Allow-Origin": isAllowed ? reqOrigin : allowlist[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(req: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getCorsHeaders(req),
      "Content-Type": "application/json",
    },
  });
}

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(message));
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
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: getCorsHeaders(req) });
  }

  if (req.method !== "POST") {
    return jsonResponse(req, 405, { success: false, error: "Method not allowed" });
  }

  const reqOrigin = req.headers.get("origin") || "";
  const configuredOrigins = (Deno.env.get("ALLOWED_ORIGINS") || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  const allowlist = configuredOrigins.length > 0 ? configuredOrigins : DEFAULT_ALLOWED_ORIGINS;
  if (reqOrigin && !isAllowedOrigin(reqOrigin, allowlist)) {
    return jsonResponse(req, 403, { success: false, error: "Origin not allowed." });
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const RAZORPAY_KEY_ID = Deno.env.get("RAZORPAY_KEY_ID") || "";
    const RAZORPAY_KEY_SECRET = Deno.env.get("RAZORPAY_KEY_SECRET") || "";

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return jsonResponse(req, 500, {
        success: false,
        error: "Server payment configuration incomplete.",
      });
    }

    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return jsonResponse(req, 401, { success: false, error: "Authorization token required." });
    }

    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !userData?.user) {
      return jsonResponse(req, 401, { success: false, error: "Invalid or expired user session." });
    }

    const sellerId = userData.user.id;

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return jsonResponse(req, 400, { success: false, error: "Invalid JSON request body." });
    }

    const razorpayOrderId = String(body?.razorpay_order_id || "").trim();
    const razorpayPaymentId = String(body?.razorpay_payment_id || "").trim();
    const razorpaySignature = String(body?.razorpay_signature || "").trim();

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return jsonResponse(req, 400, {
        success: false,
        error: "Missing razorpay_order_id, razorpay_payment_id, or razorpay_signature.",
      });
    }

    if (
      !ORDER_ID_REGEX.test(razorpayOrderId) ||
      !PAYMENT_ID_REGEX.test(razorpayPaymentId) ||
      !HEX_SIG_REGEX.test(razorpaySignature)
    ) {
      return jsonResponse(req, 400, {
        success: false,
        error: "Invalid Razorpay identifier or signature format.",
      });
    }

    // 1. Verify Checkout HMAC-SHA256 using RAZORPAY_KEY_SECRET
    const expectedSignature = await computeHmacSha256Hex(
      RAZORPAY_KEY_SECRET,
      `${razorpayOrderId}|${razorpayPaymentId}`
    );

    if (!timingSafeHexEqual(expectedSignature, razorpaySignature)) {
      await safeLogFraud(supabaseAdmin, {
        user_id: sellerId,
        event_type: "unverified_payment_blocked",
        severity: "critical",
        details: "Blocked Razorpay checkout verification due to invalid HMAC-SHA256 signature.",
        metadata: { razorpay_order_id: razorpayOrderId, razorpay_payment_id: razorpayPaymentId },
      });
      return jsonResponse(req, 400, {
        success: false,
        error: "Invalid Razorpay payment signature.",
      });
    }

    // 2. Verify server-created order ownership before querying Razorpay API
    const { data: orderRow, error: orderErr } = await supabaseAdmin
      .from("seller_membership_payments")
      .select("id, seller_id, razorpay_order_id, razorpay_payment_id, signature_verified, status, amount_paise, currency")
      .eq("razorpay_order_id", razorpayOrderId)
      .maybeSingle();

    if (orderErr || !orderRow) {
      return jsonResponse(req, 404, {
        success: false,
        error: "Order record not found on server.",
      });
    }

    if (orderRow.seller_id !== sellerId) {
      await safeLogFraud(supabaseAdmin, {
        user_id: sellerId,
        event_type: "payment_ownership_mismatch",
        severity: "critical",
        details: "Blocked checkout verification attempt for order owned by another seller.",
        metadata: { razorpay_order_id: razorpayOrderId, order_owner: orderRow.seller_id },
      });
      return jsonResponse(req, 403, {
        success: false,
        error: "Order ownership mismatch.",
      });
    }

    if (orderRow.status === "refunded") {
      return jsonResponse(req, 409, {
        success: false,
        error: "This membership order has been refunded and cannot be reactivated.",
      });
    }

    const { data: existingPayRow } = await supabaseAdmin
      .from("seller_membership_payments")
      .select("id, seller_id, razorpay_order_id")
      .eq("razorpay_payment_id", razorpayPaymentId)
      .maybeSingle();

    if (
      existingPayRow &&
      (existingPayRow.seller_id !== sellerId || existingPayRow.razorpay_order_id !== razorpayOrderId)
    ) {
      await safeLogFraud(supabaseAdmin, {
        user_id: sellerId,
        event_type: "payment_ownership_mismatch",
        severity: "critical",
        details: "Blocked reuse of an existing razorpay_payment_id across another order or seller.",
        metadata: {
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: razorpayPaymentId,
          existing_owner: existingPayRow.seller_id,
          existing_order: existingPayRow.razorpay_order_id,
        },
      });
      return jsonResponse(req, 409, {
        success: false,
        error: "Payment ID is already linked to another order.",
      });
    }

    // 3. Fetch actual live payment & order from Razorpay API
    const basicAuth = btoa(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`);
    const [payRes, rzpOrderRes] = await Promise.all([
      fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`, {
        method: "GET",
        headers: { "Authorization": `Basic ${basicAuth}` },
      }),
      fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`, {
        method: "GET",
        headers: { "Authorization": `Basic ${basicAuth}` },
      }),
    ]);

    const rzpPayment = await payRes.json();
    const rzpOrder = await rzpOrderRes.json();

    if (!payRes.ok || !rzpPayment?.id || rzpPayment.id !== razorpayPaymentId || !rzpOrderRes.ok || !rzpOrder?.id || rzpOrder.id !== razorpayOrderId) {
      return jsonResponse(req, 502, {
        success: false,
        error: "Unable to verify payment status with Razorpay API.",
      });
    }

    // 4. Strictly validate Razorpay payment & order properties
    const paymentOrderId = String(rzpPayment.order_id || "").trim();
    const paymentAmount = Number(rzpPayment.amount);
    const paymentCurrency = String(rzpPayment.currency || "").trim().toUpperCase();
    const paymentStatus = String(rzpPayment.status || "").trim().toLowerCase();
    const orderNotesSellerId = String(rzpOrder?.notes?.seller_id || "").trim();
    const paymentNotesSellerId = String(rzpPayment?.notes?.seller_id || "").trim();

    if (paymentOrderId !== razorpayOrderId) {
      await safeLogFraud(supabaseAdmin, {
        user_id: sellerId,
        event_type: "payment_ownership_mismatch",
        severity: "critical",
        details: "Razorpay API payment.order_id does not match claimed razorpay_order_id.",
        metadata: { expected: razorpayOrderId, actual: paymentOrderId, payment_id: razorpayPaymentId },
      });
      return jsonResponse(req, 400, { success: false, error: "Payment order mismatch." });
    }

    if (
      orderNotesSellerId !== sellerId ||
      (paymentNotesSellerId && paymentNotesSellerId !== sellerId)
    ) {
      await safeLogFraud(supabaseAdmin, {
        user_id: sellerId,
        event_type: "payment_ownership_mismatch",
        severity: "critical",
        details: "Razorpay order/payment notes.seller_id mismatches authenticated user.",
        metadata: {
          order_notes_seller_id: orderNotesSellerId,
          payment_notes_seller_id: paymentNotesSellerId,
          auth_seller_id: sellerId,
        },
      });
      return jsonResponse(req, 403, { success: false, error: "Payment seller ownership mismatch." });
    }

    const orderAmount = Number(rzpOrder.amount);
    const orderCurrency = String(rzpOrder.currency || "").trim().toUpperCase();
    const orderStatus = String(rzpOrder.status || "").trim().toLowerCase();
    const amountPaid = Number(rzpOrder.amount_paid || 0);

    if (
      orderAmount !== MEMBERSHIP_AMOUNT_PAISE ||
      orderCurrency !== MEMBERSHIP_CURRENCY ||
      orderStatus !== "paid" ||
      amountPaid !== MEMBERSHIP_AMOUNT_PAISE ||
      Number(orderRow.amount_paise) !== MEMBERSHIP_AMOUNT_PAISE ||
      String(orderRow.currency || "").toUpperCase() !== MEMBERSHIP_CURRENCY ||
      paymentAmount !== MEMBERSHIP_AMOUNT_PAISE ||
      paymentCurrency !== MEMBERSHIP_CURRENCY
    ) {
      await safeLogFraud(supabaseAdmin, {
        user_id: sellerId,
        event_type: "unverified_payment_blocked",
        severity: "critical",
        details: "Blocked Razorpay membership payment with invalid amount or currency.",
        metadata: {
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: razorpayPaymentId,
          order_amount: orderAmount,
          order_currency: orderCurrency,
          payment_amount: paymentAmount,
          payment_currency: paymentCurrency,
        },
      });
      return jsonResponse(req, 400, {
        success: false,
        error: "Order/payment amount & currency must be exactly 99900 paise (₹999 INR).",
      });
    }

    if (Number(rzpPayment.amount_refunded || 0) > 0 || Boolean(rzpPayment.refund_status)) {
      return jsonResponse(req, 409, {
        success: false,
        error: "Payment has a refund recorded and cannot activate Seller Membership.",
      });
    }

    if (paymentStatus !== "captured" || rzpPayment.captured === false) {
      return jsonResponse(req, 409, {
        success: false,
        status: paymentStatus,
        error: `Payment is not captured yet (current status: ${paymentStatus}). Membership remains locked until capture is confirmed.`,
      });
    }

    const bankRrn =
      rzpPayment?.acquirer_data?.rrn ||
      rzpPayment?.acquirer_data?.upi_transaction_id ||
      rzpPayment?.acquirer_data?.bank_transaction_id ||
      null;

    // 5. Atomically verify, activate membership, log transaction & award ₹100 Seller referral bonus
    const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc(
      "verify_razorpay_seller_membership",
      {
        p_seller_id: sellerId,
        p_razorpay_order_id: razorpayOrderId,
        p_razorpay_payment_id: razorpayPaymentId,
        p_razorpay_signature: razorpaySignature,
        p_verification_source: "edge_hmac_checkout",
        p_payment_status: "captured",
        p_amount_paise: MEMBERSHIP_AMOUNT_PAISE,
        p_currency: MEMBERSHIP_CURRENCY,
        p_razorpay_event_id: null,
        p_gateway_method: rzpPayment.method || null,
        p_bank_rrn: bankRrn,
        p_raw_payload: rzpPayment,
      }
    );

    if (rpcErr || !rpcResult?.success) {
      console.error("razorpay-verify-payment RPC failure:", rpcErr || rpcResult?.error);
      return jsonResponse(req, 400, {
        success: false,
        error: "Payment verification could not be completed. Please contact support if money was deducted.",
      });
    }

    return jsonResponse(req, 200, {
      success: true,
      already_processed: Boolean(rpcResult.already_processed),
      membership_payment_id: rpcResult.membership_payment_id,
      seller_id: sellerId,
      referral_reward: rpcResult.referral_reward || null,
    });
  } catch (err) {
    console.error("razorpay-verify-payment internal error:", err);
    return jsonResponse(req, 500, { success: false, error: "Unexpected verification error. Please retry." });
  }
});
