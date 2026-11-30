// ==============================================================================
// ClickBarry Supabase Edge Function: razorpay-create-order
// File: supabase/functions/razorpay-create-order/index.ts
// Creates (or safely reuses an unpaid open) ₹999 (99900 paise, INR) Razorpay Order
// for an authenticated Seller and logs the unverified order intent.
// ==============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MEMBERSHIP_AMOUNT_INR = 999.0;
const MEMBERSHIP_AMOUNT_PAISE = 99900;
const MEMBERSHIP_CURRENCY = "INR";
const OPEN_ORDER_REUSE_WINDOW_MS = 20 * 60 * 1000;

const DEFAULT_ALLOWED_ORIGINS = [
  "https://clickbarry.com",
  "https://www.clickbarry.com",
  "http://localhost:3000",
  "http://localhost:5173",
];

function isAllowedOrigin(origin: string, allowlist: string[]): boolean {
  if (!origin) return false;
  if (allowlist.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "https:" && parsed.hostname.endsWith(".run.app");
  } catch {
    return false;
  }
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

    // Fetch seller profile & verify eligibility
    const { data: profile, error: profileErr } = await supabaseAdmin
      .from("profiles")
      .select("id, email, full_name, role, status, subscription_status, seller_verified")
      .eq("id", sellerId)
      .single();

    if (profileErr || !profile) {
      return jsonResponse(req, 404, { success: false, error: "Seller profile not found." });
    }

    if (profile.status !== "active") {
      return jsonResponse(req, 403, { success: false, error: "Account is suspended." });
    }

    if (profile.role !== "seller") {
      return jsonResponse(req, 403, {
        success: false,
        error: "Only Seller accounts may purchase the ₹999 Lifetime Pass.",
      });
    }

    if (profile.subscription_status === "active" && profile.seller_verified === true) {
      return jsonResponse(req, 409, {
        success: false,
        error: "Seller ₹999 Lifetime Membership is already active.",
      });
    }

    // Prevent creating new orders if a captured payment already exists
    const { data: capturedPayment } = await supabaseAdmin
      .from("seller_membership_payments")
      .select("id, razorpay_order_id, razorpay_payment_id")
      .eq("seller_id", sellerId)
      .eq("status", "captured")
      .eq("signature_verified", true)
      .limit(1)
      .maybeSingle();

    if (capturedPayment) {
      return jsonResponse(req, 409, {
        success: false,
        error: "A verified ₹999 membership payment already exists for this account.",
      });
    }

    const basicAuth = btoa(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`);

    // Reuse an open, recent ₹999 order if still unpaid on Razorpay API (prevents duplicate orders/double charges)
    const { data: recentOpenOrder } = await supabaseAdmin
      .from("seller_membership_payments")
      .select("id, razorpay_order_id, status, amount_paise, currency, created_at")
      .eq("seller_id", sellerId)
      .eq("payment_gateway", "razorpay")
      .in("status", ["created", "pending"])
      .not("razorpay_order_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (recentOpenOrder?.razorpay_order_id) {
      const createdAtMs = new Date(recentOpenOrder.created_at).getTime();
      const isFresh = Number.isFinite(createdAtMs) && Date.now() - createdAtMs < OPEN_ORDER_REUSE_WINDOW_MS;

      if (isFresh) {
        try {
          const checkOrderRes = await fetch(
            `https://api.razorpay.com/v1/orders/${encodeURIComponent(recentOpenOrder.razorpay_order_id)}`,
            {
              method: "GET",
              headers: { "Authorization": `Basic ${basicAuth}` },
            }
          );
          if (checkOrderRes.ok) {
            const existingRzpOrder = await checkOrderRes.json();
            const existingOrderStatus = String(existingRzpOrder?.status || "").toLowerCase();

            if (existingOrderStatus === "paid" || Number(existingRzpOrder?.amount_paid || 0) >= MEMBERSHIP_AMOUNT_PAISE) {
              return jsonResponse(req, 409, {
                success: false,
                already_paid: true,
                order_id: recentOpenOrder.razorpay_order_id,
                error: "Payment has already been completed on your existing order. Please refresh your membership status.",
              });
            }

            if (
              (existingOrderStatus === "created" || existingOrderStatus === "attempted") &&
              Number(existingRzpOrder?.amount) === MEMBERSHIP_AMOUNT_PAISE &&
              String(existingRzpOrder?.currency || "").toUpperCase() === MEMBERSHIP_CURRENCY &&
              String(existingRzpOrder?.notes?.seller_id || "") === sellerId
            ) {
              return jsonResponse(req, 200, {
                success: true,
                reused_order: true,
                key_id: RAZORPAY_KEY_ID,
                order_id: existingRzpOrder.id,
                amount: MEMBERSHIP_AMOUNT_INR,
                amount_paise: MEMBERSHIP_AMOUNT_PAISE,
                currency: MEMBERSHIP_CURRENCY,
                seller_id: sellerId,
              });
            }
          }
        } catch {
          // If Razorpay check fails transiently, fall through to create a fresh order cleanly
        }
      }
    }

    // Create a server-authoritative ₹999 (99900 paise INR) Razorpay order
    const receipt = `cb_pass_${sellerId.replace(/-/g, "").slice(0, 12)}_${Date.now()}`.slice(0, 40);

    const rzpRes = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        "Authorization": `Basic ${basicAuth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: MEMBERSHIP_AMOUNT_PAISE,
        currency: MEMBERSHIP_CURRENCY,
        receipt,
        notes: {
          seller_id: sellerId,
          seller_email: profile.email || userData.user.email || "",
          purpose: "clickbarry_seller_lifetime_membership",
        },
      }),
    });

    const rzpOrder = await rzpRes.json();
    if (!rzpRes.ok || !rzpOrder?.id) {
      return jsonResponse(req, 502, {
        success: false,
        error: rzpOrder?.error?.description || "Failed to create Razorpay order.",
      });
    }

    if (
      Number(rzpOrder.amount) !== MEMBERSHIP_AMOUNT_PAISE ||
      String(rzpOrder.currency).toUpperCase() !== MEMBERSHIP_CURRENCY
    ) {
      return jsonResponse(req, 502, {
        success: false,
        error: "Razorpay order amount/currency mismatch.",
      });
    }

    // Record unverified order intent in seller_membership_payments
    const { data: intentRow, error: insertErr } = await supabaseAdmin
      .from("seller_membership_payments")
      .insert({
        seller_id: sellerId,
        seller_email: profile.email || userData.user.email || "",
        seller_name: profile.full_name || null,
        payment_gateway: "razorpay",
        razorpay_order_id: rzpOrder.id,
        signature_verified: false,
        amount: MEMBERSHIP_AMOUNT_INR,
        amount_paise: MEMBERSHIP_AMOUNT_PAISE,
        currency: MEMBERSHIP_CURRENCY,
        status: "created",
        raw_gateway_response: rzpOrder,
      })
      .select("id")
      .single();

    if (insertErr || !intentRow) {
      return jsonResponse(req, 500, {
        success: false,
        error: "Failed to persist payment order record.",
      });
    }

    // Append immutable audit trail entry
    const { error: txAuditErr } = await supabaseAdmin.from("razorpay_transactions").insert({
      membership_payment_id: intentRow.id,
      seller_id: sellerId,
      razorpay_order_id: rzpOrder.id,
      event_type: "order_created",
      status: "created",
      amount: MEMBERSHIP_AMOUNT_INR,
      amount_paise: MEMBERSHIP_AMOUNT_PAISE,
      currency: MEMBERSHIP_CURRENCY,
      signature_verified: false,
      verification_source: "edge_order_create",
      raw_payload: rzpOrder,
    });
    if (txAuditErr && txAuditErr.code !== "23505") {
      console.warn("razorpay_transactions order_created audit warning:", txAuditErr.message);
    }

    // Return ONLY safe public fields (never RAZORPAY_KEY_SECRET)
    return jsonResponse(req, 200, {
      success: true,
      reused_order: false,
      key_id: RAZORPAY_KEY_ID,
      order_id: rzpOrder.id,
      amount: MEMBERSHIP_AMOUNT_INR,
      amount_paise: MEMBERSHIP_AMOUNT_PAISE,
      currency: MEMBERSHIP_CURRENCY,
      seller_id: sellerId,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected server error";
    return jsonResponse(req, 500, { success: false, error: message });
  }
});
