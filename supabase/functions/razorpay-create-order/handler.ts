// ==============================================================================
// ClickBarry Edge Function Handler: razorpay-create-order
// File: supabase/functions/razorpay-create-order/handler.ts
// ==============================================================================

export const MEMBERSHIP_AMOUNT_INR = 999.0;
export const MEMBERSHIP_AMOUNT_PAISE = 99900;
export const MEMBERSHIP_CURRENCY = "INR";
export const OPEN_ORDER_REUSE_WINDOW_MS = 20 * 60 * 1000;
const SUPER_ADMIN_EMAIL = "gnetam108@gmail.com";

export const DEFAULT_ALLOWED_ORIGINS = [
  "https://clickbarry.com",
  "https://www.clickbarry.com",
  "http://localhost:3000",
  "http://localhost:5173",
];

const AI_STUDIO_PREVIEW_HOST_REGEX = /^ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i;

export interface CreateOrderDeps {
  getEnv: (name: string) => string | undefined;
  createSupabaseAdmin: (url: string, serviceRoleKey: string) => any;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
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

export function getAllowlist(getEnv: (name: string) => string | undefined): string[] {
  const configured = (getEnv("ALLOWED_ORIGINS") || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_ALLOWED_ORIGINS;
}

export function getCorsHeaders(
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

export async function handleCreateOrder(req: Request, deps: CreateOrderDeps): Promise<Response> {
  const { getEnv, createSupabaseAdmin } = deps;
  const fetchFn = deps.fetchImpl || fetch;
  const nowMs = deps.nowMs || (() => Date.now());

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

    // Optional request body check: reject tampered client amount/currency overrides cleanly
    let parsedBody: Record<string, unknown> | null = null;
    try {
      const rawText = await req.text();
      if (rawText.trim()) {
        parsedBody = JSON.parse(rawText);
      }
    } catch {
      return jsonResponse(req, getEnv, 400, { success: false, error: "Invalid JSON request body." });
    }

    if (parsedBody) {
      if (
        parsedBody.amount !== undefined &&
        Number(parsedBody.amount) !== MEMBERSHIP_AMOUNT_INR &&
        Number(parsedBody.amount) !== MEMBERSHIP_AMOUNT_PAISE
      ) {
        return jsonResponse(req, getEnv, 400, {
          success: false,
          error: "Fixed Seller Lifetime Pass amount is ₹999 INR.",
        });
      }
      if (
        parsedBody.amount_paise !== undefined &&
        Number(parsedBody.amount_paise) !== MEMBERSHIP_AMOUNT_PAISE
      ) {
        return jsonResponse(req, getEnv, 400, {
          success: false,
          error: "Fixed Seller Lifetime Pass amount is 99900 paise (₹999 INR).",
        });
      }
      if (
        parsedBody.currency !== undefined &&
        String(parsedBody.currency).trim().toUpperCase() !== MEMBERSHIP_CURRENCY
      ) {
        return jsonResponse(req, getEnv, 400, {
          success: false,
          error: "Seller Lifetime Pass supports INR currency only.",
        });
      }
    }

    const supabaseAdmin = createSupabaseAdmin(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !userData?.user) {
      return jsonResponse(req, getEnv, 401, { success: false, error: "Invalid or expired user session." });
    }

    const sellerId = userData.user.id;
    const authEmail = String(userData.user.email || "").trim().toLowerCase();

    if (
      parsedBody?.seller_id !== undefined &&
      String(parsedBody.seller_id).trim() !== "" &&
      String(parsedBody.seller_id).trim() !== sellerId
    ) {
      return jsonResponse(req, getEnv, 403, {
        success: false,
        error: "Authenticated seller identity mismatch.",
      });
    }

    // Fetch seller profile using select("*") so lean live profiles without `role`/`status` never fail
    const { data: profile, error: profileErr } = await supabaseAdmin
      .from("profiles")
      .select("*")
      .eq("id", sellerId)
      .single();

    if (profileErr || !profile) {
      return jsonResponse(req, getEnv, 404, { success: false, error: "Seller profile not found." });
    }

    const profileStatus =
      typeof profile.status === "string" ? profile.status.trim().toLowerCase() : "active";
    if (profileStatus !== "active") {
      return jsonResponse(req, getEnv, 403, { success: false, error: "Account is suspended." });
    }

    const dbRole = typeof profile.role === "string" ? profile.role.trim().toLowerCase() : "";
    const metaRole =
      typeof userData.user.user_metadata?.role === "string"
        ? userData.user.user_metadata.role.trim().toLowerCase()
        : "";
    const effectiveRole = dbRole || metaRole;

    if (
      effectiveRole === "affiliate" ||
      effectiveRole === "admin" ||
      (effectiveRole && effectiveRole !== "seller") ||
      (!effectiveRole && authEmail === SUPER_ADMIN_EMAIL)
    ) {
      return jsonResponse(req, getEnv, 403, {
        success: false,
        error: "Only Seller accounts may purchase the ₹999 Lifetime Pass.",
      });
    }

    if (profile.subscription_status === "active" && profile.seller_verified === true) {
      return jsonResponse(req, getEnv, 409, {
        success: false,
        already_paid: true,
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
      return jsonResponse(req, getEnv, 409, {
        success: false,
        already_paid: true,
        order_id: capturedPayment.razorpay_order_id,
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
      const isFresh =
        Number.isFinite(createdAtMs) && nowMs() - createdAtMs < OPEN_ORDER_REUSE_WINDOW_MS;

      if (isFresh) {
        try {
          const checkOrderRes = await fetchFn(
            `https://api.razorpay.com/v1/orders/${encodeURIComponent(recentOpenOrder.razorpay_order_id)}`,
            {
              method: "GET",
              headers: { Authorization: `Basic ${basicAuth}` },
            }
          );
          if (checkOrderRes.ok) {
            const existingRzpOrder = await checkOrderRes.json();
            const existingOrderStatus = String(existingRzpOrder?.status || "").toLowerCase();

            if (
              existingOrderStatus === "paid" ||
              Number(existingRzpOrder?.amount_paid || 0) >= MEMBERSHIP_AMOUNT_PAISE
            ) {
              return jsonResponse(req, getEnv, 409, {
                success: false,
                already_paid: true,
                order_id: recentOpenOrder.razorpay_order_id,
                error:
                  "Payment has already been completed on your existing order. Please refresh your membership status.",
              });
            }

            if (
              (existingOrderStatus === "created" || existingOrderStatus === "attempted") &&
              Number(existingRzpOrder?.amount) === MEMBERSHIP_AMOUNT_PAISE &&
              String(existingRzpOrder?.currency || "").toUpperCase() === MEMBERSHIP_CURRENCY &&
              String(existingRzpOrder?.notes?.seller_id || "") === sellerId
            ) {
              return jsonResponse(req, getEnv, 200, {
                success: true,
                reused_order: true,
                is_test_mode: RAZORPAY_KEY_ID.startsWith("rzp_test_"),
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
      } else {
        // Expire stale open order intent before creating a fresh order
        await supabaseAdmin
          .from("seller_membership_payments")
          .update({
            status: "cancelled",
            failure_reason: "Expired unpaid checkout order replaced by new attempt.",
          })
          .eq("id", recentOpenOrder.id)
          .in("status", ["created", "pending"]);
      }
    }

    // Create a server-authoritative ₹999 (99900 paise INR) Razorpay order
    const receipt = `cb_pass_${sellerId.replace(/-/g, "").slice(0, 12)}_${nowMs()}`.slice(0, 40);

    const rzpRes = await fetchFn("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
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
      return jsonResponse(req, getEnv, 502, {
        success: false,
        error: "Unable to create Razorpay order right now. Please try again.",
      });
    }

    if (
      Number(rzpOrder.amount) !== MEMBERSHIP_AMOUNT_PAISE ||
      String(rzpOrder.currency).toUpperCase() !== MEMBERSHIP_CURRENCY
    ) {
      return jsonResponse(req, getEnv, 502, {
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
        seller_name: profile.full_name || userData.user.user_metadata?.full_name || null,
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
      return jsonResponse(req, getEnv, 500, {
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
    return jsonResponse(req, getEnv, 200, {
      success: true,
      reused_order: false,
      is_test_mode: RAZORPAY_KEY_ID.startsWith("rzp_test_"),
      key_id: RAZORPAY_KEY_ID,
      order_id: rzpOrder.id,
      amount: MEMBERSHIP_AMOUNT_INR,
      amount_paise: MEMBERSHIP_AMOUNT_PAISE,
      currency: MEMBERSHIP_CURRENCY,
      seller_id: sellerId,
    });
  } catch {
    return jsonResponse(req, getEnv, 500, {
      success: false,
      error: "Unexpected server error creating payment order.",
    });
  }
}
