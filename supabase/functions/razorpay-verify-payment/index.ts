// ==============================================================================
// ClickBarry Supabase Edge Function: razorpay-verify-payment
// File: supabase/functions/razorpay-verify-payment/index.ts
// ==============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleVerifyPayment } from "./handler.ts";

Deno.serve((req: Request) =>
  handleVerifyPayment(req, {
    getEnv: (name: string) => Deno.env.get(name),
    createSupabaseAdmin: (url: string, serviceRoleKey: string) =>
      createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
  })
);
