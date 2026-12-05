// ==============================================================================
// ClickBarry Edge Function Handler: razorpay-verify-payment
// File: supabase/functions/razorpay-verify-payment/handler.ts
// ==============================================================================

export const MEMBERSHIP_AMOUNT_PAISE = 99900;
export const MEMBERSHIP_CURRENCY = "INR";
export const ORDER_ID_REGEX = /^order_[A-Za-z0-9]+$/;
export const PAYMENT_ID_REGEX = /^pay_[A-Za-z0-9]+$/;
export const HEX_SIG_REGEX = /^[a-fA-F0-9]{64}$/;

export const DEFAULT_ALLOWED_ORIGINS = [
  "https://clickbarry.com",
  "https://www.clickbarry.com",
  "http://localhost:3000",
  "http://localhost:5173",
];

const AI_STUDIO_PREVIEW_HOST_REGEX = /^ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i;

export interface VerifyPaymentDeps {
  getEnv: (name: string) => string | undefined;
  createSupabaseAdmin: (url: string, serviceRoleKey: string) => any;
  fetchImpl?: typeof fetch;
}

export function isAllowedOrigin(origin: string, allowlist: string[]): boolean {
  if (!origin) return false;
  if (allowlist.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "https:" && AI_STUDIO_PREVIEW_HOST_REGEX.test(parsed.hostname);
  } catch {
    return false;
  }
}

function getAllowlist(getEnv: (name: string) => string | undefined): string[] {
  const configured = (getEnv("ALLOWED_ORIGINS") || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_ALLOWED_ORIGINS;
}

function getCorsHeaders(
  req: Request,
  getEnv: (name: string) => string | undefined
): Record<string, string> {
  const reqOrigin = req.headers.get("origin") || "";
  const allowlist = getAllowlist(getEnv);
  const isAllowed = isAllowedOrigin(reqOrigin, allowlist);

  return {
    "Access-Control-Allow-Origin": isAllowed ? reqOrigin : allowlist[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(
  req: Request,
  getEnv: (name: string) => string | undefined,
  status: number,
  body: Record<string, unknown>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getCorsHeaders(req, getEnv),
      "Content-Type": "application/json",
    },
  });
}

export async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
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

export async function handleVerifyPayment(req: Request, deps: VerifyPaymentDeps): Promise<Response> {
  const { getEnv, createSupabaseAdmin } = deps;
  const fetchFn = deps.fetchImpl || fetch;

  const reqOrigin = req.headers.get("origin") || "";
  const allowlist = getAllowlist(getEnv);
  if (reqOrigin && !isAllowedOrigin(reqOrigin, allowlist)) {
    return jsonResponse(req, getEnv, 403, { success: false, error: "Origin not allowed." });
  }

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: getCorsHeaders(req, getEnv) });
  }

  if (req.method !== "POST") {
    return jsonResponse(req, getEnv, 405, { success: false, error: "Method not allowed" });
  }

  try {
    const SUPABASE_URL = getEnv("SUPABASE_URL") || "";
    const SUPABASE_SERVICE_ROLE_KEY = getEnv("SUPABASE_SERVICE_ROLE_KEY") || "";
    const RAZORPAY_KEY_ID = getEnv("RAZORPAY_KEY_ID") || "";
    const RAZORPAY_KEY_SECRET = getEnv("RAZORPAY_KEY_SECRET") || "";

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return jsonResponse(req, getEnv, 500, {
        success: false,
        error: "Server payment configuration incomplete.",
      });
    }

    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return jsonResponse(req, getEnv, 401, { success: false, error: "Authorization token required." });
    }

    const supabaseAdmin = createSupabaseAdmin(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !userData?.user) {
      return jsonResponse(req, getEnv, 401, { success: false, error: "Invalid or expired user session." });
    }

    const sellerId = userData.user.id;

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return jsonResponse(req, getEnv, 400, { success: false, error: "Invalid JSON request body." });
    }

    const action = String(body?.action || "verify_checkout").trim();
    const basicAuth = btoa(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`);

    // Optional Server Order Reconciliation ("Already Paid? Refresh Verification Status") & failure recording
    if (action === "reconcile_order" || action === "record_failure") {
      const requestedOrderId = String(body?.razorpay_order_id || "").trim();
      if (requestedOrderId && !ORDER_ID_REGEX.test(requestedOrderId)) {
        return jsonResponse(req, getEnv, 400, {
          success: false,
          error: "Invalid Razorpay order ID format.",
        });
      }
      if (action === "record_failure" && !requestedOrderId) {
        return jsonResponse(req, getEnv, 400, {
          success: false,
          error: "razorpay_order_id is required.",
        });
      }

      const orderQuery = requestedOrderId
        ? supabaseAdmin
            .from("seller_membership_payments")
            .select(
              "id, seller_id, razorpay_order_id, razorpay_payment_id, signature_verified, status, amount_paise, currency"
            )
            .eq("seller_id", sellerId)
            .eq("payment_gateway", "razorpay")
            .eq("razorpay_order_id", requestedOrderId)
            .maybeSingle()
        : supabaseAdmin
            .from("seller_membership_payments")
            .select(
              "id, seller_id, razorpay_order_id, razorpay_payment_id, signature_verified, status, amount_paise, currency"
            )
            .eq("seller_id", sellerId)
            .eq("payment_gateway", "razorpay")
            .not("razorpay_order_id", "is", null)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();

      const { data: targetOrder, error: targetErr } = await orderQuery;
      if (targetErr || !targetOrder?.razorpay_order_id) {
        return jsonResponse(req, getEnv, 404, {
          success: false,
          error: "No Razorpay order record found for this account yet.",
        });
      }

      if (targetOrder.status === "refunded") {
        return jsonResponse(req, getEnv, 409, {
          success: false,
          error: "This membership order has been refunded and cannot be reactivated.",
        });
      }

      if (targetOrder.status === "captured" && targetOrder.signature_verified) {
        return jsonResponse(req, getEnv, 200, {
          success: true,
          already_processed: true,
          membership_payment_id: targetOrder.id,
          seller_id: sellerId,
        });
      }

      const [liveOrderRes, orderPaymentsRes] = await Promise.all([
        fetchFn(
          `https://api.razorpay.com/v1/orders/${encodeURIComponent(targetOrder.razorpay_order_id)}`,
          { method: "GET", headers: { Authorization: `Basic ${basicAuth}` } }
        ),
        fetchFn(
          `https://api.razorpay.com/v1/orders/${encodeURIComponent(targetOrder.razorpay_order_id)}/payments`,
          { method: "GET", headers: { Authorization: `Basic ${basicAuth}` } }
        ),
      ]);

      const liveOrder = await liveOrderRes.json();
      const orderPaymentsJson = await orderPaymentsRes.json();
      if (!liveOrderRes.ok || !liveOrder?.id || !orderPaymentsRes.ok) {
        return jsonResponse(req, getEnv, 502, {
          success: false,
          error: "Unable to query Razorpay API for order status.",
        });
      }

      const orderNotesSellerId = String(liveOrder?.notes?.seller_id || "").trim();
      if (orderNotesSellerId !== sellerId) {
        return jsonResponse(req, getEnv, 403, { success: false, error: "Order ownership mismatch." });
      }

      if (
        Number(liveOrder?.amount) !== MEMBERSHIP_AMOUNT_PAISE ||
        String(liveOrder?.currency || "").trim().toUpperCase() !== MEMBERSHIP_CURRENCY
      ) {
        return jsonResponse(req, getEnv, 400, {
          success: false,
          error: "Order amount & currency must be exactly 99900 paise (₹999 INR).",
        });
      }

      const items: any[] = Array.isArray(orderPaymentsJson?.items) ? orderPaymentsJson.items : [];
      const capturedPay = items.find(
        (p) =>
          String(p?.status || "").toLowerCase() === "captured" &&
          p?.captured !== false &&
          Number(p?.amount) === MEMBERSHIP_AMOUNT_PAISE &&
          String(p?.currency || "").toUpperCase() === MEMBERSHIP_CURRENCY &&
          Number(p?.amount_refunded || 0) === 0 &&
          !p?.refund_status &&
          (!p?.notes?.seller_id || String(p.notes.seller_id).trim() === sellerId)
      );

      if (capturedPay?.id) {
        const verifiedSig = await computeHmacSha256Hex(
          RAZORPAY_KEY_SECRET,
          `${targetOrder.razorpay_order_id}|${capturedPay.id}`
        );
        const bankRrn =
          capturedPay?.acquirer_data?.rrn ||
          capturedPay?.acquirer_data?.upi_transaction_id ||
          capturedPay?.acquirer_data?.bank_transaction_id ||
          null;

        const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc(
          "verify_razorpay_seller_membership",
          {
            p_seller_id: sellerId,
            p_razorpay_order_id: targetOrder.razorpay_order_id,
            p_razorpay_payment_id: capturedPay.id,
            p_razorpay_signature: verifiedSig,
            p_verification_source: "edge_hmac_checkout",
            p_payment_status: "captured",
            p_amount_paise: MEMBERSHIP_AMOUNT_PAISE,
            p_currency: MEMBERSHIP_CURRENCY,
            p_razorpay_event_id: null,
            p_gateway_method: capturedPay.method || null,
            p_bank_rrn: bankRrn,
            p_raw_payload: capturedPay,
          }
        );

        if (rpcErr || !rpcResult?.success) {
          return jsonResponse(req, getEnv, 400, {
            success: false,
            error: "Database payment reconciliation failed.",
          });
        }

        return jsonResponse(req, getEnv, 200, {
          success: true,
          reconciled: true,
          already_processed: Boolean(rpcResult.already_processed),
          membership_payment_id: rpcResult.membership_payment_id,
          seller_id: sellerId,
        });
      }

      const requestedFailedPayId = String(body?.razorpay_payment_id || "").trim();
      const validFailedPayId = PAYMENT_ID_REGEX.test(requestedFailedPayId) ? requestedFailedPayId : "";
      const failedPay =
        items.find(
          (p) =>
            validFailedPayId &&
            p?.id === validFailedPayId &&
            String(p?.status || "").toLowerCase() === "failed"
        ) || items.find((p) => String(p?.status || "").toLowerCase() === "failed");

      if (failedPay || action === "record_failure") {
        const failureReason = String(
          failedPay?.error_description ||
            failedPay?.error_reason ||
            body?.error_description ||
            "Payment failed or was cancelled."
        ).slice(0, 300);
        const failPayId = failedPay?.id || (validFailedPayId || null);

        await supabaseAdmin
          .from("seller_membership_payments")
          .update({
            status: "failed",
            razorpay_payment_id: failPayId,
            failure_reason: failureReason,
            raw_gateway_response: failedPay || liveOrder,
          })
          .eq("id", targetOrder.id)
          .not("status", "in", '("captured","refunded")');

        if (failPayId) {
          await supabaseAdmin
            .from("razorpay_transactions")
            .insert({
              membership_payment_id: targetOrder.id,
              seller_id: sellerId,
              razorpay_order_id: targetOrder.razorpay_order_id,
              razorpay_payment_id: failPayId,
              event_type: "payment_failed",
              status: "failed",
              amount: 999.0,
              amount_paise: MEMBERSHIP_AMOUNT_PAISE,
              currency: MEMBERSHIP_CURRENCY,
              signature_verified: false,
              verification_source: "edge_hmac_checkout",
              raw_payload: failedPay || liveOrder,
            })
            .then(({ error }: any) => {
              if (error && error.code !== "23505") {
                console.warn("razorpay_transactions payment_failed warning:", error.message);
              }
            });
        }

        if (action === "record_failure") {
          return jsonResponse(req, getEnv, 200, {
            success: true,
            recorded_failure: true,
            payment_status: "failed",
            failure_reason: failureReason,
          });
        }

        return jsonResponse(req, getEnv, 409, {
          success: false,
          payment_status: "failed",
          error: `Last payment attempt failed (${failureReason}). Please retry payment.`,
        });
      }

      return jsonResponse(req, getEnv, 409, {
        success: false,
        pending: true,
        payment_status: String(liveOrder.status || "created"),
        error:
          "No captured ₹999 payment was found for this order yet. Complete checkout or retry payment.",
      });
    }

    const razorpayOrderId = String(body?.razorpay_order_id || "").trim();
    const razorpayPaymentId = String(body?.razorpay_payment_id || "").trim();
    const razorpaySignature = String(body?.razorpay_signature || "").trim();

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return jsonResponse(req, getEnv, 400, {
        success: false,
        error: "Missing razorpay_order_id, razorpay_payment_id, or razorpay_signature.",
      });
    }

    if (
      !ORDER_ID_REGEX.test(razorpayOrderId) ||
      !PAYMENT_ID_REGEX.test(razorpayPaymentId) ||
      !HEX_SIG_REGEX.test(razorpaySignature)
    ) {
      return jsonResponse(req, getEnv, 400, {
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
      return jsonResponse(req, getEnv, 400, {
        success: false,
        error: "Invalid Razorpay payment signature.",
      });
    }

    // 2. Verify server-created order ownership & amount/currency before querying Razorpay API
    const { data: orderRow, error: orderErr } = await supabaseAdmin
      .from("seller_membership_payments")
      .select(
        "id, seller_id, razorpay_order_id, razorpay_payment_id, signature_verified, status, amount_paise, currency"
      )
      .eq("razorpay_order_id", razorpayOrderId)
      .maybeSingle();

    if (orderErr || !orderRow) {
      return jsonResponse(req, getEnv, 404, {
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
      return jsonResponse(req, getEnv, 403, {
        success: false,
        error: "Order ownership mismatch.",
      });
    }

    if (
      Number(orderRow.amount_paise) !== MEMBERSHIP_AMOUNT_PAISE ||
      String(orderRow.currency || "").toUpperCase() !== MEMBERSHIP_CURRENCY
    ) {
      return jsonResponse(req, getEnv, 400, {
        success: false,
        error: "Order record failed ₹999 INR verification.",
      });
    }

    if (orderRow.status === "refunded") {
      return jsonResponse(req, getEnv, 409, {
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
      return jsonResponse(req, getEnv, 409, {
        success: false,
        error: "Payment ID is already linked to another order.",
      });
    }

    // 3. Fetch actual live payment & order from Razorpay API
    const [payRes, rzpOrderRes] = await Promise.all([
      fetchFn(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`, {
        method: "GET",
        headers: { Authorization: `Basic ${basicAuth}` },
      }),
      fetchFn(`https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`, {
        method: "GET",
        headers: { Authorization: `Basic ${basicAuth}` },
      }),
    ]);

    const rzpPayment = await payRes.json();
    const rzpOrder = await rzpOrderRes.json();

    if (!payRes.ok || !rzpPayment?.id || !rzpOrderRes.ok || !rzpOrder?.id) {
      return jsonResponse(req, getEnv, 502, {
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
      return jsonResponse(req, getEnv, 400, { success: false, error: "Payment order mismatch." });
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
      return jsonResponse(req, getEnv, 403, {
        success: false,
        error: "Payment seller ownership mismatch.",
      });
    }

    const orderAmount = Number(rzpOrder.amount);
    const orderCurrency = String(rzpOrder.currency || "").trim().toUpperCase();

    if (
      orderAmount !== MEMBERSHIP_AMOUNT_PAISE ||
      orderCurrency !== MEMBERSHIP_CURRENCY ||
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
      return jsonResponse(req, getEnv, 400, {
        success: false,
        error: "Order/payment amount & currency must be exactly 99900 paise (₹999 INR).",
      });
    }

    if (Number(rzpPayment.amount_refunded || 0) > 0 || Boolean(rzpPayment.refund_status)) {
      return jsonResponse(req, getEnv, 409, {
        success: false,
        error: "Payment has a refund recorded and cannot activate Seller Membership.",
      });
    }

    if (paymentStatus !== "captured" || rzpPayment.captured === false) {
      return jsonResponse(req, getEnv, 409, {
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

    // 5. Atomically verify payment and activate membership in PostgreSQL transaction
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
      return jsonResponse(req, getEnv, 400, {
        success: false,
        error: rpcResult?.error || "Database payment verification failed.",
      });
    }

    return jsonResponse(req, getEnv, 200, {
      success: true,
      already_processed: Boolean(rpcResult.already_processed),
      membership_payment_id: rpcResult.membership_payment_id,
      seller_id: sellerId,
      referral_reward: rpcResult.referral_reward || null,
    });
  } catch {
    return jsonResponse(req, getEnv, 500, {
      success: false,
      error: "Unexpected verification error. Please retry status refresh.",
    });
  }
}
