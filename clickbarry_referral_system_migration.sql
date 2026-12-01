-- ==============================================================================
-- CLICKBARRY: COMPLETE REFERRAL SYSTEM MIGRATION (ADDITIVE, IDEMPOTENT & RAZORPAY-READY)
-- File: clickbarry_referral_system_migration.sql
-- Target Supabase Project: xhkverrkjhfqrvqraafb
--
-- Security, Accounting & Integrity Guarantees:
-- 1. Referral Net Earnings:
--    - Affiliate referrals pay 10% of actual eligible net commission earnings
--      (commission_records.commission_amount). The 5% withdrawal fee is NEVER
--      deducted during referral calculation (it applies only on actual withdrawals).
--    - Seller referrals pay 10% of actual seller_net_amount after affiliate
--      commission and the 15% platform fee.
-- 2. Surgical RLS Hardening & Existing Policy Preservation:
--    - Preserves all non-conflicting existing ClickBarry RLS policies across every table.
--    - Drops and replaces ONLY specifically identified conflicting/permissive policies
--      (with zero blanket dynamic loops and zero system catalog queries).
-- 3. Additive & Non-Destructive Constraint Inspection:
--    - Inspects information_schema.table_constraints and information_schema.check_constraints
--      and NEVER executes DROP CONSTRAINT (dynamic or static).
--    - Preserves products_status_check and all existing constraints intact; if any existing
--      constraint conflicts with required schema values, raises an exception and stops.
--    - Adds a named constraint only when its exact constraint name and equivalent check are missing.
-- 4. Website Settings Preservation:
--    - Uses ON CONFLICT (id) DO NOTHING so admin-configured values (especially
--      referral_revenue_basis, platform_fee_percentage, withdrawal_fee_percentage)
--      are NEVER overwritten.
-- 5. Razorpay Server-Side Security (Zero PayU assumptions):
--    - Only a trusted server-side Edge Function (service_role) verifying HMAC-SHA256
--      with RAZORPAY_KEY_SECRET may invoke verify_razorpay_seller_membership().
--    - Never accepts a client-provided signature_verified boolean.
--    - Enforces amount_paise = 99900 (₹999.00 INR), captured status, webhook event
--      deduplication (razorpay_event_id), order ownership, payment ownership, and
--      duplicate membership activation protection.
--    - ₹100 Seller referral bonus triggers ONLY after verified Razorpay ₹999 capture
--      and active Seller membership. No manual profiles.subscription_status trigger.
-- 6. Wallet & Ledger Reconciliation (No Silent Clamping):
--    - Tracks unrecovered shortfalls explicitly via clawback_deficit_balance,
--      logs discrepancies to admin_audit_logs & referral_fraud_logs, reconciles
--      withdrawal reservations/settlements/releases, and guards referral_commissions
--      status transitions (reversed is terminal).
-- 7. Hardened Super Admin Authorization:
--    - public.is_admin() strictly checks auth.users for confirmed owner account
--      gnetam108@gmail.com (email_confirmed_at IS NOT NULL).
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. HARDENED SUPER ADMIN AUTHORIZATION (gnetam108@gmail.com ONLY)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL DEFAULT 'super_admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'super_admin',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Only the explicitly configured, email-confirmed owner account is Admin.
-- Never trusts mutable profiles.role, arbitrary admin_users rows, or unverified JWT claims.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = v_uid
      AND LOWER(TRIM(COALESCE(u.email, ''))) = 'gnetam108@gmail.com'
      AND u.email_confirmed_at IS NOT NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;

-- Ensure configured Super Admin is recorded in admin_users if already registered (idempotent)
DO $$
BEGIN
  INSERT INTO public.admin_users (id, email, role)
  SELECT u.id, LOWER(TRIM(u.email)), 'super_admin'
  FROM auth.users u
  WHERE LOWER(TRIM(COALESCE(u.email, ''))) = 'gnetam108@gmail.com'
    AND u.email_confirmed_at IS NOT NULL
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        role = 'super_admin';
EXCEPTION
  WHEN unique_violation THEN
    UPDATE public.admin_users
    SET role = 'super_admin'
    WHERE LOWER(TRIM(email)) = 'gnetam108@gmail.com';
END $$;

-- ------------------------------------------------------------------------------
-- 2. REMOVE LEGACY MANUAL-BONUS / PAYU TRIGGERS IF PRESENT
-- ------------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_referral_on_profile_sub_change ON public.profiles;
DROP FUNCTION IF EXISTS public.trg_fn_profile_sub_referral();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'seller_membership_payments'
  ) THEN
    DROP TRIGGER IF EXISTS trg_activate_seller_membership ON public.seller_membership_payments;
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.handle_successful_seller_payment();

-- ------------------------------------------------------------------------------
-- 3. ADDITIVE SCHEMA PROVISIONING & SAFE CONSTRAINT INSPECTION
-- ------------------------------------------------------------------------------

-- A. PROFILES
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  full_name TEXT,
  role TEXT NOT NULL DEFAULT 'affiliate',
  status TEXT NOT NULL DEFAULT 'active',
  seller_verified BOOLEAN NOT NULL DEFAULT false,
  subscription_status TEXT NOT NULL DEFAULT 'none',
  subscription_price NUMERIC DEFAULT 999,
  membership_activated_at TIMESTAMPTZ,
  referral_code TEXT,
  referred_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS full_name TEXT,
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'affiliate',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS seller_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS subscription_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS subscription_price NUMERIC DEFAULT 999,
  ADD COLUMN IF NOT EXISTS membership_activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS referral_code TEXT,
  ADD COLUMN IF NOT EXISTS referred_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Backfill unique referral_code ONLY for existing users missing one before creating unique index
UPDATE public.profiles
SET referral_code = 'CB' || UPPER(SUBSTRING(REPLACE(id::text, '-', ''), 1, 8))
WHERE referral_code IS NULL OR TRIM(referral_code) = '';

DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_referral_code_unique
    ON public.profiles (UPPER(referral_code))
    WHERE referral_code IS NOT NULL;
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Duplicate referral_code rows exist in profiles; unique index skipped to preserve existing data.';
END $$;

CREATE INDEX IF NOT EXISTS idx_profiles_referred_by
  ON public.profiles (referred_by)
  WHERE referred_by IS NOT NULL;

-- Inspect existing information_schema.table_constraints and information_schema.check_constraints on profiles.
-- NEVER drops any existing constraint; aborts and reports if an existing constraint conflicts.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_self_ref BOOLEAN := false;
  v_has_sub_check BOOLEAN := false;
  v_has_role_check BOOLEAN := false;
BEGIN
  FOR v_con IN
    SELECT
      tc.constraint_name AS conname,
      cc.check_clause AS def
    FROM information_schema.table_constraints tc
    JOIN information_schema.check_constraints cc
      ON cc.constraint_schema = tc.constraint_schema
     AND cc.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'profiles'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');

    IF v_con.conname = 'profiles_no_self_referral_check' OR v_def ~* 'referred_by\s*<>\s*id' THEN
      IF v_def ~* 'referred_by\s*<>\s*id' THEN
        v_has_self_ref := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.profiles: existing constraint "%" (%) conflicts with required self-referral check (referred_by IS NULL OR referred_by <> id). Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    -- Inspect subscription_status check; abort and report conflict if incompatible
    IF v_con.conname = 'profiles_subscription_status_check'
       OR (
         v_def ~* '\ysubscription_status\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\yreferred_by\y'
         AND v_def !~* '\yrole\y'
       ) THEN
      IF v_def ILIKE '%none%'
         AND v_def ILIKE '%active%'
         AND v_def ILIKE '%pending%'
         AND v_def ILIKE '%failed%'
         AND v_def ILIKE '%refunded%'
         AND v_def ILIKE '%expired%' THEN
        v_has_sub_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.profiles: existing constraint "%" (%) does not allow all required subscription_status values (none, active, pending, failed, refunded, expired). Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    -- Inspect role check; abort and report conflict if incompatible
    IF v_con.conname = 'chk_profiles_role_valid'
       OR (
         v_def ~* '\yrole\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\ysubscription_status\y'
         AND v_def !~* '\yreferred_by\y'
       ) THEN
      IF v_def ILIKE '%affiliate%' AND v_def ILIKE '%seller%' AND v_def ILIKE '%admin%' THEN
        v_has_role_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.profiles: existing constraint "%" (%) does not allow all required role values (affiliate, seller, admin). Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_self_ref AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'profiles' AND constraint_name = 'profiles_no_self_referral_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_no_self_referral_check
      CHECK (referred_by IS NULL OR referred_by <> id) NOT VALID;
    BEGIN
      ALTER TABLE public.profiles VALIDATE CONSTRAINT profiles_no_self_referral_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Legacy profile self-referral rows exist; constraint enforced for future rows.';
    END;
  END IF;

  IF NOT v_has_sub_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'profiles' AND constraint_name = 'profiles_subscription_status_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_subscription_status_check
      CHECK (subscription_status IN ('none', 'active', 'pending', 'failed', 'refunded', 'expired')) NOT VALID;
    BEGIN
      ALTER TABLE public.profiles VALIDATE CONSTRAINT profiles_subscription_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Legacy profile subscription_status rows exist; constraint enforced for future rows.';
    END;
  END IF;

  IF NOT v_has_role_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'profiles' AND constraint_name = 'chk_profiles_role_valid'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_role_valid
      CHECK (role IN ('affiliate', 'seller', 'admin')) NOT VALID;
    BEGIN
      ALTER TABLE public.profiles VALIDATE CONSTRAINT chk_profiles_role_valid;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Legacy profile role rows exist; constraint enforced for future rows.';
    END;
  END IF;
END $$;

-- B. WEBSITE SETTINGS (PRESERVES ALL EXISTING ADMIN SETTINGS)
CREATE TABLE IF NOT EXISTS public.website_settings (
  id TEXT PRIMARY KEY DEFAULT 'clickbarry_main',
  site_name TEXT NOT NULL DEFAULT 'ClickBarry',
  tagline TEXT NOT NULL DEFAULT 'Multi-Affiliate & Creator Product Discovery Marketplace',
  logo_url TEXT DEFAULT '',
  favicon_url TEXT DEFAULT '',
  description TEXT NOT NULL DEFAULT 'Discover high-converting digital products, verified creator tools, and top-tier affiliate programs.',
  support_email TEXT NOT NULL DEFAULT 'support@clickbarry.com',
  contact_phone TEXT NOT NULL DEFAULT '+91 98765 43210',
  contact_address TEXT NOT NULL DEFAULT 'ClickBarry HQ, Bengaluru, Karnataka, India',
  currency TEXT NOT NULL DEFAULT 'INR',
  currency_symbol TEXT NOT NULL DEFAULT '₹',
  min_withdrawal_amount NUMERIC NOT NULL DEFAULT 500,
  max_withdrawal_amount NUMERIC NOT NULL DEFAULT 100000,
  withdrawal_fee_percentage NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  seller_subscription_price NUMERIC NOT NULL DEFAULT 999,
  platform_fee_percentage NUMERIC(5,2) NOT NULL DEFAULT 15.00,
  affiliate_commission_min NUMERIC(5,2) NOT NULL DEFAULT 30.00,
  affiliate_commission_max NUMERIC(5,2) NOT NULL DEFAULT 100.00,
  referral_commission_percentage NUMERIC(5,2) NOT NULL DEFAULT 10.00,
  seller_referral_bonus NUMERIC(12,2) NOT NULL DEFAULT 100.00,
  referral_revenue_basis TEXT NOT NULL DEFAULT 'net_earnings',
  featured_product_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  banner_announcement TEXT DEFAULT 'Earn commissions promoting verified creator products or list once as a Seller!',
  is_registration_open BOOLEAN NOT NULL DEFAULT true,
  is_maintenance_mode BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.website_settings
  ADD COLUMN IF NOT EXISTS withdrawal_fee_percentage NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  ADD COLUMN IF NOT EXISTS seller_subscription_price NUMERIC NOT NULL DEFAULT 999,
  ADD COLUMN IF NOT EXISTS platform_fee_percentage NUMERIC(5,2) NOT NULL DEFAULT 15.00,
  ADD COLUMN IF NOT EXISTS affiliate_commission_min NUMERIC(5,2) NOT NULL DEFAULT 30.00,
  ADD COLUMN IF NOT EXISTS affiliate_commission_max NUMERIC(5,2) NOT NULL DEFAULT 100.00,
  ADD COLUMN IF NOT EXISTS referral_commission_percentage NUMERIC(5,2) NOT NULL DEFAULT 10.00,
  ADD COLUMN IF NOT EXISTS seller_referral_bonus NUMERIC(12,2) NOT NULL DEFAULT 100.00,
  ADD COLUMN IF NOT EXISTS referral_revenue_basis TEXT NOT NULL DEFAULT 'net_earnings',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Insert default row ONLY if 'clickbarry_main' does not exist; NEVER overwrite existing user settings
INSERT INTO public.website_settings (
  id, referral_commission_percentage, seller_referral_bonus, referral_revenue_basis,
  platform_fee_percentage, withdrawal_fee_percentage
)
VALUES ('clickbarry_main', 10.00, 100.00, 'net_earnings', 15.00, 5.00)
ON CONFLICT (id) DO NOTHING;

-- B2. PAYOUT SETTINGS (PRESERVES ALL EXISTING ADMIN SETTINGS)
CREATE TABLE IF NOT EXISTS public.payout_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  min_withdrawal_amount NUMERIC NOT NULL DEFAULT 500,
  max_withdrawal_amount NUMERIC NOT NULL DEFAULT 100000,
  withdrawal_fee_percentage NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  allowed_payment_methods TEXT[] NOT NULL DEFAULT ARRAY['upi', 'bank_transfer'],
  processing_info TEXT NOT NULL DEFAULT 'Withdrawals carry a 5% ClickBarry platform fee and are processed manually by Admin via UPI or NEFT/IMPS within 24-48 business hours.',
  is_withdrawals_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.payout_settings
  ADD COLUMN IF NOT EXISTS withdrawal_fee_percentage NUMERIC(5,2) NOT NULL DEFAULT 5.00;

INSERT INTO public.payout_settings (id, min_withdrawal_amount, max_withdrawal_amount, withdrawal_fee_percentage)
VALUES ('default', 500, 100000, 5.00)
ON CONFLICT (id) DO NOTHING;

-- C. ADMIN AUDIT LOGS
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  admin_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details TEXT NOT NULL,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_audit_logs
  ADD COLUMN IF NOT EXISTS admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS admin_email TEXT,
  ADD COLUMN IF NOT EXISTS action TEXT,
  ADD COLUMN IF NOT EXISTS target_type TEXT,
  ADD COLUMN IF NOT EXISTS target_id TEXT,
  ADD COLUMN IF NOT EXISTS details TEXT,
  ADD COLUMN IF NOT EXISTS ip_address TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- D. PRODUCTS (additive column/constraint/index hardening without altering existing data)
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  image_url TEXT,
  price NUMERIC(10,2) NOT NULL CHECK (price >= 0),
  description TEXT,
  category TEXT NOT NULL DEFAULT 'templates',
  original_url TEXT,
  merchant_name TEXT,
  affiliate_url TEXT,
  commission_rate NUMERIC DEFAULT 40,
  merchant_website TEXT,
  status TEXT NOT NULL DEFAULT 'published',
  approval_status TEXT NOT NULL DEFAULT 'pending',
  is_featured BOOLEAN NOT NULL DEFAULT false,
  rejection_reason TEXT,
  admin_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS merchant_name TEXT,
  ADD COLUMN IF NOT EXISTS affiliate_url TEXT,
  ADD COLUMN IF NOT EXISTS commission_rate NUMERIC DEFAULT 40,
  ADD COLUMN IF NOT EXISTS merchant_website TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS admin_notes TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Ensure all new products default to 'pending' approval_status (never auto-'approved')
ALTER TABLE public.products
  ALTER COLUMN approval_status SET DEFAULT 'pending';

-- Safely ensure products approval_status and status checks exist using information_schema.table_constraints.
-- Preserves products_status_check and all existing constraints intact; stops and reports if any conflict exists.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_approval_check BOOLEAN := false;
  v_has_status_check BOOLEAN := false;
BEGIN
  FOR v_con IN
    SELECT
      tc.constraint_name AS conname,
      cc.check_clause AS def
    FROM information_schema.table_constraints tc
    JOIN information_schema.check_constraints cc
      ON cc.constraint_schema = tc.constraint_schema
     AND cc.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'products'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');

    IF v_con.conname = 'products_approval_status_check'
       OR (
         v_def ~* '\yapproval_status\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\ycommission_rate\y'
       ) THEN
      IF v_def ILIKE '%approved%' AND v_def ILIKE '%pending%' AND v_def ILIKE '%rejected%' THEN
        v_has_approval_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.products: existing constraint "%" (%) does not allow all required approval_status values (approved, pending, rejected). Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'products_status_check'
       OR (
         v_def ~* '\ystatus\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\yapproval_status\y'
         AND v_def !~* '\yprice\y'
       ) THEN
      IF v_def ILIKE '%draft%' AND v_def ILIKE '%published%' THEN
        v_has_status_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.products: existing constraint "%" (%) conflicts with required status values (draft, published). Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_approval_check AND NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'products'
      AND constraint_name = 'products_approval_status_check'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_approval_status_check
      CHECK (approval_status IN ('approved', 'pending', 'rejected')) NOT VALID;
    BEGIN
      ALTER TABLE public.products VALIDATE CONSTRAINT products_approval_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical products approval_status rows preserved; constraint enforced on new/updated rows.';
    END;
  END IF;

  IF NOT v_has_status_check AND NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'products'
      AND constraint_name = 'products_status_check'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_status_check
      CHECK (status IN ('draft', 'published')) NOT VALID;
    BEGIN
      ALTER TABLE public.products VALIDATE CONSTRAINT products_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical products status rows preserved; constraint enforced on new/updated rows.';
    END;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_products_seller_id ON public.products(seller_id);
CREATE INDEX IF NOT EXISTS idx_products_approval ON public.products(approval_status);
CREATE INDEX IF NOT EXISTS idx_products_status ON public.products(status);

-- E. AFFILIATE WALLETS, WALLET LEDGER, WITHDRAWAL REQUESTS & PLATFORM FEES
CREATE TABLE IF NOT EXISTS public.affiliate_wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_id UUID UNIQUE NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  total_approved_earnings NUMERIC NOT NULL DEFAULT 0,
  pending_commission NUMERIC NOT NULL DEFAULT 0,
  reserved_balance NUMERIC NOT NULL DEFAULT 0,
  available_balance NUMERIC GENERATED ALWAYS AS (GREATEST(0::numeric, ROUND(total_approved_earnings - reserved_balance - clawback_deficit_balance, 2))) STORED,
  total_paid NUMERIC NOT NULL DEFAULT 0,
  clawback_deficit_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_reversed_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.affiliate_wallets
  ADD COLUMN IF NOT EXISTS total_approved_earnings NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pending_commission NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reserved_balance NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_paid NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS clawback_deficit_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_reversed_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Safely upgrade generated available_balance expression to subtract clawback_deficit_balance
-- using information_schema only (no pg_constraint, no DROP TABLE, no CASCADE).
DO $$
DECLARE
  v_gen_expr TEXT;
  v_dep_views TEXT;
BEGIN
  SELECT c.generation_expression
  INTO v_gen_expr
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'affiliate_wallets'
    AND c.column_name = 'available_balance';

  IF v_gen_expr IS NULL THEN
    ALTER TABLE public.affiliate_wallets
      ADD COLUMN available_balance NUMERIC GENERATED ALWAYS AS (
        GREATEST(0::numeric, ROUND(total_approved_earnings - reserved_balance - clawback_deficit_balance, 2))
      ) STORED;
  ELSIF v_gen_expr NOT ILIKE '%clawback_deficit_balance%' THEN
    SELECT STRING_AGG(DISTINCT vcu.view_schema || '.' || vcu.view_name, ', ')
    INTO v_dep_views
    FROM information_schema.view_column_usage vcu
    WHERE vcu.table_schema = 'public'
      AND vcu.table_name = 'affiliate_wallets'
      AND vcu.column_name = 'available_balance';

    IF v_dep_views IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot update affiliate_wallets.available_balance while dependent views exist: %. Update only those views manually first.', v_dep_views;
    END IF;

    ALTER TABLE public.affiliate_wallets DROP COLUMN available_balance;
    ALTER TABLE public.affiliate_wallets
      ADD COLUMN available_balance NUMERIC GENERATED ALWAYS AS (
        GREATEST(0::numeric, ROUND(total_approved_earnings - reserved_balance - clawback_deficit_balance, 2))
      ) STORED;
  END IF;
END $$;

-- Inspect affiliate_wallets constraints safely; NEVER drops existing constraints.
-- Adds missing non-negative balance checks only when both the exact named constraint and equivalent check are missing.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_earnings_check BOOLEAN := false;
  v_has_reserved_check BOOLEAN := false;
  v_has_deficit_check BOOLEAN := false;
  v_has_reversed_check BOOLEAN := false;
BEGIN
  FOR v_con IN
    SELECT
      tc.constraint_name AS conname,
      cc.check_clause AS def
    FROM information_schema.table_constraints tc
    JOIN information_schema.check_constraints cc
      ON cc.constraint_schema = tc.constraint_schema
     AND cc.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'affiliate_wallets'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');

    IF v_con.conname = 'chk_wallet_earnings_positive'
       OR (v_def ~* '\ytotal_approved_earnings\y' AND v_def ~* '(>=|>|<|=)') THEN
      IF v_def ~* 'total_approved_earnings\s*>=\s*\(?0' THEN
        v_has_earnings_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.affiliate_wallets: existing constraint "%" (%) conflicts with total_approved_earnings >= 0. Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'chk_wallet_reserved_positive'
       OR (v_def ~* '\yreserved_balance\y' AND v_def ~* '(>=|>|<|=)') THEN
      IF v_def ~* 'reserved_balance\s*>=\s*\(?0' THEN
        v_has_reserved_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.affiliate_wallets: existing constraint "%" (%) conflicts with reserved_balance >= 0. Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'chk_wallet_clawback_deficit_non_negative'
       OR (v_def ~* '\yclawback_deficit_balance\y' AND v_def ~* '(>=|>|<|=)') THEN
      IF v_def ~* 'clawback_deficit_balance\s*>=\s*\(?0' THEN
        v_has_deficit_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.affiliate_wallets: existing constraint "%" (%) conflicts with clawback_deficit_balance >= 0. Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'chk_wallet_total_reversed_non_negative'
       OR (v_def ~* '\ytotal_reversed_amount\y' AND v_def ~* '(>=|>|<|=)') THEN
      IF v_def ~* 'total_reversed_amount\s*>=\s*\(?0' THEN
        v_has_reversed_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.affiliate_wallets: existing constraint "%" (%) conflicts with total_reversed_amount >= 0. Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_earnings_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'affiliate_wallets' AND constraint_name = 'chk_wallet_earnings_positive'
  ) THEN
    ALTER TABLE public.affiliate_wallets
      ADD CONSTRAINT chk_wallet_earnings_positive CHECK (total_approved_earnings >= 0) NOT VALID;
    BEGIN
      ALTER TABLE public.affiliate_wallets VALIDATE CONSTRAINT chk_wallet_earnings_positive;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Existing affiliate_wallets total_approved_earnings rows preserved.';
    END;
  END IF;

  IF NOT v_has_reserved_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'affiliate_wallets' AND constraint_name = 'chk_wallet_reserved_positive'
  ) THEN
    ALTER TABLE public.affiliate_wallets
      ADD CONSTRAINT chk_wallet_reserved_positive CHECK (reserved_balance >= 0) NOT VALID;
    BEGIN
      ALTER TABLE public.affiliate_wallets VALIDATE CONSTRAINT chk_wallet_reserved_positive;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Existing affiliate_wallets reserved_balance rows preserved.';
    END;
  END IF;

  IF NOT v_has_deficit_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'affiliate_wallets' AND constraint_name = 'chk_wallet_clawback_deficit_non_negative'
  ) THEN
    ALTER TABLE public.affiliate_wallets
      ADD CONSTRAINT chk_wallet_clawback_deficit_non_negative CHECK (clawback_deficit_balance >= 0) NOT VALID;
    BEGIN
      ALTER TABLE public.affiliate_wallets VALIDATE CONSTRAINT chk_wallet_clawback_deficit_non_negative;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Existing affiliate_wallets clawback_deficit_balance rows preserved.';
    END;
  END IF;

  IF NOT v_has_reversed_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'affiliate_wallets' AND constraint_name = 'chk_wallet_total_reversed_non_negative'
  ) THEN
    ALTER TABLE public.affiliate_wallets
      ADD CONSTRAINT chk_wallet_total_reversed_non_negative CHECK (total_reversed_amount >= 0) NOT VALID;
    BEGIN
      ALTER TABLE public.affiliate_wallets VALIDATE CONSTRAINT chk_wallet_total_reversed_non_negative;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Existing affiliate_wallets total_reversed_amount rows preserved.';
    END;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.wallet_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id UUID REFERENCES public.affiliate_wallets(id) ON DELETE CASCADE,
  affiliate_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  entry_type TEXT NOT NULL,
  amount NUMERIC NOT NULL CHECK (amount > 0),
  balance_after NUMERIC NOT NULL DEFAULT 0,
  reference_type TEXT,
  reference_id TEXT,
  description TEXT NOT NULL,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.wallet_ledger
  ADD COLUMN IF NOT EXISTS wallet_id UUID REFERENCES public.affiliate_wallets(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS affiliate_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS entry_type TEXT,
  ADD COLUMN IF NOT EXISTS amount NUMERIC,
  ADD COLUMN IF NOT EXISTS balance_after NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reference_type TEXT,
  ADD COLUMN IF NOT EXISTS reference_id TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Inspect wallet_ledger constraints safely; NEVER drops existing constraints.
-- Preserves chk_ledger_amount_positive and unrelated checks; stops and reports if an existing entry_type check conflicts.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_entry_type_check BOOLEAN := false;
  v_has_amount_check BOOLEAN := false;
BEGIN
  FOR v_con IN
    SELECT
      tc.constraint_name AS conname,
      cc.check_clause AS def
    FROM information_schema.table_constraints tc
    JOIN information_schema.check_constraints cc
      ON cc.constraint_schema = tc.constraint_schema
     AND cc.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'wallet_ledger'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');

    IF v_con.conname = 'chk_ledger_amount_positive'
       OR (v_def ~* '\yamount\y' AND v_def ~* '(>|<|=)' AND v_def !~* '\yentry_type\y') THEN
      IF v_def ~* '\yamount\y\s*>\s*\(?0' THEN
        v_has_amount_check := true;
      ELSIF v_con.conname = 'chk_ledger_amount_positive' THEN
        RAISE EXCEPTION 'Constraint conflict on public.wallet_ledger: existing constraint "%" (%) conflicts with required amount > 0 check. Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'wallet_ledger_entry_type_check'
       OR (
         v_def ~* '\yentry_type\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\yamount\y'
       ) THEN
      IF v_def ILIKE '%commission_approved%'
         AND v_def ILIKE '%commission_pending%'
         AND v_def ILIKE '%commission_reversed%'
         AND v_def ILIKE '%withdrawal_reserved%'
         AND v_def ILIKE '%withdrawal_released%'
         AND v_def ILIKE '%withdrawal_paid%'
         AND v_def ILIKE '%admin_adjustment%' THEN
        v_has_entry_type_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.wallet_ledger: existing constraint "%" (%) does not allow all required entry_type values (including commission_reversed). Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_amount_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'wallet_ledger' AND constraint_name = 'chk_ledger_amount_positive'
  ) THEN
    ALTER TABLE public.wallet_ledger
      ADD CONSTRAINT chk_ledger_amount_positive CHECK (amount > 0) NOT VALID;
    BEGIN
      ALTER TABLE public.wallet_ledger VALIDATE CONSTRAINT chk_ledger_amount_positive;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Existing wallet_ledger amount rows preserved; amount > 0 enforced on future rows.';
    END;
  END IF;

  IF NOT v_has_entry_type_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'wallet_ledger' AND constraint_name = 'wallet_ledger_entry_type_check'
  ) THEN
    ALTER TABLE public.wallet_ledger
      ADD CONSTRAINT wallet_ledger_entry_type_check
      CHECK (entry_type IN (
        'commission_approved',
        'commission_pending',
        'commission_reversed',
        'withdrawal_reserved',
        'withdrawal_released',
        'withdrawal_paid',
        'admin_adjustment'
      )) NOT VALID;

    BEGIN
      ALTER TABLE public.wallet_ledger VALIDATE CONSTRAINT wallet_ledger_entry_type_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Legacy wallet_ledger rows exist; entry_type check enforced for all future inserts.';
    END;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_affiliate ON public.wallet_ledger(affiliate_id, created_at DESC);

-- Prevent duplicate wallet_ledger credits/reversals for the same reference_type + reference_id + entry_type
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_ledger_unique_ref
    ON public.wallet_ledger (reference_type, reference_id, entry_type)
    WHERE reference_type IS NOT NULL AND reference_id IS NOT NULL;
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Existing duplicate reference entries detected in wallet_ledger; deduplication index skipped to preserve existing data. Functions still enforce idempotent checks.';
END $$;

CREATE TABLE IF NOT EXISTS public.withdrawal_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number TEXT UNIQUE NOT NULL,
  affiliate_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  amount NUMERIC NOT NULL CHECK (amount > 0),
  platform_fee_pct NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  platform_fee_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  net_payable_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('upi', 'bank_transfer')),
  upi_id TEXT,
  account_holder_name TEXT,
  bank_account_number TEXT,
  ifsc_code TEXT,
  bank_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'processing', 'paid', 'rejected', 'cancelled')),
  admin_remarks TEXT,
  rejection_reason TEXT,
  transaction_reference TEXT,
  payment_proof_url TEXT,
  processed_by UUID REFERENCES public.profiles(id),
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.withdrawal_requests
  ADD COLUMN IF NOT EXISTS platform_fee_pct NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  ADD COLUMN IF NOT EXISTS platform_fee_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS net_payable_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.platform_fees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type TEXT NOT NULL CHECK (source_type IN ('seller_sale_fee', 'affiliate_withdrawal_fee')),
  reference_id TEXT NOT NULL,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  gross_amount NUMERIC(12,2) NOT NULL,
  fee_percentage NUMERIC(5,2) NOT NULL,
  fee_amount NUMERIC(12,2) NOT NULL,
  net_amount NUMERIC(12,2) NOT NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- F. SELLER MEMBERSHIP PAYMENTS & RAZORPAY TRANSACTIONS (NO PAYU ASSUMPTIONS)
CREATE TABLE IF NOT EXISTS public.seller_membership_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  seller_email TEXT NOT NULL,
  seller_name TEXT,
  payment_gateway TEXT NOT NULL DEFAULT 'razorpay',
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  razorpay_signature TEXT,
  signature_verified BOOLEAN NOT NULL DEFAULT false,
  verification_source TEXT,
  amount NUMERIC(10,2) NOT NULL DEFAULT 999.00 CHECK (amount = 999.00),
  amount_paise INTEGER NOT NULL DEFAULT 99900 CHECK (amount_paise = 99900),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'created',
  gateway_method TEXT,
  bank_rrn TEXT,
  raw_gateway_response JSONB,
  verified_at TIMESTAMPTZ,
  verified_by TEXT,
  failure_reason TEXT,
  refund_id TEXT,
  membership_activated_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.seller_membership_payments
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS seller_email TEXT,
  ADD COLUMN IF NOT EXISTS seller_name TEXT,
  ADD COLUMN IF NOT EXISTS payment_gateway TEXT NOT NULL DEFAULT 'razorpay',
  ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT,
  ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT,
  ADD COLUMN IF NOT EXISTS razorpay_signature TEXT,
  ADD COLUMN IF NOT EXISTS signature_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS verification_source TEXT,
  ADD COLUMN IF NOT EXISTS amount NUMERIC(10,2) NOT NULL DEFAULT 999.00,
  ADD COLUMN IF NOT EXISTS amount_paise INTEGER NOT NULL DEFAULT 99900,
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'created',
  ADD COLUMN IF NOT EXISTS gateway_method TEXT,
  ADD COLUMN IF NOT EXISTS bank_rrn TEXT,
  ADD COLUMN IF NOT EXISTS raw_gateway_response JSONB,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verified_by TEXT,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS refund_id TEXT,
  ADD COLUMN IF NOT EXISTS membership_activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- If an existing legacy table had a NOT NULL txnid column, relax NOT NULL without modifying existing rows
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'seller_membership_payments'
      AND column_name = 'txnid'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.seller_membership_payments ALTER COLUMN txnid DROP NOT NULL;
  END IF;
END $$;

-- Inspect seller_membership_payments constraints safely; NEVER drops existing constraints.
-- Stops and reports any conflicting status or amount_paise constraint instead of dropping/replacing it.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_status_check BOOLEAN := false;
  v_has_paise_check BOOLEAN := false;
BEGIN
  FOR v_con IN
    SELECT
      tc.constraint_name AS conname,
      cc.check_clause AS def
    FROM information_schema.table_constraints tc
    JOIN information_schema.check_constraints cc
      ON cc.constraint_schema = tc.constraint_schema
     AND cc.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'seller_membership_payments'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');

    IF v_con.conname = 'seller_membership_payments_amount_paise_check'
       OR (v_def ~* '\yamount_paise\y' AND v_def ~* '(=|>=|>)' AND v_def !~* '\ystatus\y') THEN
      IF v_def ~* 'amount_paise\s*=\s*\(?99900' THEN
        v_has_paise_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.seller_membership_payments: existing constraint "%" (%) conflicts with required amount_paise = 99900 check. Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'seller_membership_payments_status_check'
       OR (
         v_def ~* '\ystatus\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\yamount\y'
         AND v_def !~* '\ysignature_verified\y'
       ) THEN
      IF v_def ILIKE '%created%'
         AND v_def ILIKE '%pending%'
         AND v_def ILIKE '%authorized%'
         AND v_def ILIKE '%captured%'
         AND v_def ILIKE '%failed%'
         AND v_def ILIKE '%cancelled%'
         AND v_def ILIKE '%refunded%' THEN
        v_has_status_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.seller_membership_payments: existing constraint "%" (%) does not allow all required Razorpay status values (created, pending, authorized, captured, failed, cancelled, refunded). Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_paise_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'seller_membership_payments' AND constraint_name = 'seller_membership_payments_amount_paise_check'
  ) THEN
    ALTER TABLE public.seller_membership_payments
      ADD CONSTRAINT seller_membership_payments_amount_paise_check
      CHECK (amount_paise = 99900) NOT VALID;
    BEGIN
      ALTER TABLE public.seller_membership_payments VALIDATE CONSTRAINT seller_membership_payments_amount_paise_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical seller_membership_payments amount_paise rows preserved; 99900 paise enforced on future rows.';
    END;
  END IF;

  IF NOT v_has_status_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'seller_membership_payments' AND constraint_name = 'seller_membership_payments_status_check'
  ) THEN
    ALTER TABLE public.seller_membership_payments
      ADD CONSTRAINT seller_membership_payments_status_check
      CHECK (status IN ('created', 'pending', 'authorized', 'captured', 'failed', 'cancelled', 'refunded')) NOT VALID;

    BEGIN
      ALTER TABLE public.seller_membership_payments VALIDATE CONSTRAINT seller_membership_payments_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical seller_membership_payments rows preserved; Razorpay status constraint enforced on all new/updated rows.';
    END;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_seller_payments_seller ON public.seller_membership_payments(seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_seller_payments_status ON public.seller_membership_payments(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_seller_payments_rzp_order_unique
  ON public.seller_membership_payments (razorpay_order_id)
  WHERE razorpay_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_seller_payments_rzp_payment_unique
  ON public.seller_membership_payments (razorpay_payment_id)
  WHERE razorpay_payment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.razorpay_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_payment_id UUID REFERENCES public.seller_membership_payments(id) ON DELETE SET NULL,
  seller_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  razorpay_order_id TEXT NOT NULL,
  razorpay_payment_id TEXT,
  razorpay_refund_id TEXT,
  razorpay_event_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'order_created',
    'payment_authorized',
    'payment_captured',
    'payment_failed',
    'payment_refunded',
    'webhook_verified'
  )),
  status TEXT NOT NULL,
  amount NUMERIC(10,2) NOT NULL CHECK (amount >= 0),
  amount_paise INTEGER NOT NULL DEFAULT 99900 CHECK (amount_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  signature_verified BOOLEAN NOT NULL DEFAULT false,
  verification_source TEXT,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.razorpay_transactions
  ADD COLUMN IF NOT EXISTS razorpay_event_id TEXT,
  ADD COLUMN IF NOT EXISTS amount_paise INTEGER NOT NULL DEFAULT 99900,
  ADD COLUMN IF NOT EXISTS verification_source TEXT;

CREATE INDEX IF NOT EXISTS idx_rzp_tx_seller ON public.razorpay_transactions(seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rzp_tx_order ON public.razorpay_transactions(razorpay_order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rzp_tx_unique_payment_event
  ON public.razorpay_transactions (razorpay_payment_id, event_type)
  WHERE razorpay_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_rzp_tx_unique_event_id
  ON public.razorpay_transactions (razorpay_event_id)
  WHERE razorpay_event_id IS NOT NULL;

-- G. COMMISSION RECORDS & SALES (additive column & constraint checks)
CREATE TABLE IF NOT EXISTS public.commission_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  seller_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  sale_id UUID,
  external_product_id UUID,
  order_reference TEXT,
  sale_amount NUMERIC NOT NULL DEFAULT 0,
  commission_amount NUMERIC NOT NULL DEFAULT 0,
  network_name TEXT NOT NULL DEFAULT 'ClickBarry Marketplace',
  verification_source TEXT NOT NULL DEFAULT 'verified_order',
  status TEXT NOT NULL DEFAULT 'pending',
  paid_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.commission_records
  ADD COLUMN IF NOT EXISTS affiliate_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sale_id UUID,
  ADD COLUMN IF NOT EXISTS external_product_id UUID,
  ADD COLUMN IF NOT EXISTS order_reference TEXT,
  ADD COLUMN IF NOT EXISTS sale_amount NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS commission_amount NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS network_name TEXT NOT NULL DEFAULT 'ClickBarry Marketplace',
  ADD COLUMN IF NOT EXISTS verification_source TEXT NOT NULL DEFAULT 'verified_order',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Inspect commission_records constraints safely; NEVER drops existing constraints.
-- Stops and reports any conflict instead of dropping or replacing existing CHECK constraints.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_status_check BOOLEAN := false;
  v_has_sale_amt_check BOOLEAN := false;
  v_has_comm_amt_check BOOLEAN := false;
BEGIN
  FOR v_con IN
    SELECT
      tc.constraint_name AS conname,
      cc.check_clause AS def
    FROM information_schema.table_constraints tc
    JOIN information_schema.check_constraints cc
      ON cc.constraint_schema = tc.constraint_schema
     AND cc.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'commission_records'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');
    IF v_con.conname = 'commission_records_status_check'
       OR (
         v_def ~* '\ystatus\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\ysale_amount\y'
         AND v_def !~* '\ycommission_amount\y'
       ) THEN
      IF v_def ILIKE '%pending%'
         AND v_def ILIKE '%verified%'
         AND v_def ILIKE '%paid%'
         AND v_def ILIKE '%disputed%'
         AND v_def ILIKE '%rejected%' THEN
        v_has_status_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.commission_records: existing constraint "%" (%) does not allow all required status values (pending, verified, paid, disputed, rejected). Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'commission_records_sale_amount_positive'
       OR (v_def ~* '\ysale_amount\y\s*>\s*\(?0' AND v_def !~* '\ycommission_amount\y') THEN
      IF v_def ~* 'sale_amount\s*>\s*\(?0' THEN
        v_has_sale_amt_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.commission_records: existing constraint "%" (%) conflicts with required sale_amount > 0 check. Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'commission_records_commission_amount_valid'
       OR v_def ~* '\(?commission_amount\)?\s*<=\s*\(?sale_amount\)?' THEN
      IF v_def ~* '\(?commission_amount\)?\s*<=\s*\(?sale_amount\)?' THEN
        v_has_comm_amt_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.commission_records: existing constraint "%" (%) conflicts with required commission_amount > 0 AND commission_amount <= sale_amount check. Migration stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_status_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'commission_records' AND constraint_name = 'commission_records_status_check'
  ) THEN
    ALTER TABLE public.commission_records
      ADD CONSTRAINT commission_records_status_check
      CHECK (status IN ('pending', 'verified', 'paid', 'disputed', 'rejected')) NOT VALID;
    BEGIN
      ALTER TABLE public.commission_records VALIDATE CONSTRAINT commission_records_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical commission_records rows preserved; status constraint enforced on new/updated rows.';
    END;
  END IF;

  IF NOT v_has_sale_amt_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'commission_records' AND constraint_name = 'commission_records_sale_amount_positive'
  ) THEN
    ALTER TABLE public.commission_records
      ADD CONSTRAINT commission_records_sale_amount_positive
      CHECK (sale_amount > 0) NOT VALID;
    BEGIN
      ALTER TABLE public.commission_records VALIDATE CONSTRAINT commission_records_sale_amount_positive;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical commission_records sale_amount rows preserved; sale_amount > 0 enforced on future rows.';
    END;
  END IF;

  IF NOT v_has_comm_amt_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'commission_records' AND constraint_name = 'commission_records_commission_amount_valid'
  ) THEN
    ALTER TABLE public.commission_records
      ADD CONSTRAINT commission_records_commission_amount_valid
      CHECK (commission_amount > 0 AND commission_amount <= sale_amount) NOT VALID;
    BEGIN
      ALTER TABLE public.commission_records VALIDATE CONSTRAINT commission_records_commission_amount_valid;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical commission_records commission_amount rows preserved; bounds enforced on future rows.';
    END;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  seller_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  affiliate_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  tracking_slug TEXT,
  order_reference TEXT NOT NULL UNIQUE,
  buyer_email TEXT,
  sale_amount NUMERIC(12,2) NOT NULL CHECK (sale_amount > 0),
  affiliate_commission_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  affiliate_commission_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  platform_fee_pct NUMERIC(5,2) NOT NULL DEFAULT 15.00,
  platform_fee_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  seller_net_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (seller_net_amount >= 0),
  status TEXT NOT NULL DEFAULT 'pending',
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS affiliate_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS tracking_slug TEXT,
  ADD COLUMN IF NOT EXISTS order_reference TEXT,
  ADD COLUMN IF NOT EXISTS buyer_email TEXT,
  ADD COLUMN IF NOT EXISTS sale_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS affiliate_commission_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS affiliate_commission_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS platform_fee_pct NUMERIC(5,2) NOT NULL DEFAULT 15.00,
  ADD COLUMN IF NOT EXISTS platform_fee_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS seller_net_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Inspect sales constraints safely; NEVER drops existing constraints.
-- Stops and reports any conflict instead of dropping or replacing existing CHECK constraints.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_status_check BOOLEAN := false;
BEGIN
  FOR v_con IN
    SELECT
      tc.constraint_name AS conname,
      cc.check_clause AS def
    FROM information_schema.table_constraints tc
    JOIN information_schema.check_constraints cc
      ON cc.constraint_schema = tc.constraint_schema
     AND cc.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'sales'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');
    IF v_con.conname = 'sales_status_check'
       OR (
         v_def ~* '\ystatus\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\ysale_amount\y'
         AND v_def !~* '\yseller_net_amount\y'
       ) THEN
      IF v_def ILIKE '%pending%' AND v_def ILIKE '%verified%' AND v_def ILIKE '%refunded%' AND v_def ILIKE '%disputed%' THEN
        v_has_status_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.sales: existing constraint "%" (%) does not allow all required status values (pending, verified, refunded, disputed). Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_status_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'sales' AND constraint_name = 'sales_status_check'
  ) THEN
    ALTER TABLE public.sales
      ADD CONSTRAINT sales_status_check
      CHECK (status IN ('pending', 'verified', 'refunded', 'disputed')) NOT VALID;
    BEGIN
      ALTER TABLE public.sales VALIDATE CONSTRAINT sales_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical sales rows preserved; status constraint enforced on new/updated rows.';
    END;
  END IF;
END $$;

-- Link commission_records.sale_id -> public.sales(id) and add safe deduplication indexes
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'commission_records'
      AND constraint_name = 'commission_records_sale_id_fkey'
  ) THEN
    ALTER TABLE public.commission_records
      ADD CONSTRAINT commission_records_sale_id_fkey
      FOREIGN KEY (sale_id) REFERENCES public.sales(id) ON DELETE SET NULL NOT VALID;
  END IF;

  BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_commission_records_unique_sale_id
      ON public.commission_records (sale_id)
      WHERE sale_id IS NOT NULL;
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'Legacy duplicate sale_id rows exist in commission_records; unique index skipped.';
  END;

  BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_commission_records_unique_order_ref
      ON public.commission_records (UPPER(TRIM(order_reference)), affiliate_id)
      WHERE order_reference IS NOT NULL AND TRIM(order_reference) <> '';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'Legacy duplicate order_reference rows exist in commission_records; unique index skipped.';
  END;
END $$;

CREATE INDEX IF NOT EXISTS idx_commission_records_sale_id ON public.commission_records(sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_commission_records_seller_id ON public.commission_records(seller_id) WHERE seller_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 4. REFERRALS, REFERRAL COMMISSIONS & REFERRAL FRAUD LOGS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.referrals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  referred_user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  referral_code_used TEXT NOT NULL,
  referral_type TEXT NOT NULL CHECK (referral_type IN ('affiliate', 'seller')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'blocked')),
  block_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (referrer_id <> referred_user_id)
);

ALTER TABLE public.referrals
  ADD COLUMN IF NOT EXISTS block_reason TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.referral_commissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  referred_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  referral_id UUID REFERENCES public.referrals(id) ON DELETE SET NULL,
  reward_type TEXT NOT NULL CHECK (reward_type IN ('one_time_bonus', 'lifetime_commission')),
  source_type TEXT NOT NULL DEFAULT 'affiliate_net_earning'
    CHECK (source_type IN ('seller_pass', 'affiliate_net_earning', 'seller_net_earning', 'manual_adjustment')),
  source_transaction_id TEXT,
  gross_reference_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  deductions_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  base_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (base_amount >= 0),
  commission_rate NUMERIC(5,2) NOT NULL DEFAULT 10.00 CHECK (commission_rate >= 0 AND commission_rate <= 100),
  reward_amount NUMERIC(12,2) NOT NULL CHECK (reward_amount >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'paid', 'reversed')),
  reversal_reason TEXT,
  reversed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (referrer_id <> referred_user_id)
);

ALTER TABLE public.referral_commissions
  ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'affiliate_net_earning',
  ADD COLUMN IF NOT EXISTS gross_reference_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS deductions_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reversal_reason TEXT,
  ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Strict deduplication indexes on referral_commissions (preserving any pre-existing legacy rows)
DO $$
BEGIN
  BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_seller_one_time_bonus
      ON public.referral_commissions (referred_user_id, reward_type)
      WHERE reward_type = 'one_time_bonus';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'Legacy duplicate one_time_bonus rows exist in referral_commissions; unique index skipped.';
  END;

  BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_referral_source_tx
      ON public.referral_commissions (referred_user_id, reward_type, source_transaction_id)
      WHERE source_transaction_id IS NOT NULL;
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'Legacy duplicate source_transaction_id rows exist in referral_commissions; unique index skipped.';
  END;
END $$;

CREATE TABLE IF NOT EXISTS public.referral_fraud_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  referrer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  attempted_code TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'self_referral_blocked',
    'duplicate_referral_blocked',
    'immutable_referrer_tamper',
    'invalid_referral_code',
    'suspended_referrer_blocked',
    'commission_reversed',
    'referral_blocked_by_admin',
    'rapid_referral_anomaly',
    'unverified_payment_blocked',
    'payment_ownership_mismatch',
    'duplicate_membership_activation_blocked',
    'wallet_accounting_discrepancy'
  )),
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  details TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved BOOLEAN NOT NULL DEFAULT false,
  resolved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.referral_fraud_logs
  ADD COLUMN IF NOT EXISTS attempted_code TEXT,
  ADD COLUMN IF NOT EXISTS severity TEXT NOT NULL DEFAULT 'medium',
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS resolved BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Inspect fraud log event_type check safely; NEVER drops existing constraints.
-- Stops and reports any conflict instead of dropping or replacing existing CHECK constraints.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_event_check BOOLEAN := false;
BEGIN
  FOR v_con IN
    SELECT
      tc.constraint_name AS conname,
      cc.check_clause AS def
    FROM information_schema.table_constraints tc
    JOIN information_schema.check_constraints cc
      ON cc.constraint_schema = tc.constraint_schema
     AND cc.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'referral_fraud_logs'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');
    IF v_con.conname = 'referral_fraud_logs_event_type_check'
       OR (
         v_def ~* '\yevent_type\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
         AND v_def !~* '\yseverity\y'
       ) THEN
      IF v_def ILIKE '%self_referral_blocked%'
         AND v_def ILIKE '%duplicate_referral_blocked%'
         AND v_def ILIKE '%immutable_referrer_tamper%'
         AND v_def ILIKE '%invalid_referral_code%'
         AND v_def ILIKE '%suspended_referrer_blocked%'
         AND v_def ILIKE '%commission_reversed%'
         AND v_def ILIKE '%referral_blocked_by_admin%'
         AND v_def ILIKE '%rapid_referral_anomaly%'
         AND v_def ILIKE '%unverified_payment_blocked%'
         AND v_def ILIKE '%payment_ownership_mismatch%'
         AND v_def ILIKE '%duplicate_membership_activation_blocked%'
         AND v_def ILIKE '%wallet_accounting_discrepancy%' THEN
        v_has_event_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.referral_fraud_logs: existing constraint "%" (%) does not allow all 12 required event_type values. Migration stopped without dropping or replacing any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_event_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'referral_fraud_logs' AND constraint_name = 'referral_fraud_logs_event_type_check'
  ) THEN
    ALTER TABLE public.referral_fraud_logs
      ADD CONSTRAINT referral_fraud_logs_event_type_check
      CHECK (event_type IN (
        'self_referral_blocked',
        'duplicate_referral_blocked',
        'immutable_referrer_tamper',
        'invalid_referral_code',
        'suspended_referrer_blocked',
        'commission_reversed',
        'referral_blocked_by_admin',
        'rapid_referral_anomaly',
        'unverified_payment_blocked',
        'payment_ownership_mismatch',
        'duplicate_membership_activation_blocked',
        'wallet_accounting_discrepancy'
      )) NOT VALID;
    BEGIN
      ALTER TABLE public.referral_fraud_logs VALIDATE CONSTRAINT referral_fraud_logs_event_type_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical referral_fraud_logs rows preserved; event_type check enforced on future rows.';
    END;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON public.referrals(referrer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referrals_referred ON public.referrals(referred_user_id);
CREATE INDEX IF NOT EXISTS idx_referral_comms_referrer ON public.referral_commissions(referrer_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referral_comms_source_tx ON public.referral_commissions(source_transaction_id);
CREATE INDEX IF NOT EXISTS idx_referral_fraud_created ON public.referral_fraud_logs(created_at DESC);

-- ------------------------------------------------------------------------------
-- 5. ATOMIC & IDEMPOTENT WALLET + LEDGER ACCOUNTING (NO SILENT CLAMPING)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_wallet_referral_entry(
  p_affiliate_id UUID,
  p_action TEXT, -- 'pending_credit' | 'pending_to_approved' | 'direct_approved' | 'reverse_pending' | 'reverse_approved'
  p_amount NUMERIC,
  p_reference_type TEXT,
  p_reference_id TEXT,
  p_description TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet RECORD;
  v_amt NUMERIC;
  v_deducted NUMERIC;
  v_shortfall NUMERIC;
  v_reclaimable NUMERIC;
  v_deficit_offset NUMERIC;
  v_net_credit NUMERIC;
  v_new_approved NUMERIC;
  v_new_deficit NUMERIC;
  v_new_spendable NUMERIC;
BEGIN
  v_amt := ROUND(GREATEST(0, COALESCE(p_amount, 0)), 2);
  IF p_affiliate_id IS NULL OR v_amt <= 0 THEN
    RETURN;
  END IF;

  INSERT INTO public.affiliate_wallets (affiliate_id)
  VALUES (p_affiliate_id)
  ON CONFLICT (affiliate_id) DO NOTHING;

  SELECT * INTO v_wallet
  FROM public.affiliate_wallets
  WHERE affiliate_id = p_affiliate_id
  FOR UPDATE;

  IF p_action = 'pending_credit' THEN
    UPDATE public.affiliate_wallets
    SET pending_commission = ROUND(COALESCE(pending_commission, 0) + v_amt, 2),
        updated_at = NOW()
    WHERE id = v_wallet.id;

  ELSIF p_action IN ('pending_to_approved', 'direct_approved') THEN
    -- Idempotent check: never double-credit the same ledger reference
    IF EXISTS (
      SELECT 1 FROM public.wallet_ledger
      WHERE reference_type = p_reference_type
        AND reference_id = p_reference_id
        AND entry_type = 'commission_approved'
    ) THEN
      RETURN;
    END IF;

    -- Check pending_commission sufficiency when transitioning pending -> approved; log any mismatch explicitly
    v_deducted := 0;
    IF p_action = 'pending_to_approved' THEN
      v_deducted := ROUND(LEAST(v_amt, GREATEST(0, COALESCE(v_wallet.pending_commission, 0))), 2);
      v_shortfall := ROUND(v_amt - v_deducted, 2);
      IF v_shortfall > 0 THEN
        INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
        VALUES (
          'system@clickbarry.com',
          'WALLET_PENDING_DISCREPANCY',
          'affiliate',
          p_affiliate_id::text,
          'Pending commission shortfall of ₹' || v_shortfall || ' during pending_to_approved (' ||
          COALESCE(p_reference_type, '') || ':' || COALESCE(p_reference_id, '') ||
          '). Expected pending >= ₹' || v_amt || ', actual pending was ₹' || COALESCE(v_wallet.pending_commission, 0)
        );
        INSERT INTO public.referral_fraud_logs (user_id, referrer_id, event_type, severity, details, metadata)
        VALUES (
          NULL, p_affiliate_id, 'wallet_accounting_discrepancy', 'high',
          'Pending balance discrepancy on approval: expected ₹' || v_amt || ', had ₹' || COALESCE(v_wallet.pending_commission, 0),
          jsonb_build_object('action', p_action, 'reference_type', p_reference_type, 'reference_id', p_reference_id, 'shortfall', v_shortfall)
        );
      END IF;
    END IF;

    -- Offset any prior clawback_deficit_balance before increasing spendable approved earnings
    v_deficit_offset := ROUND(LEAST(v_amt, GREATEST(0, COALESCE(v_wallet.clawback_deficit_balance, 0))), 2);
    v_net_credit := ROUND(v_amt - v_deficit_offset, 2);

    UPDATE public.affiliate_wallets
    SET pending_commission = CASE
          WHEN p_action = 'pending_to_approved'
            THEN ROUND(COALESCE(pending_commission, 0) - v_deducted, 2)
          ELSE COALESCE(pending_commission, 0)
        END,
        clawback_deficit_balance = ROUND(COALESCE(clawback_deficit_balance, 0) - v_deficit_offset, 2),
        total_approved_earnings = ROUND(COALESCE(total_approved_earnings, 0) + v_net_credit, 2),
        updated_at = NOW()
    WHERE id = v_wallet.id
    RETURNING
      total_approved_earnings,
      clawback_deficit_balance,
      GREATEST(0::numeric, ROUND(total_approved_earnings - reserved_balance - clawback_deficit_balance, 2))
    INTO v_new_approved, v_new_deficit, v_new_spendable;

    IF v_deficit_offset > 0 THEN
      INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
      VALUES (
        'system@clickbarry.com',
        'WALLET_DEFICIT_RECOVERED',
        'affiliate',
        p_affiliate_id::text,
        'Recovered ₹' || v_deficit_offset || ' clawback deficit from ₹' || v_amt ||
        ' reward (' || COALESCE(p_reference_type, '') || ':' || COALESCE(p_reference_id, '') ||
        '). Net approved credit: ₹' || v_net_credit || ', Remaining deficit: ₹' || v_new_deficit
      );
    END IF;

    -- Always record the GROSS positive approved reward in wallet_ledger so
    -- SUM(commission_approved + admin_adjustment) - SUM(commission_reversed) - SUM(paid)
    -- reconciles accurately across deficit recoveries without double-subtracting reversals.
    PERFORM set_config('clickbarry.wallet_synced_in_fn', 'on', true);
    INSERT INTO public.wallet_ledger (
      wallet_id, affiliate_id, entry_type, amount, balance_after,
      reference_type, reference_id, description
    ) VALUES (
      v_wallet.id, p_affiliate_id, 'commission_approved', v_amt, COALESCE(v_new_spendable, 0),
      p_reference_type, p_reference_id,
      CASE
        WHEN v_deficit_offset > 0 THEN
          COALESCE(NULLIF(TRIM(p_description), ''), 'Referral commission credited') ||
          ' (₹' || v_deficit_offset || ' applied to clawback deficit; net spendable added: ₹' || v_net_credit || ')'
        ELSE COALESCE(NULLIF(TRIM(p_description), ''), 'Referral commission credited')
      END
    );
    PERFORM set_config('clickbarry.wallet_synced_in_fn', 'off', true);

  ELSIF p_action = 'reverse_pending' THEN
    v_deducted := ROUND(LEAST(v_amt, GREATEST(0, COALESCE(v_wallet.pending_commission, 0))), 2);
    v_shortfall := ROUND(v_amt - v_deducted, 2);

    UPDATE public.affiliate_wallets
    SET pending_commission = ROUND(COALESCE(pending_commission, 0) - v_deducted, 2),
        updated_at = NOW()
    WHERE id = v_wallet.id;

    IF v_shortfall > 0 THEN
      INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
      VALUES (
        'system@clickbarry.com',
        'WALLET_PENDING_DISCREPANCY',
        'affiliate',
        p_affiliate_id::text,
        'Pending reversal shortfall of ₹' || v_shortfall || ' (' ||
        COALESCE(p_reference_type, '') || ':' || COALESCE(p_reference_id, '') ||
        '). Expected pending >= ₹' || v_amt || ', actual pending was ₹' || COALESCE(v_wallet.pending_commission, 0)
      );
      INSERT INTO public.referral_fraud_logs (user_id, referrer_id, event_type, severity, details, metadata)
      VALUES (
        NULL, p_affiliate_id, 'wallet_accounting_discrepancy', 'high',
        'Pending balance discrepancy on reversal: expected ₹' || v_amt || ', had ₹' || COALESCE(v_wallet.pending_commission, 0),
        jsonb_build_object('action', p_action, 'reference_type', p_reference_type, 'reference_id', p_reference_id, 'shortfall', v_shortfall)
      );
    END IF;

  ELSIF p_action = 'reverse_approved' THEN
    -- Idempotent check: never double-reverse the same ledger reference
    IF EXISTS (
      SELECT 1 FROM public.wallet_ledger
      WHERE reference_type = p_reference_type
        AND reference_id = p_reference_id
        AND entry_type = 'commission_reversed'
    ) THEN
      RETURN;
    END IF;

    -- Never touch reserved_balance (locked by pending withdrawals) and never silently clamp shortfall:
    -- reclaim unreserved total_approved_earnings first, record any unrecovered difference in clawback_deficit_balance.
    v_reclaimable := GREATEST(0, ROUND(COALESCE(v_wallet.total_approved_earnings, 0) - COALESCE(v_wallet.reserved_balance, 0), 2));
    v_deducted := ROUND(LEAST(v_amt, v_reclaimable), 2);
    v_shortfall := ROUND(v_amt - v_deducted, 2);

    UPDATE public.affiliate_wallets
    SET total_approved_earnings = ROUND(COALESCE(total_approved_earnings, 0) - v_deducted, 2),
        clawback_deficit_balance = ROUND(COALESCE(clawback_deficit_balance, 0) + v_shortfall, 2),
        total_reversed_amount = ROUND(COALESCE(total_reversed_amount, 0) + v_amt, 2),
        updated_at = NOW()
    WHERE id = v_wallet.id
    RETURNING
      total_approved_earnings,
      clawback_deficit_balance,
      GREATEST(0::numeric, ROUND(total_approved_earnings - reserved_balance - clawback_deficit_balance, 2))
    INTO v_new_approved, v_new_deficit, v_new_spendable;

    IF v_shortfall > 0 THEN
      INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
      VALUES (
        'system@clickbarry.com',
        'WALLET_CLAWBACK_DEFICIT',
        'affiliate',
        p_affiliate_id::text,
        'Reversal of ₹' || v_amt || ' exceeded unreserved wallet balance (reclaimed ₹' || v_deducted ||
        ', reserved ₹' || COALESCE(v_wallet.reserved_balance, 0) || '). Added ₹' || v_shortfall ||
        ' to clawback_deficit_balance (new deficit: ₹' || v_new_deficit || ').'
      );
      INSERT INTO public.referral_fraud_logs (user_id, referrer_id, event_type, severity, details, metadata)
      VALUES (
        NULL, p_affiliate_id, 'wallet_accounting_discrepancy', 'high',
        'Clawback deficit of ₹' || v_shortfall || ' recorded on reversal of ₹' || v_amt,
        jsonb_build_object(
          'reference_type', p_reference_type,
          'reference_id', p_reference_id,
          'reversed_amount', v_amt,
          'reclaimed_amount', v_deducted,
          'shortfall', v_shortfall,
          'new_deficit', v_new_deficit
        )
      );
    END IF;

    -- Always insert positive amount (> 0) using 'commission_reversed' entry_type so
    -- chk_ledger_amount_positive (amount > 0) remains satisfied while recording exact reversal.
    PERFORM set_config('clickbarry.wallet_synced_in_fn', 'on', true);
    INSERT INTO public.wallet_ledger (
      wallet_id, affiliate_id, entry_type, amount, balance_after,
      reference_type, reference_id, description
    ) VALUES (
      v_wallet.id, p_affiliate_id, 'commission_reversed', v_amt, COALESCE(v_new_spendable, 0),
      p_reference_type, p_reference_id,
      COALESCE(NULLIF(TRIM(p_description), ''), 'Referral commission reversed') ||
      CASE WHEN v_shortfall > 0 THEN ' (Clawback deficit recorded: ₹' || v_shortfall || ')' ELSE '' END
    );
    PERFORM set_config('clickbarry.wallet_synced_in_fn', 'off', true);
  END IF;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('clickbarry.wallet_synced_in_fn', 'off', true);
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_wallet_referral_entry(UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_wallet_referral_entry(UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT) TO service_role;

-- Sync affiliate_wallets when wallet_ledger receives direct inserts (e.g., admin creditApprovedCommission)
CREATE OR REPLACE FUNCTION public.sync_wallet_on_ledger_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet RECORD;
  v_amt NUMERIC;
  v_deficit_offset NUMERIC;
  v_net_credit NUMERIC;
BEGIN
  IF current_setting('clickbarry.wallet_synced_in_fn', true) = 'on' THEN
    RETURN NEW;
  END IF;

  -- Withdrawal lifecycle transitions are reconciled by withdrawal_requests triggers
  IF NEW.entry_type NOT IN ('commission_approved', 'admin_adjustment') THEN
    RETURN NEW;
  END IF;

  v_amt := ROUND(GREATEST(0, COALESCE(NEW.amount, 0)), 2);
  IF NEW.affiliate_id IS NULL OR v_amt <= 0 THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.affiliate_wallets (affiliate_id)
  VALUES (NEW.affiliate_id)
  ON CONFLICT (affiliate_id) DO NOTHING;

  SELECT * INTO v_wallet
  FROM public.affiliate_wallets
  WHERE affiliate_id = NEW.affiliate_id
  FOR UPDATE;

  v_deficit_offset := ROUND(LEAST(v_amt, GREATEST(0, COALESCE(v_wallet.clawback_deficit_balance, 0))), 2);
  v_net_credit := ROUND(v_amt - v_deficit_offset, 2);

  UPDATE public.affiliate_wallets
  SET clawback_deficit_balance = ROUND(COALESCE(clawback_deficit_balance, 0) - v_deficit_offset, 2),
      total_approved_earnings = ROUND(COALESCE(total_approved_earnings, 0) + v_net_credit, 2),
      updated_at = NOW()
  WHERE id = v_wallet.id;

  IF v_deficit_offset > 0 THEN
    INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
    VALUES (
      'system@clickbarry.com',
      'WALLET_DEFICIT_RECOVERED',
      'affiliate',
      NEW.affiliate_id::text,
      'Recovered ₹' || v_deficit_offset || ' clawback deficit from direct ledger credit ₹' || v_amt
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_wallet_on_ledger_insert() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_wallet_on_ledger_insert ON public.wallet_ledger;
CREATE TRIGGER trg_sync_wallet_on_ledger_insert
  AFTER INSERT ON public.wallet_ledger
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_wallet_on_ledger_insert();

-- Enforce withdrawal_requests state transitions and atomic wallet reserve/release/settlement
CREATE OR REPLACE FUNCTION public.protect_withdrawal_request_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet RECORD;
  v_spendable NUMERIC;
  v_web_fee NUMERIC;
  v_payout_fee NUMERIC;
  v_fee_pct NUMERIC := 5.00;
  v_min_amt NUMERIC := 0;
  v_max_amt NUMERIC := 0;
  v_withdrawals_enabled BOOLEAN := true;
  v_is_trusted BOOLEAN;
BEGIN
  v_is_trusted := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
  );

  IF TG_OP = 'INSERT' THEN
    IF NEW.amount IS NULL OR NEW.amount <= 0 THEN
      RAISE EXCEPTION 'Withdrawal amount must be greater than zero.';
    END IF;

    -- Non-trusted inserts must always enter as pending and obey server withdrawal rules
    IF NOT v_is_trusted THEN
      NEW.status := 'pending';
      NEW.processed_by := NULL;
      NEW.processed_at := NULL;
      NEW.transaction_reference := NULL;

      SELECT is_withdrawals_enabled, min_withdrawal_amount, max_withdrawal_amount
      INTO v_withdrawals_enabled, v_min_amt, v_max_amt
      FROM public.payout_settings
      WHERE id = 'default'
      LIMIT 1;

      IF v_withdrawals_enabled IS FALSE THEN
        RAISE EXCEPTION 'Withdrawals are currently paused by Admin.';
      END IF;

      IF COALESCE(v_min_amt, 0) <= 0 OR COALESCE(v_max_amt, 0) <= 0 THEN
        SELECT
          COALESCE(NULLIF(v_min_amt, 0), min_withdrawal_amount, 500),
          COALESCE(NULLIF(v_max_amt, 0), max_withdrawal_amount, 100000)
        INTO v_min_amt, v_max_amt
        FROM public.website_settings
        WHERE id = 'clickbarry_main'
        LIMIT 1;
      END IF;

      IF COALESCE(v_min_amt, 500) > 0 AND NEW.amount < v_min_amt THEN
        RAISE EXCEPTION 'Minimum withdrawal amount is ₹%.', v_min_amt;
      END IF;

      IF COALESCE(v_max_amt, 100000) > 0 AND NEW.amount > v_max_amt THEN
        RAISE EXCEPTION 'Maximum withdrawal limit is ₹% per transaction.', v_max_amt;
      END IF;
    END IF;

    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'New withdrawal requests must start in pending status.';
    END IF;

    INSERT INTO public.affiliate_wallets (affiliate_id)
    VALUES (NEW.affiliate_id)
    ON CONFLICT (affiliate_id) DO NOTHING;

    SELECT * INTO v_wallet
    FROM public.affiliate_wallets
    WHERE affiliate_id = NEW.affiliate_id
    FOR UPDATE;

    v_spendable := ROUND(
      COALESCE(v_wallet.total_approved_earnings, 0)
      - COALESCE(v_wallet.reserved_balance, 0)
      - COALESCE(v_wallet.clawback_deficit_balance, 0),
      2
    );

    IF v_spendable < ROUND(NEW.amount, 2) THEN
      RAISE EXCEPTION 'Insufficient spendable wallet balance (spendable: ₹%, deficit: ₹%, requested: ₹%).',
        v_spendable, COALESCE(v_wallet.clawback_deficit_balance, 0), NEW.amount;
    END IF;

    -- Strictly determine withdrawal fee server-side from website_settings (fallback payout_settings, default 5.00%).
    -- NEVER trust any client-supplied platform_fee_pct, platform_fee_amount, or net_payable_amount.
    SELECT withdrawal_fee_percentage INTO v_web_fee
    FROM public.website_settings
    WHERE id = 'clickbarry_main'
    LIMIT 1;

    SELECT withdrawal_fee_percentage INTO v_payout_fee
    FROM public.payout_settings
    WHERE id = 'default'
    LIMIT 1;

    v_fee_pct := ROUND(COALESCE(NULLIF(v_web_fee, 0), NULLIF(v_payout_fee, 0), 5.00), 2);
    IF v_fee_pct <= 0 OR v_fee_pct > 100 THEN
      v_fee_pct := 5.00;
    END IF;

    NEW.platform_fee_pct := v_fee_pct;
    NEW.platform_fee_amount := ROUND(NEW.amount * (v_fee_pct / 100.0), 2);
    NEW.net_payable_amount := ROUND(NEW.amount - NEW.platform_fee_amount, 2);

    UPDATE public.affiliate_wallets
    SET reserved_balance = ROUND(COALESCE(reserved_balance, 0) + NEW.amount, 2),
        updated_at = NOW()
    WHERE id = v_wallet.id;

    NEW.created_at := COALESCE(NEW.created_at, NOW());
    NEW.updated_at := NOW();
    RETURN NEW;

  ELSIF TG_OP = 'UPDATE' THEN
    -- Prevent altering immutable identity, amount, or server-computed fee fields after creation
    NEW.affiliate_id := OLD.affiliate_id;
    NEW.request_number := OLD.request_number;
    NEW.amount := OLD.amount;
    NEW.platform_fee_pct := OLD.platform_fee_pct;
    NEW.platform_fee_amount := OLD.platform_fee_amount;
    NEW.net_payable_amount := OLD.net_payable_amount;

    IF OLD.status = NEW.status THEN
      NEW.updated_at := NOW();
      RETURN NEW;
    END IF;

    -- Terminal states cannot transition
    IF OLD.status IN ('paid', 'rejected', 'cancelled') THEN
      RAISE EXCEPTION 'Withdrawal request % is already in terminal status "%" and cannot change to "%".',
        OLD.request_number, OLD.status, NEW.status;
    END IF;

    IF NEW.status NOT IN ('pending', 'approved', 'processing', 'paid', 'rejected', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid withdrawal status: %', NEW.status;
    END IF;

    SELECT * INTO v_wallet
    FROM public.affiliate_wallets
    WHERE affiliate_id = OLD.affiliate_id
    FOR UPDATE;

    IF v_wallet.id IS NULL THEN
      RAISE EXCEPTION 'Affiliate wallet not found for withdrawal reconciliation (%).', OLD.request_number;
    END IF;

    IF NEW.status IN ('rejected', 'cancelled') THEN
      IF ROUND(COALESCE(v_wallet.reserved_balance, 0), 2) < ROUND(OLD.amount, 2) THEN
        INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
        VALUES (
          'system@clickbarry.com',
          'WALLET_RESERVATION_DISCREPANCY',
          'withdrawal',
          OLD.id::text,
          'Cannot release withdrawal ' || OLD.request_number || ': reserved_balance ₹' ||
          COALESCE(v_wallet.reserved_balance, 0) || ' < request amount ₹' || OLD.amount
        );
        RAISE EXCEPTION 'Wallet reserved_balance (₹%) is less than withdrawal amount (₹%); refusing to clamp.',
          COALESCE(v_wallet.reserved_balance, 0), OLD.amount;
      END IF;

      UPDATE public.affiliate_wallets
      SET reserved_balance = ROUND(reserved_balance - OLD.amount, 2),
          updated_at = NOW()
      WHERE id = v_wallet.id;

    ELSIF NEW.status = 'paid' THEN
      IF NULLIF(TRIM(COALESCE(NEW.transaction_reference, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Transaction reference (UPI Ref / UTR) is required to mark withdrawal % as paid.', OLD.request_number;
      END IF;

      IF ROUND(COALESCE(v_wallet.reserved_balance, 0), 2) < ROUND(OLD.amount, 2)
         OR ROUND(COALESCE(v_wallet.total_approved_earnings, 0), 2) < ROUND(OLD.amount, 2) THEN
        INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
        VALUES (
          'system@clickbarry.com',
          'WALLET_SETTLEMENT_DISCREPANCY',
          'withdrawal',
          OLD.id::text,
          'Cannot settle withdrawal ' || OLD.request_number || ' (₹' || OLD.amount ||
          '): reserved=₹' || COALESCE(v_wallet.reserved_balance, 0) ||
          ', approved=₹' || COALESCE(v_wallet.total_approved_earnings, 0)
        );
        RAISE EXCEPTION 'Wallet balance discrepancy prevents settling withdrawal % without clamping.', OLD.request_number;
      END IF;

      UPDATE public.affiliate_wallets
      SET reserved_balance = ROUND(reserved_balance - OLD.amount, 2),
          total_approved_earnings = ROUND(total_approved_earnings - OLD.amount, 2),
          total_paid = ROUND(COALESCE(total_paid, 0) + OLD.amount, 2),
          updated_at = NOW()
      WHERE id = v_wallet.id;
    END IF;

    NEW.updated_at := NOW();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_withdrawal_request_lifecycle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_withdrawal_request_lifecycle ON public.withdrawal_requests;
CREATE TRIGGER trg_protect_withdrawal_request_lifecycle
  BEFORE INSERT OR UPDATE ON public.withdrawal_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_withdrawal_request_lifecycle();

-- Idempotent reconciliation helper (safe across deficit recoveries & historical ledgers)
CREATE OR REPLACE FUNCTION public.reconcile_affiliate_wallets()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
  v_net_approved NUMERIC;
  v_calc_approved NUMERIC;
  v_calc_deficit NUMERIC;
  v_existing RECORD;
  v_reconciled_count INTEGER := 0;
BEGIN
  IF NOT (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
    OR public.is_admin()
  ) THEN
    RAISE EXCEPTION 'Unauthorized: only system/admin may run wallet reconciliation.';
  END IF;

  FOR v_rec IN
    WITH all_affiliates AS (
      SELECT affiliate_id FROM public.affiliate_wallets
      UNION
      SELECT affiliate_id FROM public.wallet_ledger
      UNION
      SELECT affiliate_id FROM public.withdrawal_requests
    ),
    ledger_totals AS (
      SELECT
        affiliate_id,
        COALESCE(SUM(CASE WHEN entry_type IN ('commission_approved', 'admin_adjustment') THEN amount ELSE 0 END), 0) AS approved_credits,
        COALESCE(SUM(CASE WHEN entry_type = 'commission_reversed' THEN amount ELSE 0 END), 0) AS reversed_debits
      FROM public.wallet_ledger
      GROUP BY affiliate_id
    ),
    wdr_totals AS (
      SELECT
        affiliate_id,
        COALESCE(SUM(CASE WHEN status IN ('pending', 'approved', 'processing') THEN amount ELSE 0 END), 0) AS active_reserved,
        COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0) AS paid_total
      FROM public.withdrawal_requests
      GROUP BY affiliate_id
    )
    SELECT
      a.affiliate_id,
      ROUND(COALESCE(l.approved_credits, 0), 2) AS approved_credits,
      ROUND(COALESCE(l.reversed_debits, 0), 2) AS reversed_debits,
      ROUND(COALESCE(w.active_reserved, 0), 2) AS active_reserved,
      ROUND(COALESCE(w.paid_total, 0), 2) AS paid_total
    FROM all_affiliates a
    LEFT JOIN ledger_totals l ON l.affiliate_id = a.affiliate_id
    LEFT JOIN wdr_totals w ON w.affiliate_id = a.affiliate_id
  LOOP
    INSERT INTO public.affiliate_wallets (affiliate_id)
    VALUES (v_rec.affiliate_id)
    ON CONFLICT (affiliate_id) DO NOTHING;

    SELECT * INTO v_existing
    FROM public.affiliate_wallets
    WHERE affiliate_id = v_rec.affiliate_id
    FOR UPDATE;

    -- Reconcile approved/deficit ONLY when ledger earnings/reversal history exists for this affiliate,
    -- so legacy direct wallet balances without prior ledger rows are never overwritten to zero.
    IF v_rec.approved_credits > 0 OR v_rec.reversed_debits > 0 THEN
      v_net_approved := ROUND(v_rec.approved_credits - v_rec.reversed_debits - v_rec.paid_total, 2);
      IF v_net_approved >= 0 THEN
        v_calc_approved := v_net_approved;
        v_calc_deficit := 0;
      ELSE
        v_calc_approved := 0;
        v_calc_deficit := ABS(v_net_approved);
      END IF;

      IF ROUND(COALESCE(v_existing.total_approved_earnings, 0), 2) IS DISTINCT FROM v_calc_approved
         OR ROUND(COALESCE(v_existing.reserved_balance, 0), 2) IS DISTINCT FROM v_rec.active_reserved
         OR ROUND(COALESCE(v_existing.total_paid, 0), 2) IS DISTINCT FROM v_rec.paid_total
         OR ROUND(COALESCE(v_existing.clawback_deficit_balance, 0), 2) IS DISTINCT FROM v_calc_deficit THEN

        INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
        VALUES (
          'system@clickbarry.com',
          'WALLET_MIGRATION_RECONCILED',
          'affiliate',
          v_rec.affiliate_id::text,
          'Reconciled wallet from ledger/withdrawals. Old(approved=' || COALESCE(v_existing.total_approved_earnings, 0) ||
          ', reserved=' || COALESCE(v_existing.reserved_balance, 0) || ', paid=' || COALESCE(v_existing.total_paid, 0) ||
          ', deficit=' || COALESCE(v_existing.clawback_deficit_balance, 0) ||
          ') -> New(approved=' || v_calc_approved || ', reserved=' || v_rec.active_reserved ||
          ', paid=' || v_rec.paid_total || ', deficit=' || v_calc_deficit || ')'
        );

        UPDATE public.affiliate_wallets
        SET total_approved_earnings = v_calc_approved,
            reserved_balance = v_rec.active_reserved,
            total_paid = v_rec.paid_total,
            total_reversed_amount = GREATEST(COALESCE(total_reversed_amount, 0), v_rec.reversed_debits),
            clawback_deficit_balance = v_calc_deficit,
            updated_at = NOW()
        WHERE affiliate_id = v_rec.affiliate_id;

        v_reconciled_count := v_reconciled_count + 1;
      END IF;
    ELSIF v_rec.active_reserved > 0 OR v_rec.paid_total > 0 THEN
      IF ROUND(COALESCE(v_existing.reserved_balance, 0), 2) IS DISTINCT FROM v_rec.active_reserved
         OR ROUND(COALESCE(v_existing.total_paid, 0), 2) IS DISTINCT FROM v_rec.paid_total THEN
        UPDATE public.affiliate_wallets
        SET reserved_balance = GREATEST(COALESCE(reserved_balance, 0), v_rec.active_reserved),
            total_paid = GREATEST(COALESCE(total_paid, 0), v_rec.paid_total),
            updated_at = NOW()
        WHERE affiliate_id = v_rec.affiliate_id;

        v_reconciled_count := v_reconciled_count + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN v_reconciled_count;
END;
$$;

-- Keep the global wallet reconciliation routine server-only. Do not grant it to
-- authenticated users: it updates every affiliate wallet, not just the caller.\nREVOKE ALL ON FUNCTION public.reconcile_affiliate_wallets() FROM PUBLIC, anon, authenticated;\nGRANT EXECUTE ON FUNCTION public.reconcile_affiliate_wallets() TO service_role;\n\n-- Intentionally do NOT execute reconciliation during schema migration.\n-- Run SELECT public.reconcile_affiliate_wallets() only after reviewing the\n-- read-only pre-migration wallet discrepancy report and obtaining explicit approval.

-- Atomic RPC: Authenticated affiliate submits withdrawal request + matching wallet_ledger reservation
CREATE OR REPLACE FUNCTION public.submit_withdrawal_request(
  p_amount NUMERIC,
  p_payment_method TEXT,
  p_upi_id TEXT DEFAULT NULL,
  p_account_holder_name TEXT DEFAULT NULL,
  p_bank_account_number TEXT DEFAULT NULL,
  p_ifsc_code TEXT DEFAULT NULL,
  p_bank_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_amt NUMERIC;
  v_method TEXT;
  v_req_num TEXT;
  v_req public.withdrawal_requests%ROWTYPE;
  v_wallet public.affiliate_wallets%ROWTYPE;
  v_ledger public.wallet_ledger%ROWTYPE;
  v_spendable NUMERIC;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to submit a withdrawal request.';
  END IF;

  v_amt := ROUND(COALESCE(p_amount, 0), 2);
  IF v_amt <= 0 THEN
    RAISE EXCEPTION 'Withdrawal amount must be greater than zero.';
  END IF;

  v_method := LOWER(TRIM(COALESCE(p_payment_method, '')));
  IF v_method NOT IN ('upi', 'bank_transfer') THEN
    RAISE EXCEPTION 'Invalid payment method. Must be upi or bank_transfer.';
  END IF;

  IF v_method = 'upi' THEN
    IF NULLIF(TRIM(COALESCE(p_upi_id, '')), '') IS NULL OR POSITION('@' IN TRIM(p_upi_id)) = 0 THEN
      RAISE EXCEPTION 'Valid UPI ID is required.';
    END IF;
  ELSE
    IF NULLIF(TRIM(COALESCE(p_account_holder_name, '')), '') IS NULL
       OR LENGTH(TRIM(COALESCE(p_bank_account_number, ''))) < 8
       OR LENGTH(TRIM(COALESCE(p_ifsc_code, ''))) < 9 THEN
      RAISE EXCEPTION 'Complete bank account details and valid IFSC code are required.';
    END IF;
  END IF;

  v_req_num := 'WDR-' || TO_CHAR(NOW(), 'YYYY') || '-' ||
    LPAD((10000 + FLOOR(RANDOM() * 89999))::INT::TEXT, 5, '0') || '-' ||
    UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 4));

  INSERT INTO public.withdrawal_requests (
    request_number, affiliate_id, amount, payment_method,
    upi_id, account_holder_name, bank_account_number, ifsc_code, bank_name, status
  ) VALUES (
    v_req_num,
    v_uid,
    v_amt,
    v_method,
    CASE WHEN v_method = 'upi' THEN TRIM(p_upi_id) ELSE NULL END,
    CASE WHEN v_method = 'bank_transfer' THEN TRIM(p_account_holder_name) ELSE NULL END,
    CASE WHEN v_method = 'bank_transfer' THEN TRIM(p_bank_account_number) ELSE NULL END,
    CASE WHEN v_method = 'bank_transfer' THEN UPPER(TRIM(p_ifsc_code)) ELSE NULL END,
    NULLIF(TRIM(COALESCE(p_bank_name, '')), ''),
    'pending'
  )
  RETURNING * INTO v_req;

  SELECT * INTO v_wallet
  FROM public.affiliate_wallets
  WHERE affiliate_id = v_uid;

  v_spendable := GREATEST(0::numeric, ROUND(
    COALESCE(v_wallet.total_approved_earnings, 0)
    - COALESCE(v_wallet.reserved_balance, 0)
    - COALESCE(v_wallet.clawback_deficit_balance, 0),
    2
  ));

  INSERT INTO public.wallet_ledger (
    wallet_id, affiliate_id, entry_type, amount, balance_after,
    reference_type, reference_id, description, created_by
  ) VALUES (
    v_wallet.id,
    v_uid,
    'withdrawal_reserved',
    v_req.amount,
    v_spendable,
    'withdrawal_request',
    v_req.request_number,
    'Reserved ₹' || v_req.amount || ' for Payout #' || v_req.request_number ||
      ' (' || v_req.platform_fee_pct || '% fee: ₹' || v_req.platform_fee_amount ||
      ', Net Payable: ₹' || v_req.net_payable_amount || ')',
    v_uid
  )
  RETURNING * INTO v_ledger;

  RETURN jsonb_build_object(
    'success', true,
    'request', to_jsonb(v_req),
    'wallet', to_jsonb(v_wallet),
    'ledger_entry', to_jsonb(v_ledger)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_withdrawal_request(NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_withdrawal_request(NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;

-- Atomic RPC: Super Admin processes withdrawal payout + ledger settlement/release + platform fee log
CREATE OR REPLACE FUNCTION public.admin_process_withdrawal_request(
  p_request_id UUID,
  p_new_status TEXT,
  p_transaction_reference TEXT DEFAULT NULL,
  p_admin_remarks TEXT DEFAULT NULL,
  p_rejection_reason TEXT DEFAULT NULL,
  p_payment_proof_url TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID;
  v_admin_email TEXT;
  v_old public.withdrawal_requests%ROWTYPE;
  v_req public.withdrawal_requests%ROWTYPE;
  v_wallet public.affiliate_wallets%ROWTYPE;
  v_ledger public.wallet_ledger%ROWTYPE;
  v_has_ledger BOOLEAN := false;
  v_spendable NUMERIC;
  v_status TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Super Admin privileges required.';
  END IF;

  v_admin_id := auth.uid();
  v_status := LOWER(TRIM(COALESCE(p_new_status, '')));
  IF v_status NOT IN ('approved', 'processing', 'paid', 'rejected') THEN
    RAISE EXCEPTION 'Invalid payout status update: %', p_new_status;
  END IF;

  SELECT * INTO v_old
  FROM public.withdrawal_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF v_old.id IS NULL THEN
    RAISE EXCEPTION 'Withdrawal request not found.';
  END IF;

  IF v_old.status IN ('paid', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Withdrawal request % is already terminal (%).', v_old.request_number, v_old.status;
  END IF;

  IF v_status = 'paid' AND NULLIF(TRIM(COALESCE(p_transaction_reference, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Transaction Reference (UPI Ref ID or Bank UTR) is required to mark payout as Paid.';
  END IF;

  IF v_status = 'rejected' AND NULLIF(TRIM(COALESCE(p_rejection_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Rejection reason is required when rejecting a withdrawal request.';
  END IF;

  UPDATE public.withdrawal_requests
  SET status = v_status,
      admin_remarks = COALESCE(NULLIF(TRIM(p_admin_remarks), ''), admin_remarks),
      rejection_reason = CASE
        WHEN v_status = 'rejected' THEN TRIM(p_rejection_reason)
        ELSE rejection_reason
      END,
      transaction_reference = COALESCE(NULLIF(TRIM(p_transaction_reference), ''), transaction_reference),
      payment_proof_url = COALESCE(NULLIF(TRIM(p_payment_proof_url), ''), payment_proof_url),
      processed_by = v_admin_id,
      processed_at = NOW(),
      updated_at = NOW()
  WHERE id = p_request_id
  RETURNING * INTO v_req;

  SELECT * INTO v_wallet
  FROM public.affiliate_wallets
  WHERE affiliate_id = v_req.affiliate_id;

  v_spendable := GREATEST(0::numeric, ROUND(
    COALESCE(v_wallet.total_approved_earnings, 0)
    - COALESCE(v_wallet.reserved_balance, 0)
    - COALESCE(v_wallet.clawback_deficit_balance, 0),
    2
  ));

  IF v_status = 'paid' THEN
    INSERT INTO public.wallet_ledger (
      wallet_id, affiliate_id, entry_type, amount, balance_after,
      reference_type, reference_id, description, created_by
    ) VALUES (
      v_wallet.id,
      v_req.affiliate_id,
      'withdrawal_paid',
      v_req.amount,
      v_spendable,
      'withdrawal_request',
      v_req.request_number,
      'Withdrawal Paid: Ref ' || COALESCE(v_req.transaction_reference, 'N/A'),
      v_admin_id
    )
    ON CONFLICT DO NOTHING
    RETURNING * INTO v_ledger;

    v_has_ledger := (v_ledger.id IS NOT NULL);

    IF COALESCE(v_req.platform_fee_amount, 0) > 0 AND NOT EXISTS (
      SELECT 1 FROM public.platform_fees
      WHERE source_type = 'affiliate_withdrawal_fee'
        AND reference_id = v_req.request_number
    ) THEN
      INSERT INTO public.platform_fees (
        source_type, reference_id, user_id, gross_amount,
        fee_percentage, fee_amount, net_amount, notes
      ) VALUES (
        'affiliate_withdrawal_fee',
        v_req.request_number,
        v_req.affiliate_id,
        v_req.amount,
        v_req.platform_fee_pct,
        v_req.platform_fee_amount,
        v_req.net_payable_amount,
        v_req.platform_fee_pct || '% Withdrawal fee on Payout #' || v_req.request_number ||
          ' (UTR: ' || COALESCE(v_req.transaction_reference, 'N/A') || ')'
      );
    END IF;
  ELSIF v_status = 'rejected' THEN
    INSERT INTO public.wallet_ledger (
      wallet_id, affiliate_id, entry_type, amount, balance_after,
      reference_type, reference_id, description, created_by
    ) VALUES (
      v_wallet.id,
      v_req.affiliate_id,
      'withdrawal_released',
      v_req.amount,
      v_spendable,
      'withdrawal_request',
      v_req.request_number,
      'Withdrawal Rejected: Funds released. Reason: ' || COALESCE(v_req.rejection_reason, 'Declined by Admin'),
      v_admin_id
    )
    ON CONFLICT DO NOTHING
    RETURNING * INTO v_ledger;

    v_has_ledger := (v_ledger.id IS NOT NULL);
  END IF;

  SELECT COALESCE(email, 'gnetam108@gmail.com') INTO v_admin_email
  FROM auth.users WHERE id = v_admin_id;

  INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
  VALUES (
    v_admin_email,
    'WITHDRAWAL_' || UPPER(v_status),
    'withdrawal',
    v_req.request_number,
    'Updated withdrawal #' || v_req.request_number || ' from ' || v_old.status || ' to ' || v_status ||
      CASE WHEN v_req.transaction_reference IS NOT NULL THEN ' (Ref: ' || v_req.transaction_reference || ')' ELSE '' END
  );

  RETURN jsonb_build_object(
    'success', true,
    'request', to_jsonb(v_req),
    'wallet', to_jsonb(v_wallet),
    'ledger_entry', CASE WHEN v_has_ledger THEN to_jsonb(v_ledger) ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_process_withdrawal_request(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_process_withdrawal_request(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;

-- Atomic RPC: Super Admin credits an affiliate wallet commission accurately with target affiliate balance_after
CREATE OR REPLACE FUNCTION public.admin_credit_affiliate_commission(
  p_affiliate_id UUID,
  p_amount NUMERIC,
  p_order_ref TEXT,
  p_description TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_amt NUMERIC;
  v_ref TEXT;
  v_wallet public.affiliate_wallets%ROWTYPE;
  v_ledger public.wallet_ledger%ROWTYPE;
  v_admin_email TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Super Admin privileges required.';
  END IF;

  v_amt := ROUND(COALESCE(p_amount, 0), 2);
  v_ref := NULLIF(TRIM(COALESCE(p_order_ref, '')), '');
  IF p_affiliate_id IS NULL OR v_amt <= 0 OR v_ref IS NULL THEN
    RAISE EXCEPTION 'Valid affiliate_id, positive amount, and order reference are required.';
  END IF;

  PERFORM public.apply_wallet_referral_entry(
    p_affiliate_id,
    'direct_approved',
    v_amt,
    'commission_record',
    v_ref,
    COALESCE(NULLIF(TRIM(p_description), ''), 'Affiliate Commission approved for Order #' || v_ref)
  );

  SELECT * INTO v_wallet FROM public.affiliate_wallets WHERE affiliate_id = p_affiliate_id;
  SELECT * INTO v_ledger
  FROM public.wallet_ledger
  WHERE affiliate_id = p_affiliate_id
    AND reference_type = 'commission_record'
    AND reference_id = v_ref
    AND entry_type = 'commission_approved'
  ORDER BY created_at DESC
  LIMIT 1;

  SELECT COALESCE(email, 'gnetam108@gmail.com') INTO v_admin_email
  FROM auth.users WHERE id = auth.uid();

  INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
  VALUES (
    v_admin_email,
    'COMMISSION_WALLET_CREDITED',
    'affiliate',
    p_affiliate_id::text,
    'Credited ₹' || v_amt || ' for order reference ' || v_ref
  );

  RETURN jsonb_build_object(
    'success', true,
    'wallet', to_jsonb(v_wallet),
    'ledger_entry', CASE WHEN v_ledger.id IS NOT NULL THEN to_jsonb(v_ledger) ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_credit_affiliate_commission(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_credit_affiliate_commission(UUID, NUMERIC, TEXT, TEXT) TO authenticated, service_role;

-- Safe non-PII public seller summary helper for marketplace cards
CREATE OR REPLACE FUNCTION public.get_public_seller_summaries(p_seller_ids UUID[])
RETURNS TABLE (
  id UUID,
  full_name TEXT,
  seller_verified BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    COALESCE(NULLIF(TRIM(p.full_name), ''), 'Verified Creator')::TEXT AS full_name,
    COALESCE(p.seller_verified, false)::BOOLEAN AS seller_verified
  FROM public.profiles p
  WHERE p.id = ANY(p_seller_ids)
    AND p.status = 'active';
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_seller_summaries(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_public_seller_summaries(UUID[]) TO authenticated, service_role;

-- Safe helper checking whether a product's seller is active and holds an active pass/admin status
CREATE OR REPLACE FUNCTION public.is_active_seller_product(p_seller_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_seller_id
      AND p.status = 'active'
      AND (p.role = 'admin' OR p.subscription_status = 'active')
  );
$$;

REVOKE ALL ON FUNCTION public.is_active_seller_product(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_seller_product(UUID) TO authenticated, service_role;

-- Guard referral_commissions state transitions:
--   * pending  -> approved | reversed   (NEVER pending -> paid directly)
--   * approved -> paid     | reversed   (NEVER back to pending; paid does NOT double-credit wallet)
--   * paid     -> reversed              (NEVER back to pending or approved)
--   * reversed -> TERMINAL              (cannot transition to any other status)
CREATE OR REPLACE FUNCTION public.protect_referral_commission_transitions()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.status NOT IN ('pending', 'approved', 'paid', 'reversed') THEN
      RAISE EXCEPTION 'Invalid referral commission status: %', NEW.status;
    END IF;

    IF OLD.status = 'reversed' AND NEW.status IS DISTINCT FROM 'reversed' THEN
      RAISE EXCEPTION 'Reversed referral commission (%) is terminal and cannot transition to %.', OLD.id, NEW.status;
    END IF;

    IF OLD.status = 'pending' AND NEW.status = 'paid' THEN
      RAISE EXCEPTION 'Pending referral commission (%) cannot transition directly to paid; approve it first.', OLD.id;
    END IF;

    IF OLD.status = 'approved' AND NEW.status = 'pending' THEN
      RAISE EXCEPTION 'Approved referral commission (%) cannot revert to pending.', OLD.id;
    END IF;

    IF OLD.status = 'paid' AND NEW.status IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'Paid referral commission (%) cannot revert to %.', OLD.id, NEW.status;
    END IF;

    IF OLD.status IN ('approved', 'paid', 'reversed') THEN
      IF NEW.referrer_id IS DISTINCT FROM OLD.referrer_id
         OR NEW.referred_user_id IS DISTINCT FROM OLD.referred_user_id
         OR NEW.reward_type IS DISTINCT FROM OLD.reward_type
         OR NEW.source_type IS DISTINCT FROM OLD.source_type
         OR NEW.source_transaction_id IS DISTINCT FROM OLD.source_transaction_id
         OR NEW.gross_reference_amount IS DISTINCT FROM OLD.gross_reference_amount
         OR NEW.deductions_amount IS DISTINCT FROM OLD.deductions_amount
         OR NEW.commission_rate IS DISTINCT FROM OLD.commission_rate
         OR NEW.reward_amount IS DISTINCT FROM OLD.reward_amount
         OR NEW.base_amount IS DISTINCT FROM OLD.base_amount THEN
        RAISE EXCEPTION 'Immutable referral commission financial fields cannot be edited after approval/settlement.';
      END IF;
    END IF;

    NEW.updated_at := NOW();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_referral_commission_transitions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_referral_commission_transitions ON public.referral_commissions;
CREATE TRIGGER trg_protect_referral_commission_transitions
  BEFORE UPDATE ON public.referral_commissions
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_referral_commission_transitions();

-- ------------------------------------------------------------------------------
-- 6. PROFILE PRIVILEGE GUARD & SIGNUP ATTRIBUTION (ZERO ESCALATION)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bypass TEXT;
  v_is_trusted BOOLEAN;
BEGIN
  v_bypass := current_setting('clickbarry.bypass_profile_guard', true);

  v_is_trusted := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
    OR public.is_admin()
    OR v_bypass = 'on'
  );

  IF TG_OP = 'UPDATE' THEN
    -- Immutable referral_code once assigned
    IF OLD.referral_code IS NOT NULL AND TRIM(OLD.referral_code) <> '' THEN
      NEW.referral_code := OLD.referral_code;
    END IF;

    -- Immutable referred_by once linked (never overwritten unless trusted explicit repair)
    IF OLD.referred_by IS NOT NULL AND NEW.referred_by IS DISTINCT FROM OLD.referred_by THEN
      IF NOT v_is_trusted THEN
        INSERT INTO public.referral_fraud_logs (user_id, referrer_id, event_type, severity, details)
        VALUES (
          OLD.id,
          OLD.referred_by,
          'immutable_referrer_tamper',
          'high',
          'Blocked attempt to modify immutable referred_by on profile ' || OLD.id::text
        );
      END IF;
      NEW.referred_by := OLD.referred_by;
    END IF;

    -- Non-trusted client cannot assign referred_by directly (must use bind_user_referral RPC)
    IF OLD.referred_by IS NULL AND NEW.referred_by IS NOT NULL AND NOT v_is_trusted THEN
      NEW.referred_by := NULL;
    END IF;

    -- Prevent self-referral
    IF NEW.referred_by = NEW.id THEN
      NEW.referred_by := OLD.referred_by;
    END IF;

    IF NOT v_is_trusted THEN
      -- Allow initial Google OAuth onboarding role selection (affiliate -> seller) ONLY within 2 minutes of signup
      -- while unpaid/unverified; NEVER allow 'admin' assignment.
      IF OLD.role = 'affiliate'
         AND NEW.role = 'seller'
         AND OLD.subscription_status = 'none'
         AND COALESCE(OLD.seller_verified, false) = false
         AND OLD.created_at >= NOW() - INTERVAL '2 minutes' THEN
        NEW.role := 'seller';
        UPDATE public.referrals
        SET referral_type = 'seller',
            updated_at = NOW()
        WHERE referred_user_id = OLD.id;
      ELSE
        NEW.role := OLD.role;
      END IF;

      NEW.status := OLD.status;
      NEW.seller_verified := OLD.seller_verified;
      NEW.subscription_status := OLD.subscription_status;
      NEW.subscription_price := OLD.subscription_price;
      NEW.membership_activated_at := OLD.membership_activated_at;
    ELSE
      -- Even trusted updates cannot turn arbitrary emails into 'admin' unless matching configured admin email
      IF NEW.role = 'admin' AND LOWER(TRIM(COALESCE(NEW.email, ''))) <> 'gnetam108@gmail.com' THEN
        NEW.role := OLD.role;
      END IF;
    END IF;

  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.referral_code IS NULL OR TRIM(NEW.referral_code) = '' THEN
      NEW.referral_code := 'CB' || UPPER(SUBSTRING(REPLACE(NEW.id::text, '-', ''), 1, 8));
    END IF;

    IF NEW.referred_by = NEW.id THEN
      NEW.referred_by := NULL;
    END IF;

    IF NOT v_is_trusted THEN
      IF NEW.role NOT IN ('affiliate', 'seller') THEN
        NEW.role := 'affiliate';
      END IF;
      NEW.status := 'active';
      NEW.seller_verified := false;
      NEW.subscription_status := 'none';
      NEW.membership_activated_at := NULL;
      NEW.referred_by := NULL;
    ELSE
      IF NEW.role = 'admin' AND LOWER(TRIM(COALESCE(NEW.email, ''))) <> 'gnetam108@gmail.com' THEN
        NEW.role := 'affiliate';
      END IF;
    END IF;
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_profile_privileges() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_profile_privileges ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileges
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_privileges();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  req_role TEXT;
  safe_role TEXT;
  gen_ref_code TEXT;
  meta_ref_code TEXT;
  v_referrer RECORD;
  v_ref_type TEXT;
  v_provider TEXT;
  v_is_google BOOLEAN;
BEGIN
  req_role := COALESCE(LOWER(TRIM(NEW.raw_user_meta_data->>'role')), 'affiliate');
  v_provider := COALESCE(LOWER(TRIM(NEW.raw_app_meta_data->>'provider')), 'email');
  v_is_google := (
    v_provider = 'google'
    OR (COALESCE(NEW.raw_app_meta_data->'providers', '[]'::jsonb) ? 'google' AND v_provider <> 'email')
  );

  -- Never assign Admin role via Google OAuth or for any email other than gnetam108@gmail.com
  IF LOWER(TRIM(COALESCE(NEW.email, ''))) = 'gnetam108@gmail.com' AND NOT v_is_google THEN
    safe_role := 'admin';
  ELSIF req_role = 'seller' THEN
    safe_role := 'seller';
  ELSE
    safe_role := 'affiliate';
  END IF;

  gen_ref_code := 'CB' || UPPER(SUBSTRING(REPLACE(NEW.id::text, '-', ''), 1, 8));

  PERFORM set_config('clickbarry.bypass_profile_guard', 'on', true);

  INSERT INTO public.profiles (id, email, full_name, role, status, subscription_status, referral_code)
  VALUES (
    NEW.id,
    LOWER(TRIM(NEW.email)),
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', SPLIT_PART(NEW.email, '@', 1)),
    safe_role,
    'active',
    'none',
    gen_ref_code
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    referral_code = COALESCE(NULLIF(public.profiles.referral_code, ''), EXCLUDED.referral_code);

  IF safe_role = 'admin' THEN
    INSERT INTO public.admin_users (id, email, role)
    VALUES (NEW.id, LOWER(TRIM(NEW.email)), 'super_admin')
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, role = 'super_admin';
  END IF;

  meta_ref_code := UPPER(TRIM(COALESCE(NEW.raw_user_meta_data->>'referral_code', '')));
  IF meta_ref_code <> '' THEN
    SELECT id, status, email INTO v_referrer
    FROM public.profiles
    WHERE UPPER(referral_code) = meta_ref_code
    LIMIT 1;

    IF v_referrer.id IS NULL THEN
      INSERT INTO public.referral_fraud_logs (user_id, attempted_code, event_type, severity, details)
      VALUES (NEW.id, meta_ref_code, 'invalid_referral_code', 'low', 'Invalid referral code passed during registration.');
    ELSIF v_referrer.id = NEW.id THEN
      INSERT INTO public.referral_fraud_logs (user_id, referrer_id, attempted_code, event_type, severity, details)
      VALUES (NEW.id, v_referrer.id, meta_ref_code, 'self_referral_blocked', 'high', 'Self-referral attempt blocked at signup.');
    ELSIF v_referrer.status <> 'active' THEN
      INSERT INTO public.referral_fraud_logs (user_id, referrer_id, attempted_code, event_type, severity, details)
      VALUES (NEW.id, v_referrer.id, meta_ref_code, 'suspended_referrer_blocked', 'medium', 'Suspended referrer blocked at signup.');
    ELSE
      v_ref_type := CASE WHEN safe_role = 'seller' THEN 'seller' ELSE 'affiliate' END;
      UPDATE public.profiles
      SET referred_by = v_referrer.id
      WHERE id = NEW.id AND referred_by IS NULL;

      INSERT INTO public.referrals (referrer_id, referred_user_id, referral_code_used, referral_type, status)
      VALUES (v_referrer.id, NEW.id, meta_ref_code, v_ref_type, 'active')
      ON CONFLICT (referred_user_id) DO NOTHING;
    END IF;
  END IF;

  PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

CREATE OR REPLACE FUNCTION public.bind_user_referral(p_referral_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_clean_code TEXT;
  v_user RECORD;
  v_referrer RECORD;
  v_ref_type TEXT;
  v_new_referral_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required');
  END IF;

  v_clean_code := UPPER(TRIM(COALESCE(p_referral_code, '')));
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Referral code is empty');
  END IF;

  SELECT id, email, role, referred_by, referral_code INTO v_user
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF v_user.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Profile not initialized');
  END IF;

  IF v_user.referred_by IS NOT NULL OR EXISTS (SELECT 1 FROM public.referrals WHERE referred_user_id = v_user_id) THEN
    INSERT INTO public.referral_fraud_logs (user_id, referrer_id, attempted_code, event_type, severity, details)
    VALUES (
      v_user_id, v_user.referred_by, v_clean_code, 'duplicate_referral_blocked', 'medium',
      'User ' || COALESCE(v_user.email, v_user_id::text) || ' attempted to bind another referral code (' || v_clean_code || ') after already being attributed.'
    );
    RETURN jsonb_build_object('success', false, 'code', 'already_referred', 'error', 'Referrer already permanently bound');
  END IF;

  SELECT id, email, status INTO v_referrer
  FROM public.profiles
  WHERE UPPER(referral_code) = v_clean_code
  LIMIT 1;

  IF v_referrer.id IS NULL THEN
    INSERT INTO public.referral_fraud_logs (user_id, attempted_code, event_type, severity, details)
    VALUES (
      v_user_id, v_clean_code, 'invalid_referral_code', 'low',
      'User ' || COALESCE(v_user.email, v_user_id::text) || ' presented unknown referral code: ' || v_clean_code
    );
    RETURN jsonb_build_object('success', false, 'code', 'invalid_code', 'error', 'Invalid referral code');
  END IF;

  IF v_referrer.id = v_user_id THEN
    INSERT INTO public.referral_fraud_logs (user_id, referrer_id, attempted_code, event_type, severity, details)
    VALUES (
      v_user_id, v_referrer.id, v_clean_code, 'self_referral_blocked', 'high',
      'Blocked self-referral attempt by ' || COALESCE(v_user.email, v_user_id::text) || ' using own code ' || v_clean_code
    );
    RETURN jsonb_build_object('success', false, 'code', 'self_referral', 'error', 'Self-referral is not allowed');
  END IF;

  IF v_referrer.status <> 'active' THEN
    INSERT INTO public.referral_fraud_logs (user_id, referrer_id, attempted_code, event_type, severity, details)
    VALUES (
      v_user_id, v_referrer.id, v_clean_code, 'suspended_referrer_blocked', 'medium',
      'Referral blocked because referrer account is suspended.'
    );
    RETURN jsonb_build_object('success', false, 'code', 'referrer_suspended', 'error', 'Referrer account is inactive');
  END IF;

  v_ref_type := CASE WHEN v_user.role = 'seller' THEN 'seller' ELSE 'affiliate' END;

  PERFORM set_config('clickbarry.bypass_profile_guard', 'on', true);

  UPDATE public.profiles
  SET referred_by = v_referrer.id
  WHERE id = v_user_id AND referred_by IS NULL;

  INSERT INTO public.referrals (referrer_id, referred_user_id, referral_code_used, referral_type, status)
  VALUES (v_referrer.id, v_user_id, v_clean_code, v_ref_type, 'active')
  ON CONFLICT (referred_user_id) DO NOTHING
  RETURNING id INTO v_new_referral_id;

  PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);

  INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
  VALUES (
    'system@clickbarry.com',
    'REFERRAL_BOUND',
    'referral',
    COALESCE(v_new_referral_id::text, v_user_id::text),
    'Bound ' || v_ref_type || ' ' || COALESCE(v_user.email, v_user_id::text) || ' to referrer ' || COALESCE(v_referrer.email, v_referrer.id::text) || ' via code ' || v_clean_code
  );

  RETURN jsonb_build_object(
    'success', true,
    'referrer_id', v_referrer.id,
    'referral_id', v_new_referral_id,
    'referral_type', v_ref_type
  );
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.bind_user_referral(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bind_user_referral(TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 6B. PRODUCT APPROVAL SECURITY & SUBMISSION GUARD (NO SELF-APPROVAL BYPASS)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_product_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_is_admin BOOLEAN;
  v_is_server BOOLEAN;
  v_has_active_seller BOOLEAN;
BEGIN
  v_uid := auth.uid();
  v_is_admin := public.is_admin();
  v_is_server := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
  );

  IF NEW.status IS NULL OR NEW.status NOT IN ('draft', 'published') THEN
    RAISE EXCEPTION 'Invalid product status "%". Allowed values: draft, published.', NEW.status;
  END IF;

  IF COALESCE(NEW.approval_status, 'pending') NOT IN ('pending', 'approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid product approval_status "%".', NEW.approval_status;
  END IF;

  IF NOT (v_is_admin OR v_is_server) THEN
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'Authentication required to create or update products.';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = v_uid
        AND p.status = 'active'
        AND p.role IN ('seller', 'admin')
        AND p.subscription_status = 'active'
    ) INTO v_has_active_seller;

    IF NOT v_has_active_seller THEN
      RAISE EXCEPTION 'Active Seller ₹999 Lifetime Membership is required to create or update products.';
    END IF;

    IF TG_OP = 'INSERT' THEN
      IF NEW.seller_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'Unauthorized: seller_id must match authenticated Seller.';
      END IF;

      IF COALESCE(NEW.approval_status, 'pending') <> 'pending' THEN
        RAISE EXCEPTION 'Only Admin (public.is_admin) can approve or reject products. New Seller products must start in pending status.';
      END IF;

      IF COALESCE(NEW.is_featured, false) = true THEN
        RAISE EXCEPTION 'Only Admin can mark products as featured.';
      END IF;

      IF NULLIF(TRIM(COALESCE(NEW.rejection_reason, '')), '') IS NOT NULL
         OR NULLIF(TRIM(COALESCE(NEW.admin_notes, '')), '') IS NOT NULL THEN
        RAISE EXCEPTION 'Only Admin can set product rejection reasons or moderation notes.';
      END IF;

      NEW.seller_id := v_uid;
      NEW.approval_status := 'pending';
      NEW.is_featured := false;
      NEW.rejection_reason := NULL;
      NEW.admin_notes := NULL;

    ELSIF TG_OP = 'UPDATE' THEN
      IF OLD.seller_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'Unauthorized: you can only edit your own products.';
      END IF;

      IF NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
        RAISE EXCEPTION 'Product ownership (seller_id) cannot be changed.';
      END IF;

      IF NEW.is_featured IS DISTINCT FROM OLD.is_featured THEN
        RAISE EXCEPTION 'Only Admin can change product featured status.';
      END IF;

      IF NEW.admin_notes IS DISTINCT FROM OLD.admin_notes THEN
        RAISE EXCEPTION 'Only Admin can modify admin moderation notes.';
      END IF;

      IF OLD.approval_status <> 'rejected' AND NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
        RAISE EXCEPTION 'Only Admin can modify product rejection reason.';
      END IF;

      -- Strictly prevent Sellers from approving, rejecting, or altering approval_status
      -- (including trying to bypass moderation via status = 'published' or any other field).
      IF OLD.approval_status <> 'approved' AND NEW.approval_status = 'approved' THEN
        RAISE EXCEPTION 'Only Admin (public.is_admin) can approve products.';
      END IF;

      IF OLD.approval_status <> 'rejected' AND NEW.approval_status = 'rejected' THEN
        RAISE EXCEPTION 'Only Admin (public.is_admin) can reject products.';
      END IF;

      IF OLD.approval_status = 'approved' AND NEW.approval_status IS DISTINCT FROM 'approved' THEN
        RAISE EXCEPTION 'Only Admin can change an approved product moderation status.';
      END IF;

      IF OLD.approval_status = 'pending' AND NEW.approval_status IS DISTINCT FROM 'pending' THEN
        RAISE EXCEPTION 'Only Admin can approve or reject a pending product.';
      END IF;

      -- When editing a previously rejected product, reset it to pending for Admin re-review
      IF OLD.approval_status = 'rejected' THEN
        IF NEW.approval_status NOT IN ('rejected', 'pending') THEN
          RAISE EXCEPTION 'Only Admin (public.is_admin) can approve products.';
        END IF;
        NEW.approval_status := 'pending';
        NEW.rejection_reason := NULL;
      ELSE
        NEW.approval_status := OLD.approval_status;
        NEW.rejection_reason := OLD.rejection_reason;
      END IF;

      NEW.is_featured := OLD.is_featured;
      NEW.admin_notes := OLD.admin_notes;
    END IF;
  ELSE
    -- Admin / trusted server normalization
    IF NEW.approval_status = 'approved' THEN
      NEW.rejection_reason := NULLIF(TRIM(COALESCE(NEW.rejection_reason, '')), '');
    END IF;
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_product_approval() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_product_approval ON public.products;
CREATE TRIGGER trg_protect_product_approval
  BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_product_approval();

CREATE OR REPLACE FUNCTION public.validate_product_submission_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_platform_fee_pct NUMERIC := 15.00;
  v_max_allowed NUMERIC;
BEGIN
  IF NEW.price IS NULL OR NEW.price <= 0 THEN
    RAISE EXCEPTION 'Product price must be greater than zero.';
  END IF;

  IF NEW.commission_rate IS NOT NULL AND NOT public.is_admin() THEN
    SELECT COALESCE(platform_fee_percentage, 15.00)
    INTO v_platform_fee_pct
    FROM public.website_settings
    WHERE id = 'clickbarry_main'
    LIMIT 1;

    v_max_allowed := 100.00 - COALESCE(v_platform_fee_pct, 15.00);

    IF NEW.commission_rate < 30 OR NEW.commission_rate > 100 THEN
      RAISE EXCEPTION 'Affiliate commission rate must be between 30%% and 100%%.';
    END IF;

    IF NEW.commission_rate > v_max_allowed THEN
      RAISE EXCEPTION 'Commission rate (% %%) exceeds Seller maximum allowed (% %%) after % %% platform fee.',
        NEW.commission_rate, v_max_allowed, v_platform_fee_pct;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_product_submission_rules() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_validate_product_submission ON public.products;
CREATE TRIGGER trg_validate_product_submission
  BEFORE INSERT OR UPDATE OF commission_rate, price ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_product_submission_rules();

-- ------------------------------------------------------------------------------
-- 7. RAZORPAY SELLER ₹999 VERIFICATION & ₹100 BONUS (SERVER-SIDE ONLY)
-- ------------------------------------------------------------------------------

-- A. Guard seller_membership_payments against forged or client-updated captures
CREATE OR REPLACE FUNCTION public.protect_seller_membership_payment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bypass TEXT;
  v_is_server BOOLEAN;
BEGIN
  v_bypass := current_setting('clickbarry.bypass_payment_guard', true);
  -- Strictly server/service_role only (even browser Admin sessions cannot forge Razorpay verification)
  v_is_server := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
    OR v_bypass = 'on'
  );

  IF NOT v_is_server THEN
    IF TG_OP = 'INSERT' THEN
      NEW.payment_gateway := 'razorpay';
      NEW.signature_verified := false;
      NEW.verification_source := NULL;
      NEW.razorpay_payment_id := NULL;
      NEW.razorpay_signature := NULL;
      NEW.membership_activated_at := NULL;
      NEW.verified_at := NULL;
      NEW.verified_by := NULL;
      NEW.amount := 999.00;
      NEW.amount_paise := 99900;
      NEW.currency := 'INR';
      IF NEW.status NOT IN ('created', 'pending') THEN
        NEW.status := 'created';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'Unauthorized modification of seller membership payment record.';
    END IF;
  ELSE
    IF NEW.status IN ('authorized', 'captured', 'refunded') OR NEW.signature_verified = true THEN
      IF NEW.payment_gateway <> 'razorpay'
         OR NULLIF(TRIM(COALESCE(NEW.razorpay_order_id, '')), '') IS NULL
         OR NULLIF(TRIM(COALESCE(NEW.razorpay_payment_id, '')), '') IS NULL
         OR NULLIF(TRIM(COALESCE(NEW.razorpay_signature, '')), '') IS NULL
         OR NEW.signature_verified IS DISTINCT FROM true
         OR NEW.verification_source NOT IN ('edge_hmac_checkout', 'edge_hmac_webhook')
         OR NEW.amount IS DISTINCT FROM 999.00
         OR NEW.amount_paise IS DISTINCT FROM 99900
         OR UPPER(TRIM(COALESCE(NEW.currency, ''))) <> 'INR' THEN
        RAISE EXCEPTION 'Razorpay membership payment requires verified Edge HMAC proof, order_id, payment_id, 99900 paise (₹999.00 INR).';
      END IF;
    END IF;
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_seller_membership_payment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_seller_membership_payment ON public.seller_membership_payments;
CREATE TRIGGER trg_protect_seller_membership_payment
  BEFORE INSERT OR UPDATE ON public.seller_membership_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_seller_membership_payment();

-- B. Internal ₹100 Seller referral bonus processor (requires BOTH active profile AND verified Razorpay captured payment)
DROP TRIGGER IF EXISTS trg_referral_on_seller_payment ON public.seller_membership_payments;
DROP FUNCTION IF EXISTS public.process_seller_referral_reward(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.process_seller_referral_reward(
  p_seller_id UUID,
  p_razorpay_payment_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seller RECORD;
  v_payment RECORD;
  v_ref RECORD;
  v_bonus NUMERIC := 100.00;
  v_reward_id UUID;
  v_clean_payment_id TEXT;
BEGIN
  IF NOT (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
    OR current_setting('clickbarry.bypass_payment_guard', true) = 'on'
  ) THEN
    RETURN jsonb_build_object('success', false, 'reason', 'Server service_role required');
  END IF;

  v_clean_payment_id := NULLIF(TRIM(COALESCE(p_razorpay_payment_id, '')), '');
  IF p_seller_id IS NULL OR v_clean_payment_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'reason', 'Missing seller_id or razorpay_payment_id');
  END IF;

  -- 1) Verify Seller account & active membership state
  SELECT id, role, status, seller_verified, subscription_status
  INTO v_seller
  FROM public.profiles
  WHERE id = p_seller_id;

  IF v_seller.id IS NULL
     OR v_seller.role <> 'seller'
     OR v_seller.status <> 'active'
     OR v_seller.subscription_status <> 'active'
     OR COALESCE(v_seller.seller_verified, false) = false THEN
    RETURN jsonb_build_object('success', false, 'reason', 'Seller membership is not verified active');
  END IF;

  -- 2) Verify genuine captured Razorpay ₹999 (99900 paise) payment with Edge HMAC verification
  SELECT *
  INTO v_payment
  FROM public.seller_membership_payments
  WHERE seller_id = p_seller_id
    AND razorpay_payment_id = v_clean_payment_id
    AND payment_gateway = 'razorpay'
    AND status = 'captured'
    AND signature_verified = true
    AND verification_source IN ('edge_hmac_checkout', 'edge_hmac_webhook')
    AND NULLIF(TRIM(COALESCE(razorpay_order_id, '')), '') IS NOT NULL
    AND amount = 999.00
    AND amount_paise = 99900
    AND UPPER(TRIM(COALESCE(currency, ''))) = 'INR'
  LIMIT 1;

  IF v_payment.id IS NULL THEN
    INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata)
    VALUES (
      p_seller_id,
      'unverified_payment_blocked',
      'high',
      'Blocked ₹100 Seller referral bonus because no verified captured Razorpay ₹999 (99900 paise) payment was found.',
      jsonb_build_object('razorpay_payment_id', v_clean_payment_id)
    );
    RETURN jsonb_build_object('success', false, 'reason', 'Verified captured Razorpay ₹999 payment not found');
  END IF;

  -- 3) Verify active referral attribution & active referrer
  SELECT * INTO v_ref
  FROM public.referrals
  WHERE referred_user_id = p_seller_id
    AND status = 'active'
  LIMIT 1;

  IF v_ref.id IS NULL OR v_ref.referrer_id = p_seller_id THEN
    RETURN jsonb_build_object('success', false, 'reason', 'No eligible active referral record found');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_ref.referrer_id AND status = 'active') THEN
    RETURN jsonb_build_object('success', false, 'reason', 'Referrer account is suspended');
  END IF;

  SELECT COALESCE(seller_referral_bonus, 100.00) INTO v_bonus
  FROM public.website_settings
  WHERE id = 'clickbarry_main'
  LIMIT 1;

  INSERT INTO public.referral_commissions (
    referrer_id, referred_user_id, referral_id, reward_type, source_type,
    source_transaction_id, gross_reference_amount, deductions_amount, base_amount,
    commission_rate, reward_amount, status, notes
  )
  VALUES (
    v_ref.referrer_id, p_seller_id, v_ref.id, 'one_time_bonus', 'seller_pass',
    'rzp:' || v_clean_payment_id, 999.00, 0.00, 999.00,
    0.00, v_bonus, 'approved',
    '₹' || v_bonus || ' One-Time Seller Referral Bonus (Razorpay payment ' || v_clean_payment_id || ' captured & verified)'
  )
  ON CONFLICT (referred_user_id, reward_type) WHERE reward_type = 'one_time_bonus'
  DO NOTHING
  RETURNING id INTO v_reward_id;

  IF v_reward_id IS NOT NULL THEN
    PERFORM public.apply_wallet_referral_entry(
      v_ref.referrer_id,
      'direct_approved',
      v_bonus,
      'referral_bonus',
      'rzp:' || v_clean_payment_id,
      '₹' || v_bonus || ' Seller Referral Bonus credited for verified Razorpay ₹999 Pass (' || v_clean_payment_id || ')'
    );

    INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
    VALUES (
      'system@clickbarry.com',
      'SELLER_REFERRAL_BONUS_CREDITED',
      'referral',
      v_reward_id::text,
      'Credited ₹' || v_bonus || ' one-time Seller referral bonus to ' || v_ref.referrer_id::text ||
      ' for seller ' || p_seller_id::text || ' (Razorpay payment: ' || v_clean_payment_id || ')'
    );
  ELSE
    SELECT id INTO v_reward_id
    FROM public.referral_commissions
    WHERE referred_user_id = p_seller_id
      AND reward_type = 'one_time_bonus'
    LIMIT 1;
  END IF;

  RETURN jsonb_build_object('success', true, 'reward_id', v_reward_id, 'bonus', v_bonus);
END;
$$;

REVOKE ALL ON FUNCTION public.process_seller_referral_reward(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_seller_referral_reward(UUID, TEXT) TO service_role;

-- C. Reversal helper for Seller ₹100 bonus when Razorpay payment fails or is refunded
CREATE OR REPLACE FUNCTION public.reverse_seller_referral_bonus(p_seller_id UUID, p_reason TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
BEGIN
  FOR v_rec IN
    SELECT * FROM public.referral_commissions
    WHERE referred_user_id = p_seller_id
      AND reward_type = 'one_time_bonus'
      AND status IN ('pending', 'approved', 'paid')
    FOR UPDATE
  LOOP
    UPDATE public.referral_commissions
    SET status = 'reversed',
        reversal_reason = p_reason,
        reversed_at = NOW(),
        updated_at = NOW()
    WHERE id = v_rec.id;

    IF v_rec.status IN ('approved', 'paid') THEN
      PERFORM public.apply_wallet_referral_entry(
        v_rec.referrer_id,
        'reverse_approved',
        v_rec.reward_amount,
        'referral_reversal',
        'bonus:' || v_rec.id::text,
        'Reversed ₹' || v_rec.reward_amount || ' Seller Referral Bonus: ' || p_reason
      );
    END IF;

    INSERT INTO public.referral_fraud_logs (user_id, referrer_id, event_type, severity, details)
    VALUES (
      p_seller_id, v_rec.referrer_id, 'commission_reversed', 'medium',
      'Reversed Seller ₹' || v_rec.reward_amount || ' bonus: ' || p_reason
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_seller_referral_bonus(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_seller_referral_bonus(UUID, TEXT) TO service_role;

-- D. Canonical Server-Side Razorpay Verification RPC
--    Invoked STRICTLY by a trusted Supabase Edge Function (service_role) AFTER
--    HMAC-SHA256 verification using RAZORPAY_KEY_SECRET.
--    Never accepts a client-provided signature_verified boolean.
--    Drops only the retired 11-argument overload (which accepted a BOOLEAN flag) so PostgREST
--    cannot resolve an insecure overload; the active 12-argument function uses CREATE OR REPLACE.
DROP FUNCTION IF EXISTS public.verify_razorpay_seller_membership(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, NUMERIC, TEXT, TEXT, TEXT, JSONB
);

CREATE OR REPLACE FUNCTION public.verify_razorpay_seller_membership(
  p_seller_id UUID,
  p_razorpay_order_id TEXT,
  p_razorpay_payment_id TEXT,
  p_razorpay_signature TEXT,
  p_verification_source TEXT, -- 'edge_hmac_checkout' | 'edge_hmac_webhook'
  p_payment_status TEXT,
  p_amount_paise INTEGER,
  p_currency TEXT DEFAULT 'INR',
  p_razorpay_event_id TEXT DEFAULT NULL,
  p_gateway_method TEXT DEFAULT NULL,
  p_bank_rrn TEXT DEFAULT NULL,
  p_raw_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seller RECORD;
  v_order_row RECORD;
  v_pay_row RECORD;
  v_existing_active RECORD;
  v_order_id TEXT;
  v_payment_id TEXT;
  v_signature TEXT;
  v_event_id TEXT;
  v_verif_source TEXT;
  v_payload_order_id TEXT;
  v_payload_payment_id TEXT;
  v_payload_amount TEXT;
  v_payload_currency TEXT;
  v_payload_status TEXT;
  v_payload_seller_id TEXT;
  v_payment_row_id UUID;
  v_reward_res JSONB;
BEGIN
  IF NOT (
    session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NULL
      AND (current_user = 'service_role' OR COALESCE(auth.role(), '') = 'service_role')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: service_role Edge Function required');
  END IF;

  v_order_id := NULLIF(TRIM(COALESCE(p_razorpay_order_id, '')), '');
  v_payment_id := NULLIF(TRIM(COALESCE(p_razorpay_payment_id, '')), '');
  v_signature := NULLIF(TRIM(COALESCE(p_razorpay_signature, '')), '');
  v_event_id := NULLIF(TRIM(COALESCE(p_razorpay_event_id, '')), '');
  v_verif_source := LOWER(TRIM(COALESCE(p_verification_source, '')));

  IF p_seller_id IS NULL OR v_order_id IS NULL OR v_payment_id IS NULL OR v_signature IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Missing required Razorpay verification fields');
  END IF;

  IF v_verif_source NOT IN ('edge_hmac_checkout', 'edge_hmac_webhook') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid Razorpay verification source');
  END IF;

  -- Webhook event deduplication
  IF v_event_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.razorpay_transactions WHERE razorpay_event_id = v_event_id
  ) THEN
    RETURN jsonb_build_object('success', true, 'duplicate_event', true, 'razorpay_event_id', v_event_id);
  END IF;

  IF LOWER(TRIM(COALESCE(p_payment_status, ''))) <> 'captured' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Razorpay payment status must be captured');
  END IF;

  IF p_amount_paise IS DISTINCT FROM 99900 OR UPPER(TRIM(COALESCE(p_currency, ''))) <> 'INR' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid payment amount or currency (expected 99900 paise / INR)');
  END IF;

  -- Validate Razorpay payload consistency inside raw gateway payload if provided
  v_payload_order_id := NULLIF(TRIM(COALESCE(
    p_raw_payload #>> '{payload,payment,entity,order_id}',
    p_raw_payload ->> 'order_id',
    ''
  )), '');
  v_payload_payment_id := NULLIF(TRIM(COALESCE(
    p_raw_payload #>> '{payload,payment,entity,id}',
    p_raw_payload ->> 'id',
    ''
  )), '');
  v_payload_amount := NULLIF(TRIM(COALESCE(
    p_raw_payload #>> '{payload,payment,entity,amount}',
    p_raw_payload ->> 'amount',
    ''
  )), '');
  v_payload_currency := NULLIF(TRIM(COALESCE(
    p_raw_payload #>> '{payload,payment,entity,currency}',
    p_raw_payload ->> 'currency',
    ''
  )), '');
  v_payload_status := NULLIF(TRIM(COALESCE(
    p_raw_payload #>> '{payload,payment,entity,status}',
    p_raw_payload ->> 'status',
    ''
  )), '');

  IF (v_payload_order_id IS NOT NULL AND v_payload_order_id <> v_order_id)
     OR (v_payload_payment_id IS NOT NULL AND v_payload_payment_id <> v_payment_id)
     OR (v_payload_amount IS NOT NULL AND v_payload_amount <> '99900')
     OR (v_payload_currency IS NOT NULL AND UPPER(v_payload_currency) <> 'INR')
     OR (v_payload_status IS NOT NULL AND LOWER(v_payload_status) <> 'captured') THEN
    INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata)
    VALUES (
      p_seller_id, 'payment_ownership_mismatch', 'critical',
      'Razorpay payload fields (order_id/payment_id/amount/currency/status) mismatched verified parameters.',
      jsonb_build_object(
        'param_order_id', v_order_id, 'payload_order_id', v_payload_order_id,
        'param_payment_id', v_payment_id, 'payload_payment_id', v_payload_payment_id,
        'payload_amount', v_payload_amount, 'payload_currency', v_payload_currency,
        'payload_status', v_payload_status
      )
    );
    RETURN jsonb_build_object('success', false, 'error', 'Razorpay gateway payload validation mismatch');
  END IF;

  -- Lock seller profile
  SELECT id, email, full_name, role, status, subscription_status
  INTO v_seller
  FROM public.profiles
  WHERE id = p_seller_id
  FOR UPDATE;

  IF v_seller.id IS NULL OR v_seller.role <> 'seller' OR v_seller.status <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Active Seller account not found');
  END IF;

  -- Order ownership & payment ownership checks
  SELECT * INTO v_order_row
  FROM public.seller_membership_payments
  WHERE razorpay_order_id = v_order_id
  FOR UPDATE;

  IF v_order_row.id IS NOT NULL AND (
    v_order_row.seller_id <> p_seller_id
    OR v_order_row.amount_paise IS DISTINCT FROM 99900
    OR UPPER(TRIM(COALESCE(v_order_row.currency, ''))) <> 'INR'
    OR v_order_row.status = 'refunded'
  ) THEN
    INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata)
    VALUES (
      p_seller_id, 'payment_ownership_mismatch', 'critical',
      'Blocked Razorpay order verification: order belongs to another seller, amount/currency mismatches ₹999 INR, or order was refunded.',
      jsonb_build_object('order_id', v_order_id, 'order_owner', v_order_row.seller_id, 'claimed_seller', p_seller_id, 'order_status', v_order_row.status)
    );
    RETURN jsonb_build_object('success', false, 'error', 'Razorpay order ownership or state mismatch');
  END IF;

  SELECT * INTO v_pay_row
  FROM public.seller_membership_payments
  WHERE razorpay_payment_id = v_payment_id
  FOR UPDATE;

  IF v_pay_row.id IS NOT NULL AND (
    v_pay_row.seller_id <> p_seller_id
    OR (v_pay_row.razorpay_order_id IS NOT NULL AND v_pay_row.razorpay_order_id <> v_order_id)
  ) THEN
    INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata)
    VALUES (
      p_seller_id, 'payment_ownership_mismatch', 'critical',
      'Blocked Razorpay payment_id reuse across mismatched seller or order.',
      jsonb_build_object('order_id', v_order_id, 'payment_id', v_payment_id, 'payment_owner', v_pay_row.seller_id, 'payment_order', v_pay_row.razorpay_order_id)
    );
    RETURN jsonb_build_object('success', false, 'error', 'Razorpay payment ownership mismatch');
  END IF;

  -- Require existing order intent row for checkout verification, or verified seller notes on webhook
  IF v_order_row.id IS NULL THEN
    IF v_verif_source = 'edge_hmac_checkout' THEN
      INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata)
      VALUES (
        p_seller_id, 'payment_ownership_mismatch', 'high',
        'Blocked checkout verification because no server-created Razorpay order row exists for seller.',
        jsonb_build_object('order_id', v_order_id, 'payment_id', v_payment_id)
      );
      RETURN jsonb_build_object('success', false, 'error', 'Razorpay order record not found for seller');
    ELSE
      v_payload_seller_id := NULLIF(TRIM(COALESCE(
        p_raw_payload #>> '{payload,payment,entity,notes,seller_id}',
        p_raw_payload -> 'notes' ->> 'seller_id',
        ''
      )), '');
      IF v_payload_seller_id IS DISTINCT FROM p_seller_id::text THEN
        INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata)
        VALUES (
          p_seller_id, 'payment_ownership_mismatch', 'high',
          'Blocked webhook activation without matching order row or notes.seller_id.',
          jsonb_build_object('order_id', v_order_id, 'payment_id', v_payment_id, 'notes_seller_id', v_payload_seller_id)
        );
        RETURN jsonb_build_object('success', false, 'error', 'Webhook seller ownership could not be verified');
      END IF;
    END IF;
  END IF;

  -- Idempotent return if this exact Razorpay payment was already captured and verified
  IF v_order_row.id IS NOT NULL
     AND v_order_row.status = 'captured'
     AND v_order_row.signature_verified = true
     AND v_order_row.razorpay_payment_id = v_payment_id THEN
    IF v_event_id IS NOT NULL THEN
      INSERT INTO public.razorpay_transactions (
        membership_payment_id, seller_id, razorpay_order_id, razorpay_payment_id,
        razorpay_event_id, event_type, status, amount, amount_paise, currency,
        signature_verified, verification_source, raw_payload
      ) VALUES (
        v_order_row.id, p_seller_id, v_order_id, v_payment_id,
        v_event_id, 'webhook_verified', 'captured', 999.00, 99900, 'INR',
        true, v_verif_source, COALESCE(p_raw_payload, '{}'::jsonb)
      )
      ON CONFLICT DO NOTHING;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'already_processed', true,
      'membership_payment_id', v_order_row.id,
      'seller_id', p_seller_id
    );
  END IF;

  -- Prevent duplicate active membership activation with a different payment_id
  SELECT id, razorpay_payment_id INTO v_existing_active
  FROM public.seller_membership_payments
  WHERE seller_id = p_seller_id
    AND status = 'captured'
    AND signature_verified = true
    AND razorpay_payment_id IS DISTINCT FROM v_payment_id
  LIMIT 1;

  IF v_existing_active.id IS NOT NULL THEN
    INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata)
    VALUES (
      p_seller_id, 'duplicate_membership_activation_blocked', 'high',
      'Seller already has a verified captured ₹999 lifetime membership payment (' ||
      COALESCE(v_existing_active.razorpay_payment_id, v_existing_active.id::text) || ').',
      jsonb_build_object('new_order_id', v_order_id, 'new_payment_id', v_payment_id)
    );
    RETURN jsonb_build_object('success', false, 'error', 'Seller already has an active verified lifetime membership');
  END IF;

  PERFORM set_config('clickbarry.bypass_payment_guard', 'on', true);
  PERFORM set_config('clickbarry.bypass_profile_guard', 'on', true);

  -- 1) Activate Seller membership profile
  UPDATE public.profiles
  SET subscription_status = 'active',
      seller_verified = true,
      subscription_price = 999.00,
      membership_activated_at = COALESCE(membership_activated_at, NOW()),
      updated_at = NOW()
  WHERE id = p_seller_id;

  -- 2) Record or update verified Razorpay payment record
  v_payment_row_id := v_order_row.id;

  IF v_payment_row_id IS NULL THEN
    INSERT INTO public.seller_membership_payments (
      seller_id, seller_email, seller_name, payment_gateway,
      razorpay_order_id, razorpay_payment_id, razorpay_signature, signature_verified, verification_source,
      amount, amount_paise, currency, status, gateway_method, bank_rrn, raw_gateway_response,
      verified_at, verified_by, membership_activated_at
    ) VALUES (
      p_seller_id, COALESCE(v_seller.email, ''), v_seller.full_name, 'razorpay',
      v_order_id, v_payment_id, v_signature, true, v_verif_source,
      999.00, 99900, 'INR', 'captured', p_gateway_method, p_bank_rrn, COALESCE(p_raw_payload, '{}'::jsonb),
      NOW(), v_verif_source, NOW()
    )
    RETURNING id INTO v_payment_row_id;
  ELSE
    UPDATE public.seller_membership_payments
    SET payment_gateway = 'razorpay',
        razorpay_order_id = v_order_id,
        razorpay_payment_id = v_payment_id,
        razorpay_signature = v_signature,
        signature_verified = true,
        verification_source = v_verif_source,
        amount = 999.00,
        amount_paise = 99900,
        currency = 'INR',
        status = 'captured',
        gateway_method = COALESCE(p_gateway_method, gateway_method),
        bank_rrn = COALESCE(p_bank_rrn, bank_rrn),
        raw_gateway_response = COALESCE(p_raw_payload, raw_gateway_response),
        verified_at = COALESCE(verified_at, NOW()),
        verified_by = COALESCE(verified_by, v_verif_source),
        membership_activated_at = COALESCE(membership_activated_at, NOW()),
        updated_at = NOW()
    WHERE id = v_payment_row_id;
  END IF;

  -- 3) Append immutable Razorpay transaction audit record
  INSERT INTO public.razorpay_transactions (
    membership_payment_id, seller_id, razorpay_order_id, razorpay_payment_id,
    razorpay_event_id, event_type, status, amount, amount_paise, currency,
    signature_verified, verification_source, raw_payload
  ) VALUES (
    v_payment_row_id, p_seller_id, v_order_id, v_payment_id,
    v_event_id, 'payment_captured', 'captured', 999.00, 99900, 'INR',
    true, v_verif_source, COALESCE(p_raw_payload, '{}'::jsonb)
  )
  ON CONFLICT DO NOTHING;

  -- 4) Audit log
  INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details)
  VALUES (
    'system@clickbarry.com',
    'RAZORPAY_SELLER_MEMBERSHIP_CAPTURED',
    'seller',
    p_seller_id::text,
    'Verified Razorpay ₹999 (99900 paise) membership payment via ' || v_verif_source ||
    '. Order: ' || v_order_id || ', Payment: ' || v_payment_id
  );

  -- 5) Process ₹100 one-time Seller referral bonus (strictly gated on verified Razorpay + active membership)
  v_reward_res := public.process_seller_referral_reward(p_seller_id, v_payment_id);

  PERFORM set_config('clickbarry.bypass_payment_guard', 'off', true);
  PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);

  RETURN jsonb_build_object(
    'success', true,
    'membership_payment_id', v_payment_row_id,
    'seller_id', p_seller_id,
    'referral_reward', v_reward_res
  );
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('clickbarry.bypass_payment_guard', 'off', true);
  PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_razorpay_seller_membership(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_razorpay_seller_membership(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, JSONB
) TO service_role;

-- E. Trigger on seller_membership_payments for direct service_role / webhook updates (Razorpay ONLY)
CREATE OR REPLACE FUNCTION public.trg_fn_seller_payment_referral()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.payment_gateway = 'razorpay'
     AND NEW.status = 'captured'
     AND NEW.signature_verified = true
     AND NEW.verification_source IN ('edge_hmac_checkout', 'edge_hmac_webhook')
     AND NULLIF(TRIM(COALESCE(NEW.razorpay_order_id, '')), '') IS NOT NULL
     AND NULLIF(TRIM(COALESCE(NEW.razorpay_payment_id, '')), '') IS NOT NULL
     AND NEW.amount = 999.00
     AND NEW.amount_paise = 99900
     AND UPPER(TRIM(COALESCE(NEW.currency, ''))) = 'INR' THEN

    PERFORM set_config('clickbarry.bypass_profile_guard', 'on', true);
    UPDATE public.profiles
    SET subscription_status = 'active',
        seller_verified = true,
        subscription_price = 999.00,
        membership_activated_at = COALESCE(membership_activated_at, NOW()),
        updated_at = NOW()
    WHERE id = NEW.seller_id
      AND role = 'seller'
      AND status = 'active'
      AND (subscription_status <> 'active' OR COALESCE(seller_verified, false) = false);
    PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);

    PERFORM set_config('clickbarry.bypass_payment_guard', 'on', true);
    PERFORM public.process_seller_referral_reward(NEW.seller_id, NEW.razorpay_payment_id);
    PERFORM set_config('clickbarry.bypass_payment_guard', 'off', true);

  ELSIF NEW.status IN ('failed', 'cancelled', 'refunded') THEN
    IF NEW.status = 'refunded' THEN
      PERFORM set_config('clickbarry.bypass_profile_guard', 'on', true);
      UPDATE public.profiles
      SET subscription_status = 'refunded',
          seller_verified = false,
          updated_at = NOW()
      WHERE id = NEW.seller_id;
      PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);

      IF NEW.razorpay_order_id IS NOT NULL AND NEW.razorpay_payment_id IS NOT NULL THEN
        INSERT INTO public.razorpay_transactions (
          membership_payment_id, seller_id, razorpay_order_id, razorpay_payment_id,
          razorpay_refund_id, event_type, status, amount, amount_paise, currency,
          signature_verified, verification_source, raw_payload
        ) VALUES (
          NEW.id, NEW.seller_id, NEW.razorpay_order_id, NEW.razorpay_payment_id,
          NEW.refund_id, 'payment_refunded', 'refunded', NEW.amount, NEW.amount_paise, NEW.currency,
          NEW.signature_verified, NEW.verification_source, COALESCE(NEW.raw_gateway_response, '{}'::jsonb)
        )
        ON CONFLICT (razorpay_payment_id, event_type) WHERE razorpay_payment_id IS NOT NULL
        DO NOTHING;
      END IF;
    END IF;

    PERFORM public.reverse_seller_referral_bonus(
      NEW.seller_id,
      'Razorpay ₹999 membership payment status: ' || NEW.status
    );
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('clickbarry.bypass_payment_guard', 'off', true);
  PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_seller_payment_referral() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_referral_on_seller_payment ON public.seller_membership_payments;
CREATE TRIGGER trg_referral_on_seller_payment
  AFTER INSERT OR UPDATE OF status, signature_verified ON public.seller_membership_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_seller_payment_referral();

-- ------------------------------------------------------------------------------
-- 7B. COMMISSION RECORD SECURITY, SALES INTEGRITY & VERIFIED ORDER PROCESSOR
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_sales_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_admin BOOLEAN;
  v_is_server BOOLEAN;
  v_prod RECORD;
  v_total_split NUMERIC;
BEGIN
  v_is_admin := public.is_admin();
  v_is_server := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
    OR current_setting('clickbarry.bypass_commission_guard', true) = 'on'
  );

  IF NOT (v_is_admin OR v_is_server) THEN
    RAISE EXCEPTION 'Unauthorized: only Admin or trusted server-side order verification may create or modify sales.';
  END IF;

  IF NULLIF(TRIM(COALESCE(NEW.order_reference, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Sale order_reference is required.';
  END IF;

  IF NEW.sale_amount IS NULL OR NEW.sale_amount <= 0 THEN
    RAISE EXCEPTION 'Sale amount must be greater than zero.';
  END IF;

  IF COALESCE(NEW.affiliate_commission_amount, 0) < 0
     OR COALESCE(NEW.platform_fee_amount, 0) < 0
     OR COALESCE(NEW.seller_net_amount, 0) < 0 THEN
    RAISE EXCEPTION 'Sale breakdown amounts cannot be negative.';
  END IF;

  v_total_split := ROUND(
    COALESCE(NEW.affiliate_commission_amount, 0)
    + COALESCE(NEW.platform_fee_amount, 0)
    + COALESCE(NEW.seller_net_amount, 0),
    2
  );

  IF v_total_split > ROUND(NEW.sale_amount, 2) + 0.05 THEN
    RAISE EXCEPTION 'Inflated sale split: affiliate (₹%) + platform fee (₹%) + seller net (₹%) exceeds sale_amount (₹%).',
      NEW.affiliate_commission_amount, NEW.platform_fee_amount, NEW.seller_net_amount, NEW.sale_amount;
  END IF;

  IF NEW.affiliate_id IS NOT NULL AND NEW.affiliate_id = NEW.seller_id THEN
    RAISE EXCEPTION 'Self-affiliate commission on own sale is prohibited.';
  END IF;

  IF NEW.product_id IS NOT NULL THEN
    SELECT id, seller_id INTO v_prod
    FROM public.products
    WHERE id = NEW.product_id;

    IF v_prod.id IS NULL THEN
      RAISE EXCEPTION 'Referenced product (%) does not exist.', NEW.product_id;
    END IF;

    IF NEW.seller_id IS DISTINCT FROM v_prod.seller_id THEN
      RAISE EXCEPTION 'Sale seller_id does not match product owner.';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('refunded', 'disputed') AND NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Sale % in terminal status "%" cannot transition to "%".', OLD.order_reference, OLD.status, NEW.status;
    END IF;

    IF OLD.status IN ('verified', 'refunded', 'disputed') THEN
      IF NEW.product_id IS DISTINCT FROM OLD.product_id
         OR NEW.seller_id IS DISTINCT FROM OLD.seller_id
         OR NEW.affiliate_id IS DISTINCT FROM OLD.affiliate_id
         OR NEW.order_reference IS DISTINCT FROM OLD.order_reference
         OR NEW.sale_amount IS DISTINCT FROM OLD.sale_amount
         OR NEW.affiliate_commission_amount IS DISTINCT FROM OLD.affiliate_commission_amount
         OR NEW.platform_fee_amount IS DISTINCT FROM OLD.platform_fee_amount
         OR NEW.seller_net_amount IS DISTINCT FROM OLD.seller_net_amount THEN
        RAISE EXCEPTION 'Verified or settled sale financial fields are immutable.';
      END IF;
    END IF;
  END IF;

  IF NEW.status = 'verified' AND NEW.verified_at IS NULL THEN
    NEW.verified_at := NOW();
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_sales_integrity() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_sales_integrity ON public.sales;
CREATE TRIGGER trg_protect_sales_integrity
  BEFORE INSERT OR UPDATE ON public.sales
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_sales_integrity();

CREATE OR REPLACE FUNCTION public.protect_commission_records()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_admin BOOLEAN;
  v_is_server BOOLEAN;
  v_aff RECORD;
  v_prod RECORD;
  v_sale RECORD;
  v_clean_order_ref TEXT;
  v_max_allowed_comm NUMERIC;
BEGIN
  v_is_admin := public.is_admin();
  v_is_server := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
    OR current_setting('clickbarry.bypass_commission_guard', true) = 'on'
  );

  IF NOT (v_is_admin OR v_is_server) THEN
    RAISE EXCEPTION 'Unauthorized: only Admin or trusted server-side payment verification can create or modify commission_records.';
  END IF;

  v_clean_order_ref := NULLIF(TRIM(COALESCE(NEW.order_reference, '')), '');
  IF v_clean_order_ref IS NULL THEN
    RAISE EXCEPTION 'Commission record requires a valid order_reference.';
  END IF;
  NEW.order_reference := v_clean_order_ref;

  IF NEW.affiliate_id IS NULL THEN
    RAISE EXCEPTION 'Commission record requires a valid affiliate_id.';
  END IF;

  SELECT id, status INTO v_aff
  FROM public.profiles
  WHERE id = NEW.affiliate_id;

  IF v_aff.id IS NULL THEN
    RAISE EXCEPTION 'Affiliate profile (%) does not exist.', NEW.affiliate_id;
  END IF;

  IF TG_OP = 'INSERT' AND v_aff.status <> 'active' THEN
    RAISE EXCEPTION 'Cannot create commission record for suspended affiliate (%).', NEW.affiliate_id;
  END IF;

  IF NEW.sale_amount IS NULL OR NEW.sale_amount <= 0 THEN
    RAISE EXCEPTION 'Commission sale_amount must be greater than zero.';
  END IF;

  IF NEW.commission_amount IS NULL OR NEW.commission_amount <= 0 OR ROUND(NEW.commission_amount, 2) > ROUND(NEW.sale_amount, 2) THEN
    RAISE EXCEPTION 'Invalid commission_amount (₹%): must be > 0 and <= sale_amount (₹%).',
      NEW.commission_amount, NEW.sale_amount;
  END IF;

  IF NEW.status NOT IN ('pending', 'verified', 'paid', 'disputed', 'rejected') THEN
    RAISE EXCEPTION 'Invalid commission_records status "%".', NEW.status;
  END IF;

  -- Validate product & seller relationship when product_id is present
  IF NEW.product_id IS NOT NULL THEN
    SELECT id, seller_id, price, commission_rate, status, approval_status
    INTO v_prod
    FROM public.products
    WHERE id = NEW.product_id;

    IF v_prod.id IS NULL THEN
      RAISE EXCEPTION 'Referenced product (%) does not exist.', NEW.product_id;
    END IF;

    IF v_prod.seller_id = NEW.affiliate_id THEN
      RAISE EXCEPTION 'Self-affiliate commission on own product is prohibited.';
    END IF;

    IF NEW.seller_id IS NULL THEN
      NEW.seller_id := v_prod.seller_id;
    ELSIF NEW.seller_id IS DISTINCT FROM v_prod.seller_id THEN
      RAISE EXCEPTION 'Commission seller_id does not match product owner.';
    END IF;

    IF COALESCE(v_prod.commission_rate, 0) > 0 THEN
      v_max_allowed_comm := ROUND(NEW.sale_amount * (v_prod.commission_rate / 100.0), 2) + 0.05;
      IF ROUND(NEW.commission_amount, 2) > v_max_allowed_comm THEN
        RAISE EXCEPTION 'Inflated commission_amount (₹%) exceeds product rate (% %%) on sale ₹%.',
          NEW.commission_amount, v_prod.commission_rate, NEW.sale_amount;
      END IF;
    END IF;
  END IF;

  -- Resolve & cross-check underlying sale record for internal ClickBarry Marketplace orders
  IF NEW.sale_id IS NOT NULL THEN
    SELECT * INTO v_sale FROM public.sales WHERE id = NEW.sale_id;
    IF v_sale.id IS NULL THEN
      RAISE EXCEPTION 'Referenced sale (%) not found.', NEW.sale_id;
    END IF;
  ELSIF NEW.product_id IS NOT NULL AND NEW.external_product_id IS NULL THEN
    SELECT * INTO v_sale
    FROM public.sales
    WHERE UPPER(TRIM(order_reference)) = UPPER(v_clean_order_ref)
    LIMIT 1;

    IF v_sale.id IS NOT NULL THEN
      NEW.sale_id := v_sale.id;
    END IF;
  END IF;

  IF v_sale.id IS NOT NULL THEN
    IF v_sale.affiliate_id IS DISTINCT FROM NEW.affiliate_id THEN
      RAISE EXCEPTION 'Commission affiliate_id mismatches underlying sale (%).', v_sale.order_reference;
    END IF;
    IF v_sale.product_id IS DISTINCT FROM NEW.product_id THEN
      RAISE EXCEPTION 'Commission product_id mismatches underlying sale (%).', v_sale.order_reference;
    END IF;
    IF NEW.seller_id IS NOT NULL AND v_sale.seller_id IS DISTINCT FROM NEW.seller_id THEN
      RAISE EXCEPTION 'Commission seller_id mismatches underlying sale (%).', v_sale.order_reference;
    END IF;
    NEW.seller_id := COALESCE(NEW.seller_id, v_sale.seller_id);

    IF UPPER(TRIM(v_sale.order_reference)) <> UPPER(v_clean_order_ref) THEN
      RAISE EXCEPTION 'Commission order_reference mismatches underlying sale (%).', v_sale.order_reference;
    END IF;

    IF ROUND(NEW.sale_amount, 2) IS DISTINCT FROM ROUND(v_sale.sale_amount, 2) THEN
      RAISE EXCEPTION 'Commission sale_amount (₹%) mismatches verified sale amount (₹%).', NEW.sale_amount, v_sale.sale_amount;
    END IF;

    IF ROUND(NEW.commission_amount, 2) > ROUND(v_sale.affiliate_commission_amount, 2) + 0.05 THEN
      RAISE EXCEPTION 'Inflated commission_amount (₹%) exceeds sale affiliate_commission_amount (₹%).',
        NEW.commission_amount, v_sale.affiliate_commission_amount;
    END IF;

    -- Do NOT allow verified/paid commission while underlying sale is not verified
    IF NEW.status IN ('verified', 'paid') AND v_sale.status <> 'verified' THEN
      RAISE EXCEPTION 'Cannot mark commission_record as "%" until underlying sale (%) is verified (current sale status: "%").',
        NEW.status, v_sale.order_reference, v_sale.status;
    END IF;
  ELSIF NEW.product_id IS NOT NULL AND NEW.external_product_id IS NULL THEN
    -- Internal Marketplace product commission requires a genuine verified sale record before verification/payout
    IF NEW.status IN ('verified', 'paid') THEN
      RAISE EXCEPTION 'Internal Marketplace commission cannot be verified or paid without a matching verified record in public.sales (order: %).',
        v_clean_order_ref;
    END IF;
  END IF;

  -- Prevent duplicate commission_records for the same order_reference + affiliate or same sale_id
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1 FROM public.commission_records cr
      WHERE UPPER(TRIM(cr.order_reference)) = UPPER(v_clean_order_ref)
        AND cr.affiliate_id = NEW.affiliate_id
        AND cr.id <> NEW.id
    ) THEN
      RAISE EXCEPTION 'Duplicate commission record blocked for order_reference "%" and affiliate %.', v_clean_order_ref, NEW.affiliate_id;
    END IF;

    IF NEW.sale_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.commission_records cr
      WHERE cr.sale_id = NEW.sale_id
        AND cr.id <> NEW.id
    ) THEN
      RAISE EXCEPTION 'Duplicate commission record blocked for sale_id %.', NEW.sale_id;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('disputed', 'rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Commission record in terminal status "%" cannot transition to "%".', OLD.status, NEW.status;
    END IF;

    IF OLD.status IN ('verified', 'paid', 'disputed', 'rejected') THEN
      IF NEW.affiliate_id IS DISTINCT FROM OLD.affiliate_id
         OR NEW.product_id IS DISTINCT FROM OLD.product_id
         OR NEW.seller_id IS DISTINCT FROM OLD.seller_id
         OR NEW.sale_id IS DISTINCT FROM OLD.sale_id
         OR NEW.order_reference IS DISTINCT FROM OLD.order_reference
         OR NEW.sale_amount IS DISTINCT FROM OLD.sale_amount
         OR NEW.commission_amount IS DISTINCT FROM OLD.commission_amount THEN
        RAISE EXCEPTION 'Immutable financial fields on settled/verified commission_records cannot be altered.';
      END IF;
    END IF;
  END IF;

  IF NEW.status = 'paid' AND NEW.paid_at IS NULL THEN
    NEW.paid_at := NOW();
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_commission_records() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_commission_records ON public.commission_records;
CREATE TRIGGER trg_protect_commission_records
  BEFORE INSERT OR UPDATE ON public.commission_records
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_commission_records();

-- Trusted Server-Side / Admin Verified Marketplace Order & Commission Processor
-- Atomically verifies product, active Seller, active non-self Affiliate, computes 15% platform fee
-- & affiliate commission server-side, records verified sale + commission_record, and credits affiliate wallet.
CREATE OR REPLACE FUNCTION public.record_verified_marketplace_sale(
  p_product_id UUID,
  p_order_reference TEXT,
  p_sale_amount NUMERIC,
  p_affiliate_id UUID DEFAULT NULL,
  p_tracking_slug TEXT DEFAULT NULL,
  p_buyer_email TEXT DEFAULT NULL,
  p_verification_source TEXT DEFAULT 'server_checkout'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_is_admin BOOLEAN;
  v_is_server BOOLEAN;
  v_clean_order_ref TEXT;
  v_prod RECORD;
  v_seller RECORD;
  v_aff_id UUID;
  v_aff_profile RECORD;
  v_link RECORD;
  v_plat_pct NUMERIC := 15.00;
  v_comm_rate NUMERIC := 0.00;
  v_sale_amt NUMERIC;
  v_aff_comm_amt NUMERIC := 0.00;
  v_plat_fee_amt NUMERIC := 0.00;
  v_seller_net_amt NUMERIC := 0.00;
  v_sale_id UUID;
  v_comm_id UUID;
  v_existing_sale RECORD;
  v_admin_email TEXT;
BEGIN
  v_is_admin := public.is_admin();
  v_is_server := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
  );

  IF NOT (v_is_admin OR v_is_server) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Admin or service_role required');
  END IF;

  v_clean_order_ref := NULLIF(TRIM(COALESCE(p_order_reference, '')), '');
  IF p_product_id IS NULL OR v_clean_order_ref IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Missing product_id or order_reference');
  END IF;

  SELECT * INTO v_existing_sale
  FROM public.sales
  WHERE UPPER(TRIM(order_reference)) = UPPER(v_clean_order_ref)
  LIMIT 1;

  IF v_existing_sale.id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'duplicate_order', true, 'sale_id', v_existing_sale.id, 'error', 'Duplicate order_reference');
  END IF;

  SELECT * INTO v_prod
  FROM public.products
  WHERE id = p_product_id;

  IF v_prod.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Product not found');
  END IF;

  IF v_prod.status <> 'published' OR v_prod.approval_status <> 'approved' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Product must be published and admin-approved');
  END IF;

  SELECT id, role, status, subscription_status INTO v_seller
  FROM public.profiles
  WHERE id = v_prod.seller_id;

  IF v_seller.id IS NULL OR v_seller.status <> 'active' OR v_seller.subscription_status <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Seller membership is not active');
  END IF;

  v_sale_amt := ROUND(COALESCE(p_sale_amount, 0), 2);
  IF v_sale_amt <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid sale_amount');
  END IF;

  IF NOT v_is_admin AND ROUND(v_prod.price, 2) > 0 AND v_sale_amt <> ROUND(v_prod.price, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sale amount mismatches verified product price');
  END IF;

  -- Resolve affiliate from tracking_slug or explicit p_affiliate_id
  v_aff_id := p_affiliate_id;
  IF NULLIF(TRIM(COALESCE(p_tracking_slug, '')), '') IS NOT NULL THEN
    SELECT * INTO v_link
    FROM public.affiliate_links
    WHERE unique_tracking_slug = TRIM(p_tracking_slug)
    LIMIT 1;

    IF v_link.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Invalid affiliate tracking slug');
    END IF;
    IF v_link.product_id IS NOT NULL AND v_link.product_id <> p_product_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'Tracking slug does not belong to this product');
    END IF;
    IF v_aff_id IS NOT NULL AND v_aff_id <> v_link.affiliate_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'Affiliate mismatch with tracking slug');
    END IF;
    v_aff_id := v_link.affiliate_id;
  END IF;

  IF v_aff_id IS NOT NULL THEN
    IF v_aff_id = v_prod.seller_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'Self-affiliate sale commission is blocked');
    END IF;

    SELECT id, status INTO v_aff_profile
    FROM public.profiles
    WHERE id = v_aff_id;

    IF v_aff_profile.id IS NULL OR v_aff_profile.status <> 'active' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Affiliate account is missing or suspended');
    END IF;
  END IF;

  SELECT COALESCE(platform_fee_percentage, 15.00)
  INTO v_plat_pct
  FROM public.website_settings
  WHERE id = 'clickbarry_main'
  LIMIT 1;

  v_plat_pct := COALESCE(v_plat_pct, 15.00);
  v_plat_fee_amt := ROUND(v_sale_amt * (v_plat_pct / 100.0), 2);

  IF v_aff_id IS NOT NULL THEN
    v_comm_rate := LEAST(GREATEST(COALESCE(v_prod.commission_rate, 0), 0), 100.00 - v_plat_pct);
    v_aff_comm_amt := ROUND(v_sale_amt * (v_comm_rate / 100.0), 2);
  ELSE
    v_comm_rate := 0.00;
    v_aff_comm_amt := 0.00;
  END IF;

  v_seller_net_amt := GREATEST(0, ROUND(v_sale_amt - v_aff_comm_amt - v_plat_fee_amt, 2));

  PERFORM set_config('clickbarry.bypass_commission_guard', 'on', true);

  INSERT INTO public.sales (
    product_id, seller_id, affiliate_id, tracking_slug, order_reference, buyer_email,
    sale_amount, affiliate_commission_rate, affiliate_commission_amount,
    platform_fee_pct, platform_fee_amount, seller_net_amount, status, verified_at
  ) VALUES (
    p_product_id, v_prod.seller_id, v_aff_id, NULLIF(TRIM(COALESCE(p_tracking_slug, '')), ''),
    v_clean_order_ref, NULLIF(TRIM(COALESCE(p_buyer_email, '')), ''),
    v_sale_amt, v_comm_rate, v_aff_comm_amt,
    v_plat_pct, v_plat_fee_amt, v_seller_net_amt, 'verified', NOW()
  )
  RETURNING id INTO v_sale_id;

  IF v_plat_fee_amt > 0 THEN
    INSERT INTO public.platform_fees (
      source_type, reference_id, user_id, gross_amount, fee_percentage, fee_amount, net_amount, notes
    ) VALUES (
      'seller_sale_fee', v_clean_order_ref, v_prod.seller_id,
      v_sale_amt, v_plat_pct, v_plat_fee_amt, v_seller_net_amt,
      'ClickBarry ' || v_plat_pct || '% platform fee on verified sale ' || v_clean_order_ref
    );
  END IF;

  IF v_aff_id IS NOT NULL AND v_aff_comm_amt > 0 THEN
    INSERT INTO public.commission_records (
      affiliate_id, product_id, seller_id, sale_id, order_reference,
      sale_amount, commission_amount, network_name, verification_source, status, notes
    ) VALUES (
      v_aff_id, p_product_id, v_prod.seller_id, v_sale_id, v_clean_order_ref,
      v_sale_amt, v_aff_comm_amt, 'ClickBarry Marketplace',
      COALESCE(NULLIF(TRIM(p_verification_source), ''), 'server_checkout'),
      'verified',
      'Verified sale ' || v_clean_order_ref || ' (' || v_comm_rate || '% affiliate commission)'
    )
    RETURNING id INTO v_comm_id;

    PERFORM public.apply_wallet_referral_entry(
      v_aff_id,
      'direct_approved',
      v_aff_comm_amt,
      'commission_record',
      'comm_sale:' || v_sale_id::text,
      'Verified affiliate commission for order ' || v_clean_order_ref
    );
  END IF;

  IF v_is_admin THEN
    SELECT email INTO v_admin_email FROM auth.users WHERE id = auth.uid();
  END IF;

  INSERT INTO public.admin_audit_logs (admin_id, admin_email, action, target_type, target_id, details)
  VALUES (
    CASE WHEN v_is_admin THEN auth.uid() ELSE NULL END,
    COALESCE(v_admin_email, 'system@clickbarry.com'),
    'VERIFIED_SALE_RECORDED',
    'sale',
    v_sale_id::text,
    'Verified sale ' || v_clean_order_ref || ' (₹' || v_sale_amt || ', fee ₹' || v_plat_fee_amt ||
    ', affiliate comm ₹' || v_aff_comm_amt || ', seller net ₹' || v_seller_net_amt || ')'
  );

  PERFORM set_config('clickbarry.bypass_commission_guard', 'off', true);

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', v_sale_id,
    'commission_id', v_comm_id,
    'sale_amount', v_sale_amt,
    'platform_fee_amount', v_plat_fee_amt,
    'affiliate_commission_amount', v_aff_comm_amt,
    'seller_net_amount', v_seller_net_amt
  );
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('clickbarry.bypass_commission_guard', 'off', true);
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.record_verified_marketplace_sale(
  UUID, TEXT, NUMERIC, UUID, TEXT, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_verified_marketplace_sale(
  UUID, TEXT, NUMERIC, UUID, TEXT, TEXT, TEXT
) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 8. LIFETIME 10% NET-EARNINGS REFERRAL TRIGGERS & AUTOMATIC REVERSALS
-- ------------------------------------------------------------------------------

-- A. Referred Affiliate Net Earnings:
--    Pays 10% of actual eligible net commission earnings (commission_records.commission_amount).
--    IMPORTANT: Does NOT deduct the 5% withdrawal fee (withdrawal fee applies only on actual payout).
CREATE OR REPLACE FUNCTION public.trg_fn_affiliate_commission_referral()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ref RECORD;
  v_ref_pct NUMERIC := 10.00;
  v_net_earnings NUMERIC;
  v_reward_amt NUMERIC;
  v_tx_key TEXT;
  v_existing RECORD;
BEGIN
  v_tx_key := 'comm:' || NEW.id::text;

  IF NEW.status IN ('disputed', 'rejected') THEN
    FOR v_existing IN
      SELECT * FROM public.referral_commissions
      WHERE source_transaction_id = v_tx_key
        AND status IN ('pending', 'approved', 'paid')
      FOR UPDATE
    LOOP
      UPDATE public.referral_commissions
      SET status = 'reversed',
          reversal_reason = 'Underlying affiliate commission ' || NEW.status,
          reversed_at = NOW(),
          updated_at = NOW()
      WHERE id = v_existing.id;

      IF v_existing.status = 'pending' THEN
        PERFORM public.apply_wallet_referral_entry(
          v_existing.referrer_id, 'reverse_pending', v_existing.reward_amount,
          'referral_reversal', v_tx_key,
          'Removed pending 10% referral commission due to ' || NEW.status || ' affiliate order'
        );
      ELSIF v_existing.status IN ('approved', 'paid') THEN
        PERFORM public.apply_wallet_referral_entry(
          v_existing.referrer_id, 'reverse_approved', v_existing.reward_amount,
          'referral_reversal', v_tx_key,
          'Reversed 10% referral commission due to ' || NEW.status || ' affiliate order'
        );
      END IF;

      INSERT INTO public.referral_fraud_logs (user_id, referrer_id, event_type, severity, details)
      VALUES (
        NEW.affiliate_id, v_existing.referrer_id, 'commission_reversed', 'low',
        'Reversed referral commission (' || v_tx_key || ') after commission marked ' || NEW.status
      );
    END LOOP;
    RETURN NEW;
  END IF;

  SELECT * INTO v_ref
  FROM public.referrals
  WHERE referred_user_id = NEW.affiliate_id
    AND status = 'active'
  LIMIT 1;

  IF v_ref.id IS NULL OR v_ref.referrer_id = NEW.affiliate_id THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_ref.referrer_id AND status = 'active') THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(referral_commission_percentage, 10.00)
  INTO v_ref_pct
  FROM public.website_settings
  WHERE id = 'clickbarry_main'
  LIMIT 1;

  -- Exact 10% of actual eligible net commission earnings (NO 5% withdrawal fee deduction)
  v_net_earnings := ROUND(GREATEST(0, COALESCE(NEW.commission_amount, 0)), 2);
  v_reward_amt := ROUND(v_net_earnings * (COALESCE(v_ref_pct, 10.00) / 100.0), 2);

  IF v_reward_amt <= 0 THEN
    RETURN NEW;
  END IF;

  -- Do NOT create referral rewards or credit wallets while commission is pending (unverified).
  -- Only process referral rewards once the underlying sale/commission is genuinely verified.
  IF NEW.status IN ('verified', 'paid') THEN
    -- For internal Marketplace records linked to a sale, require the underlying sale to be verified
    IF NEW.sale_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.sales s
      WHERE s.id = NEW.sale_id
        AND s.status = 'verified'
    ) THEN
      RETURN NEW;
    END IF;

    SELECT * INTO v_existing
    FROM public.referral_commissions
    WHERE referred_user_id = NEW.affiliate_id
      AND reward_type = 'lifetime_commission'
      AND source_transaction_id = v_tx_key
    FOR UPDATE;

    IF v_existing.id IS NULL THEN
      INSERT INTO public.referral_commissions (
        referrer_id, referred_user_id, referral_id, reward_type, source_type,
        source_transaction_id, gross_reference_amount, deductions_amount, base_amount,
        commission_rate, reward_amount, status, notes
      )
      VALUES (
        v_ref.referrer_id, NEW.affiliate_id, v_ref.id, 'lifetime_commission', 'affiliate_net_earning',
        v_tx_key, v_net_earnings, 0.00, v_net_earnings,
        v_ref_pct, v_reward_amt, 'approved',
        v_ref_pct || '% lifetime commission on verified Affiliate net earnings ₹' || v_net_earnings
      )
      ON CONFLICT (referred_user_id, reward_type, source_transaction_id) WHERE source_transaction_id IS NOT NULL
      DO NOTHING
      RETURNING * INTO v_existing;

      IF v_existing.id IS NOT NULL THEN
        PERFORM public.apply_wallet_referral_entry(
          v_ref.referrer_id, 'direct_approved', v_reward_amt,
          'referral_commission', v_tx_key,
          '10% Lifetime Affiliate Referral Reward (Eligible Net ₹' || v_net_earnings || ')'
        );
      END IF;

    ELSIF v_existing.status = 'pending' THEN
      -- Reconcile any pre-existing legacy pending referral row upon verified sale
      IF v_existing.reward_amount IS DISTINCT FROM v_reward_amt THEN
        PERFORM public.apply_wallet_referral_entry(
          v_ref.referrer_id, 'reverse_pending', v_existing.reward_amount,
          'referral_commission_pending', v_tx_key,
          'Clearing prior pending referral amount prior to approval'
        );
        UPDATE public.referral_commissions
        SET status = 'approved',
            gross_reference_amount = v_net_earnings,
            deductions_amount = 0.00,
            base_amount = v_net_earnings,
            reward_amount = v_reward_amt,
            notes = v_ref_pct || '% lifetime commission on verified Affiliate net earnings ₹' || v_net_earnings,
            updated_at = NOW()
        WHERE id = v_existing.id;

        PERFORM public.apply_wallet_referral_entry(
          v_ref.referrer_id, 'direct_approved', v_reward_amt,
          'referral_commission', v_tx_key,
          '10% Lifetime Affiliate Referral Reward approved (Eligible Net ₹' || v_net_earnings || ')'
        );
      ELSE
        UPDATE public.referral_commissions
        SET status = 'approved',
            gross_reference_amount = v_net_earnings,
            deductions_amount = 0.00,
            base_amount = v_net_earnings,
            reward_amount = v_reward_amt,
            notes = v_ref_pct || '% lifetime commission on verified Affiliate net earnings ₹' || v_net_earnings,
            updated_at = NOW()
        WHERE id = v_existing.id;

        PERFORM public.apply_wallet_referral_entry(
          v_ref.referrer_id, 'pending_to_approved', v_reward_amt,
          'referral_commission', v_tx_key,
          '10% Lifetime Affiliate Referral Reward approved (Eligible Net ₹' || v_net_earnings || ')'
        );
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_affiliate_commission_referral() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_referral_on_commission_record ON public.commission_records;
CREATE TRIGGER trg_referral_on_commission_record
  AFTER INSERT OR UPDATE OF status, commission_amount ON public.commission_records
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_affiliate_commission_referral();

-- B. Referred Seller Net Earnings:
--    10% of actual seller_net_amount after affiliate commission and 15% platform fee.
CREATE OR REPLACE FUNCTION public.trg_fn_seller_sale_referral()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ref RECORD;
  v_ref_pct NUMERIC := 10.00;
  v_plat_pct NUMERIC := 15.00;
  v_sale_gross NUMERIC;
  v_aff_comm NUMERIC;
  v_plat_fee NUMERIC;
  v_expected_net NUMERIC;
  v_seller_net NUMERIC;
  v_deductions NUMERIC;
  v_reward_amt NUMERIC;
  v_tx_key TEXT;
  v_existing RECORD;
BEGIN
  v_tx_key := 'sale:' || NEW.id::text;

  IF NEW.status IN ('refunded', 'disputed') THEN
    -- Propagate refund/dispute to linked commission_records and reverse direct affiliate wallet credit
    PERFORM set_config('clickbarry.bypass_commission_guard', 'on', true);
    UPDATE public.commission_records
    SET status = 'disputed',
        notes = COALESCE(notes || ' | ', '') || 'Sale ' || NEW.status || ' (' || NEW.order_reference || ')',
        updated_at = NOW()
    WHERE sale_id = NEW.id
      AND status IN ('pending', 'verified', 'paid');
    PERFORM set_config('clickbarry.bypass_commission_guard', 'off', true);

    IF NEW.affiliate_id IS NOT NULL
       AND COALESCE(NEW.affiliate_commission_amount, 0) > 0
       AND EXISTS (
         SELECT 1 FROM public.wallet_ledger
         WHERE reference_type = 'commission_record'
           AND reference_id = 'comm_sale:' || NEW.id::text
           AND entry_type = 'commission_approved'
       ) THEN
      PERFORM public.apply_wallet_referral_entry(
        NEW.affiliate_id, 'reverse_approved', NEW.affiliate_commission_amount,
        'commission_record', 'comm_sale:' || NEW.id::text,
        'Reversed affiliate commission due to ' || NEW.status || ' sale #' || NEW.order_reference
      );
    END IF;

    FOR v_existing IN
      SELECT * FROM public.referral_commissions
      WHERE source_transaction_id = v_tx_key
        AND status IN ('pending', 'approved', 'paid')
      FOR UPDATE
    LOOP
      UPDATE public.referral_commissions
      SET status = 'reversed',
          reversal_reason = 'Seller sale ' || NEW.status || ' (' || NEW.order_reference || ')',
          reversed_at = NOW(),
          updated_at = NOW()
      WHERE id = v_existing.id;

      IF v_existing.status = 'pending' THEN
        PERFORM public.apply_wallet_referral_entry(
          v_existing.referrer_id, 'reverse_pending', v_existing.reward_amount,
          'referral_reversal', v_tx_key,
          'Removed pending 10% Seller referral reward due to ' || NEW.status || ' sale #' || NEW.order_reference
        );
      ELSIF v_existing.status IN ('approved', 'paid') THEN
        PERFORM public.apply_wallet_referral_entry(
          v_existing.referrer_id, 'reverse_approved', v_existing.reward_amount,
          'referral_reversal', v_tx_key,
          'Reversed 10% Seller referral reward due to ' || NEW.status || ' sale #' || NEW.order_reference
        );
      END IF;

      INSERT INTO public.referral_fraud_logs (user_id, referrer_id, event_type, severity, details)
      VALUES (
        NEW.seller_id, v_existing.referrer_id, 'commission_reversed', 'low',
        'Reversed Seller referral commission (' || v_tx_key || ') due to sale status ' || NEW.status
      );
    END LOOP;
    RETURN NEW;
  END IF;

  SELECT * INTO v_ref
  FROM public.referrals
  WHERE referred_user_id = NEW.seller_id
    AND status = 'active'
  LIMIT 1;

  IF v_ref.id IS NULL OR v_ref.referrer_id = NEW.seller_id THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_ref.referrer_id AND status = 'active') THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(referral_commission_percentage, 10.00), COALESCE(platform_fee_percentage, 15.00)
  INTO v_ref_pct, v_plat_pct
  FROM public.website_settings
  WHERE id = 'clickbarry_main'
  LIMIT 1;

  v_sale_gross := ROUND(GREATEST(0, COALESCE(NEW.sale_amount, 0)), 2);
  v_aff_comm := ROUND(GREATEST(0, COALESCE(NEW.affiliate_commission_amount, 0)), 2);
  v_plat_fee := ROUND(GREATEST(0, COALESCE(NEW.platform_fee_amount, 0)), 2);

  IF v_plat_fee = 0 AND v_sale_gross > 0 THEN
    v_plat_fee := ROUND(v_sale_gross * (COALESCE(NULLIF(NEW.platform_fee_pct, 0), v_plat_pct, 15.00) / 100.0), 2);
  END IF;

  v_deductions := ROUND(v_aff_comm + v_plat_fee, 2);
  v_expected_net := GREATEST(0, ROUND(v_sale_gross - v_deductions, 2));

  -- Use seller_net_amount, defensively capped at sale_amount minus affiliate commission & platform fee
  v_seller_net := CASE
    WHEN v_sale_gross > 0 THEN LEAST(ROUND(GREATEST(0, COALESCE(NEW.seller_net_amount, 0)), 2), v_expected_net)
    ELSE ROUND(GREATEST(0, COALESCE(NEW.seller_net_amount, 0)), 2)
  END;

  v_reward_amt := ROUND(v_seller_net * (COALESCE(v_ref_pct, 10.00) / 100.0), 2);

  IF v_reward_amt <= 0 THEN
    RETURN NEW;
  END IF;

  -- Do NOT credit wallets or create referral rewards while sale is pending (unverified).
  -- Only process Seller referral reward once the underlying sale is genuinely verified.
  IF NEW.status = 'verified' THEN
    SELECT * INTO v_existing
    FROM public.referral_commissions
    WHERE referred_user_id = NEW.seller_id
      AND reward_type = 'lifetime_commission'
      AND source_transaction_id = v_tx_key
    FOR UPDATE;

    IF v_existing.id IS NULL THEN
      INSERT INTO public.referral_commissions (
        referrer_id, referred_user_id, referral_id, reward_type, source_type,
        source_transaction_id, gross_reference_amount, deductions_amount, base_amount,
        commission_rate, reward_amount, status, notes
      )
      VALUES (
        v_ref.referrer_id, NEW.seller_id, v_ref.id, 'lifetime_commission', 'seller_net_earning',
        v_tx_key, v_sale_gross, v_deductions, v_seller_net,
        v_ref_pct, v_reward_amt, 'approved',
        v_ref_pct || '% lifetime commission on verified Seller net earnings ₹' || v_seller_net
      )
      ON CONFLICT (referred_user_id, reward_type, source_transaction_id) WHERE source_transaction_id IS NOT NULL
      DO NOTHING
      RETURNING * INTO v_existing;

      IF v_existing.id IS NOT NULL THEN
        PERFORM public.apply_wallet_referral_entry(
          v_ref.referrer_id, 'direct_approved', v_reward_amt,
          'referral_commission', v_tx_key,
          '10% Lifetime Seller Referral Reward (Net Base ₹' || v_seller_net || ')'
        );
      END IF;

    ELSIF v_existing.status = 'pending' THEN
      IF v_existing.reward_amount IS DISTINCT FROM v_reward_amt THEN
        PERFORM public.apply_wallet_referral_entry(
          v_ref.referrer_id, 'reverse_pending', v_existing.reward_amount,
          'referral_commission_pending', v_tx_key,
          'Clearing prior pending seller referral amount prior to approval'
        );
        UPDATE public.referral_commissions
        SET status = 'approved',
            gross_reference_amount = v_sale_gross,
            deductions_amount = v_deductions,
            base_amount = v_seller_net,
            reward_amount = v_reward_amt,
            updated_at = NOW()
        WHERE id = v_existing.id;

        PERFORM public.apply_wallet_referral_entry(
          v_ref.referrer_id, 'direct_approved', v_reward_amt,
          'referral_commission', v_tx_key,
          '10% Lifetime Seller Referral Reward approved (Net Base ₹' || v_seller_net || ')'
        );
      ELSE
        UPDATE public.referral_commissions
        SET status = 'approved',
            gross_reference_amount = v_sale_gross,
            deductions_amount = v_deductions,
            base_amount = v_seller_net,
            reward_amount = v_reward_amt,
            updated_at = NOW()
        WHERE id = v_existing.id;

        PERFORM public.apply_wallet_referral_entry(
          v_ref.referrer_id, 'pending_to_approved', v_reward_amt,
          'referral_commission', v_tx_key,
          '10% Lifetime Seller Referral Reward approved (Net Base ₹' || v_seller_net || ')'
        );
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_seller_sale_referral() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_referral_on_sale ON public.sales;
CREATE TRIGGER trg_referral_on_sale
  AFTER INSERT OR UPDATE OF status, seller_net_amount ON public.sales
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_seller_sale_referral();

-- ------------------------------------------------------------------------------
-- 9. PRIVACY-SAFE USER SUMMARY RPC & ADMIN MANAGEMENT RPCS
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_my_referrals_summary();
CREATE OR REPLACE FUNCTION public.get_my_referrals_summary()
RETURNS TABLE (
  id UUID,
  referrer_id UUID,
  referred_user_id UUID,
  referred_display_name TEXT,
  referred_masked_email TEXT,
  referral_code_used TEXT,
  referral_type TEXT,
  status TEXT,
  referred_subscription_status TEXT,
  bonus_status TEXT,
  bonus_amount NUMERIC,
  lifetime_commission_total NUMERIC,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    r.id,
    r.referrer_id,
    r.referred_user_id,
    COALESCE(NULLIF(TRIM(p.full_name), ''), SPLIT_PART(COALESCE(p.email, 'Member'), '@', 1)) AS referred_display_name,
    CASE
      WHEN p.email IS NOT NULL AND POSITION('@' IN p.email) > 1 THEN
        LEFT(p.email, 2) || '***@' || SPLIT_PART(p.email, '@', 2)
      ELSE 'member'
    END AS referred_masked_email,
    r.referral_code_used,
    r.referral_type,
    r.status,
    COALESCE(p.subscription_status, 'none') AS referred_subscription_status,
    CASE
      WHEN r.referral_type <> 'seller' THEN 'not_applicable'
      WHEN EXISTS (
        SELECT 1 FROM public.referral_commissions rc
        WHERE rc.referred_user_id = r.referred_user_id
          AND rc.reward_type = 'one_time_bonus'
          AND rc.status IN ('approved', 'paid')
      ) THEN 'credited'
      WHEN EXISTS (
        SELECT 1 FROM public.referral_commissions rc
        WHERE rc.referred_user_id = r.referred_user_id
          AND rc.reward_type = 'one_time_bonus'
          AND rc.status = 'reversed'
      ) THEN 'reversed'
      WHEN p.subscription_status = 'failed' THEN 'failed_pass'
      WHEN p.subscription_status = 'refunded' THEN 'reversed'
      ELSE 'pending_pass'
    END AS bonus_status,
    COALESCE((
      SELECT SUM(rc.reward_amount)
      FROM public.referral_commissions rc
      WHERE rc.referred_user_id = r.referred_user_id
        AND rc.reward_type = 'one_time_bonus'
        AND rc.status IN ('approved', 'paid')
    ), 0)::NUMERIC AS bonus_amount,
    COALESCE((
      SELECT SUM(rc.reward_amount)
      FROM public.referral_commissions rc
      WHERE rc.referred_user_id = r.referred_user_id
        AND rc.reward_type = 'lifetime_commission'
        AND rc.status IN ('approved', 'paid')
    ), 0)::NUMERIC AS lifetime_commission_total,
    r.created_at
  FROM public.referrals r
  JOIN public.profiles p ON p.id = r.referred_user_id
  WHERE r.referrer_id = auth.uid()
  ORDER BY r.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_referrals_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_referrals_summary() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_manage_referral_commission(
  p_commission_id UUID,
  p_new_status TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_rec RECORD;
  v_admin_email TEXT;
  v_ref_key TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Super Admin access required');
  END IF;

  IF p_new_status NOT IN ('pending', 'approved', 'paid', 'reversed') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid referral commission status');
  END IF;

  SELECT email INTO v_admin_email FROM auth.users WHERE id = auth.uid();

  SELECT * INTO v_rec
  FROM public.referral_commissions
  WHERE id = p_commission_id
  FOR UPDATE;

  IF v_rec.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Referral commission not found');
  END IF;

  IF v_rec.status = p_new_status THEN
    RETURN jsonb_build_object('success', true, 'message', 'Status unchanged');
  END IF;

  IF v_rec.status = 'reversed' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Reversed referral commissions are terminal and cannot be reopened');
  END IF;

  IF v_rec.status = 'pending' AND p_new_status = 'paid' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Pending referral commission must be approved before marking as paid');
  END IF;

  IF v_rec.status IN ('approved', 'paid') AND p_new_status = 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Approved or paid referral commissions cannot revert to pending');
  END IF;

  IF v_rec.status = 'paid' AND p_new_status = 'approved' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Paid referral commissions cannot revert to approved');
  END IF;

  UPDATE public.referral_commissions
  SET status = p_new_status,
      reversal_reason = CASE WHEN p_new_status = 'reversed' THEN COALESCE(p_reason, 'Reversed by Admin') ELSE reversal_reason END,
      reversed_at = CASE WHEN p_new_status = 'reversed' THEN NOW() ELSE reversed_at END,
      updated_at = NOW()
  WHERE id = p_commission_id;

  v_ref_key := COALESCE(v_rec.source_transaction_id, v_rec.id::text);

  IF p_new_status = 'approved' AND v_rec.status = 'pending' THEN
    PERFORM public.apply_wallet_referral_entry(
      v_rec.referrer_id, 'pending_to_approved', v_rec.reward_amount,
      CASE WHEN v_rec.reward_type = 'one_time_bonus' THEN 'referral_bonus' ELSE 'referral_commission' END,
      v_ref_key,
      'Admin approved referral reward of ₹' || v_rec.reward_amount
    );
  -- Note: approved -> paid marks the referral_commissions record settled without double-crediting
  -- wallet_ledger (approved already credited total_approved_earnings; payout happens via withdrawal_requests).
  ELSIF p_new_status = 'reversed' AND v_rec.status = 'pending' THEN
    PERFORM public.apply_wallet_referral_entry(
      v_rec.referrer_id, 'reverse_pending', v_rec.reward_amount,
      'referral_reversal', v_ref_key,
      'Admin removed pending referral reward: ' || COALESCE(p_reason, 'Manual review')
    );
  ELSIF p_new_status = 'reversed' AND v_rec.status IN ('approved', 'paid') THEN
    PERFORM public.apply_wallet_referral_entry(
      v_rec.referrer_id, 'reverse_approved', v_rec.reward_amount,
      'referral_reversal', v_ref_key,
      'Admin reversed referral reward: ' || COALESCE(p_reason, 'Policy/fraud reversal')
    );

    INSERT INTO public.referral_fraud_logs (user_id, referrer_id, event_type, severity, details)
    VALUES (
      v_rec.referred_user_id, v_rec.referrer_id, 'commission_reversed', 'medium',
      'Admin reversed ₹' || v_rec.reward_amount || ': ' || COALESCE(p_reason, 'Manual review')
    );
  END IF;

  INSERT INTO public.admin_audit_logs (admin_id, admin_email, action, target_type, target_id, details)
  VALUES (
    auth.uid(),
    COALESCE(v_admin_email, 'gnetam108@gmail.com'),
    'REFERRAL_COMMISSION_' || UPPER(p_new_status),
    'referral',
    p_commission_id::text,
    'Referral reward updated from ' || v_rec.status || ' to ' || p_new_status || '. Reason: ' || COALESCE(p_reason, 'Admin action')
  );

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_manage_referral_commission(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_manage_referral_commission(UUID, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_toggle_referral_block(
  p_referral_id UUID,
  p_status TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_ref RECORD;
  v_admin_email TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Super Admin access required');
  END IF;

  IF p_status NOT IN ('active', 'blocked') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid status');
  END IF;

  SELECT email INTO v_admin_email FROM auth.users WHERE id = auth.uid();

  SELECT * INTO v_ref FROM public.referrals WHERE id = p_referral_id FOR UPDATE;
  IF v_ref.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Referral record not found');
  END IF;

  UPDATE public.referrals
  SET status = p_status,
      block_reason = CASE WHEN p_status = 'blocked' THEN COALESCE(p_reason, 'Blocked by Admin') ELSE NULL END,
      updated_at = NOW()
  WHERE id = p_referral_id;

  IF p_status = 'blocked' THEN
    INSERT INTO public.referral_fraud_logs (user_id, referrer_id, attempted_code, event_type, severity, details)
    VALUES (
      v_ref.referred_user_id, v_ref.referrer_id, v_ref.referral_code_used,
      'referral_blocked_by_admin', 'high',
      'Referral blocked by Admin: ' || COALESCE(p_reason, 'Suspicious activity')
    );
  END IF;

  INSERT INTO public.admin_audit_logs (admin_id, admin_email, action, target_type, target_id, details)
  VALUES (
    auth.uid(),
    COALESCE(v_admin_email, 'gnetam108@gmail.com'),
    'REFERRAL_' || UPPER(p_status),
    'referral',
    p_referral_id::text,
    'Referral status set to ' || p_status || '. Reason: ' || COALESCE(p_reason, 'Admin action')
  );

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_toggle_referral_block(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toggle_referral_block(UUID, TEXT, TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 10. IMMUTABILITY TRIGGERS FOR AUDIT LOGS, LEDGER & RAZORPAY TRANSACTIONS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_ledger_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Financial wallet_ledger entries are immutable and cannot be updated or deleted.';
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_ledger_tampering() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_ledger_update ON public.wallet_ledger;
CREATE TRIGGER trg_prevent_ledger_update
  BEFORE UPDATE OR DELETE ON public.wallet_ledger
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_ledger_tampering();

CREATE OR REPLACE FUNCTION public.prevent_audit_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Audit log entries are tamper-proof and cannot be updated or deleted.';
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_audit_tampering() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_audit_update ON public.admin_audit_logs;
CREATE TRIGGER trg_prevent_audit_update
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_tampering();

CREATE OR REPLACE FUNCTION public.prevent_razorpay_tx_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Razorpay transaction audit entries are immutable and cannot be updated or deleted.';
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_razorpay_tx_tampering() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_razorpay_tx_tampering ON public.razorpay_transactions;
CREATE TRIGGER trg_prevent_razorpay_tx_tampering
  BEFORE UPDATE OR DELETE ON public.razorpay_transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_razorpay_tx_tampering();

-- ------------------------------------------------------------------------------
-- 11. SURGICAL RLS HARDENING (PRESERVES EXISTING POLICIES; NO BLANKET DELETION)
-- ------------------------------------------------------------------------------
-- Ensures RLS is enabled on all affected tables and ONLY drops/replaces specific
-- identified conflicting or overly permissive policies from earlier phases, while
-- preserving all legitimate existing ClickBarry policies intact.

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.website_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payout_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawal_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_fees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commission_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seller_membership_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.razorpay_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_commissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_fraud_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

-- 11.1 ADMIN_USERS RLS
-- Replace Phase 5 "Admins can view admin_users" (allowed auth.uid() = id for any seeded row)
-- so ONLY the explicitly configured email-confirmed Super Admin (public.is_admin()) can read admin_users.
DROP POLICY IF EXISTS "Admins can view admin_users" ON public.admin_users;
DROP POLICY IF EXISTS "Only configured super admin reads admin_users" ON public.admin_users;
CREATE POLICY "Only configured super admin reads admin_users"
  ON public.admin_users
  FOR SELECT
  USING (public.is_admin());

DROP POLICY IF EXISTS "Block client inserts on admin_users" ON public.admin_users;
CREATE POLICY "Block client inserts on admin_users"
  ON public.admin_users
  FOR INSERT
  WITH CHECK (false);

DROP POLICY IF EXISTS "Block client updates on admin_users" ON public.admin_users;
CREATE POLICY "Block client updates on admin_users"
  ON public.admin_users
  FOR UPDATE
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS "Block client deletes on admin_users" ON public.admin_users;
CREATE POLICY "Block client deletes on admin_users"
  ON public.admin_users
  FOR DELETE
  USING (false);

-- 11.2 PROFILES RLS
-- Preserves existing Phase 3 policies:
--   "Users can view own profile", "Users can insert own profile", "Users can update own profile".
-- Idempotently ensures Phase 8 Admin policies + Admin-only DELETE protection.
DROP POLICY IF EXISTS "Admins view all profiles" ON public.profiles;
CREATE POLICY "Admins view all profiles"
  ON public.profiles
  FOR SELECT
  USING (public.is_admin() OR auth.uid() = id);

DROP POLICY IF EXISTS "Admins update all profiles" ON public.profiles;
CREATE POLICY "Admins update all profiles"
  ON public.profiles
  FOR UPDATE
  USING (public.is_admin() OR auth.uid() = id)
  WITH CHECK (public.is_admin() OR auth.uid() = id);

DROP POLICY IF EXISTS "Only admin deletes profiles" ON public.profiles;
CREATE POLICY "Only admin deletes profiles"
  ON public.profiles
  FOR DELETE
  USING (public.is_admin());

-- 11.3 WEBSITE_SETTINGS RLS
-- Preserves existing Phase 6 policies:
--   "Anyone can view website settings", "Admins can update website settings".
-- Adds Admin-only INSERT (needed for Admin upsert) and DELETE policies.
DROP POLICY IF EXISTS "Only admin inserts website settings" ON public.website_settings;
CREATE POLICY "Only admin inserts website settings"
  ON public.website_settings
  FOR INSERT
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Only admin deletes website settings" ON public.website_settings;
CREATE POLICY "Only admin deletes website settings"
  ON public.website_settings
  FOR DELETE
  USING (public.is_admin());

-- 11.4 PAYOUT_SETTINGS RLS
-- Preserves existing Phase 5 policies untouched:
--   "Public read payout_settings", "Admins update payout_settings" (FOR ALL public.is_admin()).

-- 11.5 ADMIN_AUDIT_LOGS RLS
-- Preserves Phase 6 "Admins can view audit logs".
-- Replaces Phase 6 "Admins can insert audit logs" because it previously allowed ANY
-- authenticated user (OR auth.role() = 'authenticated') to insert forged audit logs.
DROP POLICY IF EXISTS "Admins can insert audit logs" ON public.admin_audit_logs;
CREATE POLICY "Admins can insert audit logs"
  ON public.admin_audit_logs
  FOR INSERT
  WITH CHECK (public.is_admin());

-- 11.6 AFFILIATE_WALLETS RLS
-- Preserves existing Phase 5 policy untouched:
--   "Affiliates view own wallet" (owner/admin SELECT only; writes happen strictly in SECURITY DEFINER triggers/RPCs).

-- 11.7 WALLET_LEDGER RLS
-- Preserves existing Phase 5 policy:
--   "Affiliates view own ledger".
-- Adds restricted INSERT allowing users to insert ONLY a withdrawal_reserved ledger row
-- matching their own pending withdrawal_requests record (preventing arbitrary wallet credits).
DROP POLICY IF EXISTS "Users insert matching withdrawal reservation or admin" ON public.wallet_ledger;
CREATE POLICY "Users insert matching withdrawal reservation or admin"
  ON public.wallet_ledger
  FOR INSERT
  WITH CHECK (
    public.is_admin()
    OR (
      auth.uid() = affiliate_id
      AND entry_type = 'withdrawal_reserved'
      AND reference_type = 'withdrawal_request'
      AND EXISTS (
        SELECT 1 FROM public.withdrawal_requests wr
        WHERE wr.affiliate_id = auth.uid()
          AND wr.request_number = wallet_ledger.reference_id
          AND wr.amount = wallet_ledger.amount
          AND wr.status = 'pending'
      )
    )
  );

-- 11.8 WITHDRAWAL_REQUESTS RLS
-- Preserves existing Phase 5 policies:
--   "Affiliates view own withdrawal requests", "Admins manage withdrawal requests".
-- Replaces Phase 5 "Affiliates create withdrawal requests" so new client inserts are strictly
-- locked to status = 'pending' with NULL admin-settlement columns.
DROP POLICY IF EXISTS "Affiliates create withdrawal requests" ON public.withdrawal_requests;
DROP POLICY IF EXISTS "Affiliates create own pending withdrawal requests" ON public.withdrawal_requests;
CREATE POLICY "Affiliates create own pending withdrawal requests"
  ON public.withdrawal_requests
  FOR INSERT
  WITH CHECK (
    public.is_admin()
    OR (
      auth.uid() = affiliate_id
      AND status = 'pending'
      AND processed_by IS NULL
      AND processed_at IS NULL
      AND transaction_reference IS NULL
    )
  );

DROP POLICY IF EXISTS "Block deleting withdrawal requests" ON public.withdrawal_requests;
CREATE POLICY "Block deleting withdrawal requests"
  ON public.withdrawal_requests
  FOR DELETE
  USING (false);

-- 11.9 PLATFORM_FEES RLS
-- Removes conflicting Phase 9 "Users insert withdrawal fee record on own request" policy that allowed
-- affiliates to insert arbitrary affiliate_withdrawal_fee rows directly; only Admin/server manages writes.
DROP POLICY IF EXISTS "Users insert withdrawal fee record on own request" ON public.platform_fees;

DROP POLICY IF EXISTS "Users read own platform fee entries" ON public.platform_fees;
CREATE POLICY "Users read own platform fee entries"
  ON public.platform_fees
  FOR SELECT
  USING (auth.uid() = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Admin manages platform fees" ON public.platform_fees;
CREATE POLICY "Admin manages platform fees"
  ON public.platform_fees
  FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 11.10 COMMISSION_RECORDS RLS
-- Preserves existing SELECT & Admin UPDATE policies:
--   "Affiliates view own commissions" (Phase 3 Hybrid),
--   "Sellers and admins view commissions" (Phase 8),
--   "Admins update commission records" (Phase 8).
-- Drops ONLY the two unsafe INSERT policies:
--   1) Phase 3 Hybrid "Sellers insert commission records" (WITH CHECK (true)),
--   2) Phase 8 "Admins or sellers insert commission records" (allowed Sellers to forge commissions).
-- Replaces with Admin-only INSERT/DELETE (server RPCs run under SECURITY DEFINER).
DROP POLICY IF EXISTS "Sellers insert commission records" ON public.commission_records;
DROP POLICY IF EXISTS "Admins or sellers insert commission records" ON public.commission_records;

DROP POLICY IF EXISTS "Sellers view direct seller_id commissions" ON public.commission_records;
CREATE POLICY "Sellers view direct seller_id commissions"
  ON public.commission_records
  FOR SELECT
  USING (auth.uid() = seller_id);

DROP POLICY IF EXISTS "Only admin inserts commission records" ON public.commission_records;
CREATE POLICY "Only admin inserts commission records"
  ON public.commission_records
  FOR INSERT
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Admins delete commission records" ON public.commission_records;
CREATE POLICY "Admins delete commission records"
  ON public.commission_records
  FOR DELETE
  USING (public.is_admin());

-- 11.11 SALES RLS (idempotent Phase 9 alignment)
DROP POLICY IF EXISTS "Sales read own or admin" ON public.sales;
CREATE POLICY "Sales read own or admin"
  ON public.sales
  FOR SELECT
  USING (auth.uid() = seller_id OR auth.uid() = affiliate_id OR public.is_admin());

DROP POLICY IF EXISTS "Admin manages sales" ON public.sales;
CREATE POLICY "Admin manages sales"
  ON public.sales
  FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 11.12 SELLER_MEMBERSHIP_PAYMENTS RLS
-- Preserves existing "Sellers can view own membership payments" policy.
-- Replaces legacy PayU "Sellers can create payment intent" (which lacked Razorpay unverified checks)
-- and drops "Admins manage membership payments" (even browser Admin updates cannot bypass Edge HMAC verification).
DROP POLICY IF EXISTS "Sellers can create payment intent" ON public.seller_membership_payments;
DROP POLICY IF EXISTS "Admins manage membership payments" ON public.seller_membership_payments;
DROP POLICY IF EXISTS "Sellers create unverified Razorpay payment intent" ON public.seller_membership_payments;
CREATE POLICY "Sellers create unverified Razorpay payment intent"
  ON public.seller_membership_payments
  FOR INSERT
  WITH CHECK (
    auth.uid() = seller_id
    AND payment_gateway = 'razorpay'
    AND amount = 999.00
    AND amount_paise = 99900
    AND UPPER(currency) = 'INR'
    AND status IN ('created', 'pending')
    AND signature_verified = false
    AND verification_source IS NULL
    AND razorpay_payment_id IS NULL
    AND razorpay_signature IS NULL
  );

-- 11.13 RAZORPAY_TRANSACTIONS RLS (Read-only for owner/admin; written strictly via service_role RPC/triggers)
DROP POLICY IF EXISTS "Sellers view own razorpay transactions" ON public.razorpay_transactions;
CREATE POLICY "Sellers view own razorpay transactions"
  ON public.razorpay_transactions
  FOR SELECT
  USING (auth.uid() = seller_id OR public.is_admin());

-- 11.14 REFERRALS RLS (idempotent Phase 9 alignment)
DROP POLICY IF EXISTS "Referrer and referred read own referrals" ON public.referrals;
CREATE POLICY "Referrer and referred read own referrals"
  ON public.referrals
  FOR SELECT
  USING (auth.uid() = referrer_id OR auth.uid() = referred_user_id OR public.is_admin());

DROP POLICY IF EXISTS "Admin manages referrals" ON public.referrals;
CREATE POLICY "Admin manages referrals"
  ON public.referrals
  FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 11.15 REFERRAL_COMMISSIONS RLS (idempotent Phase 9 alignment)
DROP POLICY IF EXISTS "Users read own referral commissions" ON public.referral_commissions;
CREATE POLICY "Users read own referral commissions"
  ON public.referral_commissions
  FOR SELECT
  USING (auth.uid() = referrer_id OR public.is_admin());

DROP POLICY IF EXISTS "Admin manages referral commissions" ON public.referral_commissions;
CREATE POLICY "Admin manages referral commissions"
  ON public.referral_commissions
  FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 11.16 REFERRAL_FRAUD_LOGS RLS
DROP POLICY IF EXISTS "Admins read and update referral fraud logs" ON public.referral_fraud_logs;
CREATE POLICY "Admins read and update referral fraud logs"
  ON public.referral_fraud_logs
  FOR SELECT
  USING (public.is_admin());

DROP POLICY IF EXISTS "Admins update referral fraud logs" ON public.referral_fraud_logs;
CREATE POLICY "Admins update referral fraud logs"
  ON public.referral_fraud_logs
  FOR UPDATE
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Admins delete referral fraud logs" ON public.referral_fraud_logs;
CREATE POLICY "Admins delete referral fraud logs"
  ON public.referral_fraud_logs
  FOR DELETE
  USING (public.is_admin());

DROP POLICY IF EXISTS "Authenticated log own blocked referral attempt" ON public.referral_fraud_logs;
CREATE POLICY "Authenticated log own blocked referral attempt"
  ON public.referral_fraud_logs
  FOR INSERT
  WITH CHECK (
    public.is_admin()
    OR (
      auth.uid() IS NOT NULL
      AND auth.uid() = user_id
      AND resolved = false
      AND event_type IN ('self_referral_blocked', 'duplicate_referral_blocked', 'invalid_referral_code')
      AND severity IN ('low', 'medium', 'high')
    )
  );

-- 11.17 PRODUCTS, AFFILIATE_PRODUCTS, PRODUCT_EVENTS & AFFILIATE ACTIVITY RLS
-- Preserves existing safe policies on public.products:
--   "Admins can moderate products" (Phase 7),
--   "Sellers delete own products" (Phase 8).
-- Drops ONLY specific legacy/conflicting policies from Phases 1, 3, 8 & 9 that allowed
-- unauthenticated product browsing, unpaid Seller inserts/updates, or self-approval bypasses.
DROP POLICY IF EXISTS "Public can view published products" ON public.products;
DROP POLICY IF EXISTS "Public view published products" ON public.products;
DROP POLICY IF EXISTS "Anyone can view published products" ON public.products;
DROP POLICY IF EXISTS "Sellers can manage their own products" ON public.products;
DROP POLICY IF EXISTS "Sellers can create products" ON public.products;
DROP POLICY IF EXISTS "Sellers can update own products" ON public.products;
DROP POLICY IF EXISTS "Marketplace approved products only" ON public.products;
DROP POLICY IF EXISTS "Sellers insert own products" ON public.products;
DROP POLICY IF EXISTS "Sellers insert own pending products" ON public.products;
DROP POLICY IF EXISTS "Sellers update own products" ON public.products;

DROP POLICY IF EXISTS "Marketplace authenticated approved products only" ON public.products;
CREATE POLICY "Marketplace authenticated approved products only"
  ON public.products
  FOR SELECT
  USING (
    auth.uid() IS NOT NULL AND (
      (status = 'published' AND approval_status = 'approved' AND public.is_active_seller_product(seller_id))
      OR auth.uid() = seller_id
      OR public.is_admin()
    )
  );

DROP POLICY IF EXISTS "Verified sellers insert pending products" ON public.products;
CREATE POLICY "Verified sellers insert pending products"
  ON public.products
  FOR INSERT
  WITH CHECK (
    public.is_admin()
    OR (
      auth.uid() = seller_id
      AND approval_status = 'pending'
      AND COALESCE(is_featured, false) = false
      AND rejection_reason IS NULL
      AND admin_notes IS NULL
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.status = 'active'
          AND p.role IN ('seller', 'admin')
          AND p.subscription_status = 'active'
      )
    )
  );

DROP POLICY IF EXISTS "Sellers update own general product info" ON public.products;
CREATE POLICY "Sellers update own general product info"
  ON public.products
  FOR UPDATE
  USING (
    public.is_admin()
    OR (
      auth.uid() = seller_id
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.status = 'active'
          AND p.role IN ('seller', 'admin')
          AND p.subscription_status = 'active'
      )
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      auth.uid() = seller_id
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.status = 'active'
          AND p.role IN ('seller', 'admin')
          AND p.subscription_status = 'active'
      )
    )
  );

-- Harden legacy public.affiliate_products:
-- Affiliates must NEVER insert, update, delete, or publish products, and anonymous/marketplace users
-- must NOT read legacy/unpublished affiliate_products. Only Admin (public.is_admin()) / service_role
-- may read or manage any legacy affiliate_products records.
CREATE OR REPLACE FUNCTION public.protect_affiliate_products_admin_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_trusted BOOLEAN;
BEGIN
  v_is_trusted := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
    OR public.is_admin()
  );

  IF NOT v_is_trusted THEN
    RAISE EXCEPTION 'Only verified Sellers may list products in public.products for Admin approval. Affiliates cannot create, update, or publish products.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_affiliate_products_admin_only() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'affiliate_products') THEN
    EXECUTE 'ALTER TABLE public.affiliate_products ENABLE ROW LEVEL SECURITY';

    EXECUTE 'DROP POLICY IF EXISTS "Public view published affiliate products" ON public.affiliate_products';
    EXECUTE 'DROP POLICY IF EXISTS "Affiliates manage own products" ON public.affiliate_products';
    EXECUTE 'DROP POLICY IF EXISTS "Admins read legacy affiliate products" ON public.affiliate_products';
    EXECUTE 'DROP POLICY IF EXISTS "Admins insert legacy affiliate products" ON public.affiliate_products';
    EXECUTE 'DROP POLICY IF EXISTS "Admins update legacy affiliate products" ON public.affiliate_products';
    EXECUTE 'DROP POLICY IF EXISTS "Admins delete legacy affiliate products" ON public.affiliate_products';

    EXECUTE '
      CREATE POLICY "Admins read legacy affiliate products"
        ON public.affiliate_products
        FOR SELECT
        USING (auth.uid() IS NOT NULL AND public.is_admin())';

    EXECUTE '
      CREATE POLICY "Admins insert legacy affiliate products"
        ON public.affiliate_products
        FOR INSERT
        WITH CHECK (auth.uid() IS NOT NULL AND public.is_admin())';

    EXECUTE '
      CREATE POLICY "Admins update legacy affiliate products"
        ON public.affiliate_products
        FOR UPDATE
        USING (auth.uid() IS NOT NULL AND public.is_admin())
        WITH CHECK (auth.uid() IS NOT NULL AND public.is_admin())';

    EXECUTE '
      CREATE POLICY "Admins delete legacy affiliate products"
        ON public.affiliate_products
        FOR DELETE
        USING (auth.uid() IS NOT NULL AND public.is_admin())';

    EXECUTE 'DROP TRIGGER IF EXISTS trg_protect_affiliate_products_admin_only ON public.affiliate_products';
    EXECUTE '
      CREATE TRIGGER trg_protect_affiliate_products_admin_only
        BEFORE INSERT OR UPDATE OR DELETE ON public.affiliate_products
        FOR EACH ROW
        EXECUTE FUNCTION public.protect_affiliate_products_admin_only()';
  END IF;
END $$;

-- Preserves Phase 1 & 3 product_events SELECT policies:
--   "Sellers can read events for their products", "Sellers can view own product events".
-- Replaces ONLY the two unsafe INSERT policies ("Public can insert product events" WITH CHECK (true)
-- and "Visitors can record product events" lacking approval_status = 'approved') + adds Admin SELECT.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'product_events') THEN
    EXECUTE 'ALTER TABLE public.product_events ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Public can insert product events" ON public.product_events';
    EXECUTE 'DROP POLICY IF EXISTS "Visitors can record product events" ON public.product_events';
    EXECUTE 'DROP POLICY IF EXISTS "Visitors record approved product events" ON public.product_events';
    EXECUTE '
      CREATE POLICY "Visitors record approved product events"
        ON public.product_events
        FOR INSERT
        WITH CHECK (
          auth.uid() IS NOT NULL
          AND event_type IN (''view'', ''shop_click'')
          AND EXISTS (
            SELECT 1 FROM public.products p
            WHERE p.id = product_events.product_id
              AND p.status = ''published''
              AND p.approval_status = ''approved''
              AND public.is_active_seller_product(p.seller_id)
          )
        )';

    EXECUTE 'DROP POLICY IF EXISTS "Admins view all product events" ON public.product_events';
    EXECUTE '
      CREATE POLICY "Admins view all product events"
        ON public.product_events
        FOR SELECT
        USING (public.is_admin())';
  END IF;
END $$;

-- Ensure Sellers can view affiliate links & clicks on their own products if Phase 8 wasn't run
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'affiliate_links') THEN
    EXECUTE 'ALTER TABLE public.affiliate_links ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Sellers view affiliate links for own products" ON public.affiliate_links';
    EXECUTE '
      CREATE POLICY "Sellers view affiliate links for own products"
        ON public.affiliate_links
        FOR SELECT
        USING (
          public.is_admin()
          OR auth.uid() = affiliate_id
          OR EXISTS (
            SELECT 1 FROM public.products p
            WHERE p.id = affiliate_links.product_id AND p.seller_id = auth.uid()
          )
        )';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'affiliate_clicks') THEN
    EXECUTE 'ALTER TABLE public.affiliate_clicks ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Sellers and admins view clicks" ON public.affiliate_clicks';
    EXECUTE '
      CREATE POLICY "Sellers and admins view clicks"
        ON public.affiliate_clicks
        FOR SELECT
        USING (
          public.is_admin()
          OR auth.uid() = affiliate_id
          OR EXISTS (
            SELECT 1 FROM public.products p
            WHERE p.id = affiliate_clicks.product_id AND p.seller_id = auth.uid()
          )
        )';
  END IF;
END $$;
