// ==============================================================================
// ClickBarry Supabase Edge Function: payu-checkout (RETIRED)
// File: supabase/functions/payu-checkout/index.ts
// PayU checkout has been retired and replaced by server-verified Razorpay
// Edge Functions: razorpay-create-order, razorpay-verify-payment, razorpay-webhook.
// ==============================================================================

Deno.serve((_req: Request) => {
  return new Response(
    JSON.stringify({
      success: false,
      error: "PayU checkout has been retired. Use Razorpay Edge Functions (razorpay-create-order / razorpay-verify-payment).",
    }),
    {
      status: 410,
      headers: { "Content-Type": "application/json" },
    }
  );
});
