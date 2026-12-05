// ==============================================================================
// ClickBarry Supabase Edge Function: razorpay-webhook
// File: supabase/functions/razorpay-webhook/index.ts
// ==============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleWebhook } from "./handler.ts";

Deno.serve((req: Request) =>
  handleWebhook(req, {
    getEnv: (name: string) => Deno.env.get(name),
    createSupabaseAdmin: (url: string, serviceRoleKey: string) =>
      createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
  })
);
