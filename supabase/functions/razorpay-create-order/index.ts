// ==============================================================================
// ClickBarry Supabase Edge Function: razorpay-create-order
// File: supabase/functions/razorpay-create-order/index.ts
// ==============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleCreateOrder } from "./handler.ts";

Deno.serve((req: Request) =>
  handleCreateOrder(req, {
    getEnv: (name: string) => Deno.env.get(name),
    createSupabaseAdmin: (url: string, serviceRoleKey: string) =>
      createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
  })
);
