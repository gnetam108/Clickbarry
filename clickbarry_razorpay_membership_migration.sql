-- ==============================================================================
-- CLICKBARRY: MINIMAL RAZORPAY-ONLY SELLER LIFETIME MEMBERSHIP MIGRATION
-- File: clickbarry_razorpay_membership_migration.sql
-- Purpose: Safe, additive, transactional SQL migration solely for the ₹999
--          Razorpay Seller Lifetime Membership Pass (99900 paise / INR).
-- Compatible with: supabase/functions/razorpay-create-order,
--                  supabase/functions/razorpay-verify-payment,
--                  supabase/functions/razorpay-webhook
--
-- SAFETY GUARANTEES:
-- 1. Creates ONLY tables, columns, indexes, constraints, triggers, RLS, and RPCs
--    strictly required by the ₹999 INR (99900 paise) Razorpay payment flow.
-- 2. Does NOT create wallet, referral, withdrawal, or commission tables.
-- 3. Does NOT assume public.profiles contains `role` or `status` columns.
-- 4. Does NOT drop any existing tables, columns, constraints, triggers,
--    functions, or policies (stops with clear error instead of overwriting).
-- 5. Never uses CREATE OR REPLACE FUNCTION: inspects exact PostgreSQL function
--    identity (argument types, parameter modes, return type) first and aborts
--    if any conflicting or pre-existing routine already exists.
-- 6. Does NOT replace protect_profile_privileges() or alter product, profile,
--    or website_settings security policies; verifies existing profile triggers
--    and aborts if incompatible with clickbarry.bypass_profile_guard / service_role.
-- 7. Validates full structure (PK, FK, column types, nullability, constraints,
--    unexpected NOT NULL columns) of any pre-existing payment tables.
-- 8. Prevents permanently stuck `processing` webhook rows via atomic 2-minute
--    lease expiration + stale-lease reclaim inside claim_razorpay_webhook_event().
-- 9. Uses strict NULL-safe payment guards, trigger behavior inspection, and
--    exact pg_policies RLS definition verification (no duplicate_object swallow).
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 0. PRE-FLIGHT READ-ONLY SAFETY & COMPATIBILITY AUDIT (ZERO DESTRUCTIVE CHANGES)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_expected_fn RECORD;
  v_existing_fn RECORD;
  v_trig RECORD;
  v_routine_def TEXT;
  v_fn_name TEXT;
  v_profiles_exists BOOLEAN := false;
  v_profiles_pk_ok BOOLEAN := false;
  v_profiles_has_role BOOLEAN := false;
  v_profiles_has_status BOOLEAN := false;
  v_profiles_has_ref_code BOOLEAN := false;
  v_profiles_has_referred_by BOOLEAN := false;
  v_col RECORD;
  v_unexpected_nn TEXT;
  v_bad_nullable TEXT;
  v_bad_fk_target TEXT;
  v_orphan_count BIGINT := 0;
  v_dup_count BIGINT := 0;
BEGIN
  -- A. Verify public.profiles exists with UUID primary key
  SELECT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'profiles'
  ) INTO v_profiles_exists;

  IF NOT v_profiles_exists THEN
    RAISE EXCEPTION 'Required table public.profiles does not exist. Stopped migration safely.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
     AND kcu.table_name = tc.table_name
    JOIN information_schema.columns col
      ON col.table_schema = kcu.table_schema
     AND col.table_name = kcu.table_name
     AND col.column_name = kcu.column_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'profiles'
      AND tc.constraint_type = 'PRIMARY KEY'
      AND kcu.column_name = 'id'
      AND col.data_type = 'uuid'
  ) INTO v_profiles_pk_ok;

  IF NOT v_profiles_pk_ok THEN
    RAISE EXCEPTION 'Table public.profiles must have a PRIMARY KEY on column id (uuid). Stopped without making changes.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'role'
  ) INTO v_profiles_has_role;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'status'
  ) INTO v_profiles_has_status;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'referral_code'
  ) INTO v_profiles_has_ref_code;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'referred_by'
  ) INTO v_profiles_has_referred_by;

  -- B. Verify exact PostgreSQL identity of all 6 functions before creating any of them.
  --    Never silently overwrite existing functions or conflicting overloads.
  FOR v_expected_fn IN
    SELECT * FROM (VALUES
      ('claim_razorpay_webhook_event', 'text, text, text, text', 'jsonb'),
      ('finalize_razorpay_webhook_event', 'text, text', 'jsonb'),
      ('protect_seller_membership_payment', '', 'trigger'),
      ('prevent_razorpay_tx_tampering', '', 'trigger'),
      ('trg_fn_razorpay_membership_sync', '', 'trigger'),
      ('verify_razorpay_seller_membership', 'uuid, text, text, text, text, text, integer, text, text, text, text, jsonb', 'jsonb')
    ) AS t(fn_name, expected_args, expected_ret)
  LOOP
    FOR v_existing_fn IN
      SELECT
        r.routine_name,
        r.specific_name,
        LOWER(COALESCE(r.data_type, r.type_udt_name, '')) AS return_type,
        COALESCE((
          SELECT string_agg(
            LOWER(
              CASE
                WHEN p.data_type IN ('USER-DEFINED', 'ARRAY') THEN p.udt_name
                ELSE p.data_type
              END
            ),
            ', ' ORDER BY p.ordinal_position
          )
          FROM information_schema.parameters p
          WHERE p.specific_schema = r.specific_schema
            AND p.specific_name = r.specific_name
            AND p.parameter_mode IN ('IN', 'INOUT', 'VARIADIC')
        ), '') AS arg_sig
      FROM information_schema.routines r
      WHERE r.routine_schema = 'public'
        AND r.routine_name = v_expected_fn.fn_name
    LOOP
      IF v_existing_fn.arg_sig IS DISTINCT FROM v_expected_fn.expected_args
         OR v_existing_fn.return_type IS DISTINCT FROM v_expected_fn.expected_ret THEN
        RAISE EXCEPTION 'Function signature conflict for public.%: existing function (specific_name=%, args=[%], returns=%) differs from required Razorpay signature (args=[%], returns=%). Stopped without dropping or overwriting any existing function.',
          v_expected_fn.fn_name,
          v_existing_fn.specific_name,
          v_existing_fn.arg_sig,
          v_existing_fn.return_type,
          v_expected_fn.expected_args,
          v_expected_fn.expected_ret;
      ELSE
        RAISE EXCEPTION 'Existing function public.%(%) [returns %] already exists (specific_name=%). Stopped cleanly without overwriting existing function; approve removing or updating it first.',
          v_expected_fn.fn_name,
          v_existing_fn.arg_sig,
          v_existing_fn.return_type,
          v_existing_fn.specific_name;
      END IF;
    END LOOP;
  END LOOP;

  -- C. Verify ALL existing triggers on public.profiles (especially protect_profile_privileges).
  --    Do NOT assume clickbarry.bypass_profile_guard is supported; do NOT replace automatically.
  FOR v_trig IN
    SELECT
      t.trigger_name,
      t.action_timing,
      t.event_manipulation,
      t.action_statement
    FROM information_schema.triggers t
    WHERE t.event_object_schema = 'public'
      AND t.event_object_table = 'profiles'
  LOOP
    v_fn_name := SUBSTRING(v_trig.action_statement FROM 'EXECUTE (?:FUNCTION|PROCEDURE) (?:[a-zA-Z0-9_"]+\.)?"?([a-zA-Z0-9_]+)"?\(');
    IF v_fn_name IS NOT NULL THEN
      SELECT r.routine_definition
      INTO v_routine_def
      FROM information_schema.routines r
      WHERE r.routine_schema = 'public'
        AND r.routine_name = v_fn_name
      LIMIT 1;

      IF v_routine_def IS NOT NULL THEN
        IF NOT v_profiles_has_role AND v_routine_def ~* '\y(OLD|NEW)\.role\y' THEN
          RAISE EXCEPTION 'Existing profile trigger "%" calling public.%() references column "role", which does not exist on public.profiles. Stopped without modifying protect_profile_privileges() or profiles triggers; explicit approval required.',
            v_trig.trigger_name, v_fn_name;
        END IF;

        IF NOT v_profiles_has_status AND v_routine_def ~* '\y(OLD|NEW)\.status\y' THEN
          RAISE EXCEPTION 'Existing profile trigger "%" calling public.%() references column "status", which does not exist on public.profiles. Stopped without modifying protect_profile_privileges() or profiles triggers; explicit approval required.',
            v_trig.trigger_name, v_fn_name;
        END IF;

        IF NOT v_profiles_has_ref_code AND v_routine_def ~* '\y(OLD|NEW)\.referral_code\y' THEN
          RAISE EXCEPTION 'Existing profile trigger "%" calling public.%() references missing column "referral_code" on public.profiles. Stopped without modifying existing triggers; explicit approval required.',
            v_trig.trigger_name, v_fn_name;
        END IF;

        IF NOT v_profiles_has_referred_by AND v_routine_def ~* '\y(OLD|NEW)\.referred_by\y' THEN
          RAISE EXCEPTION 'Existing profile trigger "%" calling public.%() references missing column "referred_by" on public.profiles. Stopped without modifying existing triggers; explicit approval required.',
            v_trig.trigger_name, v_fn_name;
        END IF;

        IF v_trig.action_timing = 'BEFORE'
           AND (v_routine_def ~* '\yNEW\.(seller_verified|subscription_status|membership_activated_at)\y' OR v_fn_name = 'protect_profile_privileges') THEN
          IF v_routine_def NOT ILIKE '%bypass_profile_guard%'
             AND v_routine_def NOT ILIKE '%service_role%' THEN
            RAISE EXCEPTION 'Existing profile protection trigger "%" calling public.%() resets or restricts seller membership fields without allowing clickbarry.bypass_profile_guard or service_role. Stopped without replacing protect_profile_privileges(); approval required to apply the separate profile-guard update.',
              v_trig.trigger_name, v_fn_name;
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- D. Structural validation if public.seller_membership_payments already exists
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'seller_membership_payments'
  ) THEN
    -- Primary Key on id (uuid)
    IF NOT EXISTS (
      SELECT 1
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_schema = tc.constraint_schema
       AND kcu.constraint_name = tc.constraint_name
       AND kcu.table_name = tc.table_name
      JOIN information_schema.columns col
        ON col.table_schema = kcu.table_schema
       AND col.table_name = kcu.table_name
       AND col.column_name = kcu.column_name
      WHERE tc.table_schema = 'public'
        AND tc.table_name = 'seller_membership_payments'
        AND tc.constraint_type = 'PRIMARY KEY'
        AND kcu.column_name = 'id'
        AND col.data_type = 'uuid'
        AND col.is_nullable = 'NO'
    ) THEN
      RAISE EXCEPTION 'Pre-existing table public.seller_membership_payments must have a NOT NULL PRIMARY KEY on id (uuid). Stopped safely.';
    END IF;

    -- Foreign key verification on seller_id -> public.profiles(id)
    SELECT ccu.table_schema || '.' || ccu.table_name || '(' || ccu.column_name || ')'
    INTO v_bad_fk_target
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
     AND kcu.table_name = tc.table_name
    JOIN information_schema.constraint_column_usage ccu
      ON ccu.constraint_schema = tc.constraint_schema
     AND ccu.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'seller_membership_payments'
      AND tc.constraint_type = 'FOREIGN KEY'
      AND kcu.column_name = 'seller_id'
      AND (ccu.table_schema <> 'public' OR ccu.table_name <> 'profiles' OR ccu.column_name <> 'id')
    LIMIT 1;

    IF v_bad_fk_target IS NOT NULL THEN
      RAISE EXCEPTION 'Pre-existing table public.seller_membership_payments.seller_id has incompatible foreign key target % (expected public.profiles(id)). Stopped safely.',
        v_bad_fk_target;
    END IF;

    -- Validate existing column data types
    FOR v_col IN
      SELECT c.column_name, c.data_type, c.is_nullable, c.column_default
      FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = 'seller_membership_payments'
    LOOP
      IF (v_col.column_name IN ('id', 'seller_id') AND v_col.data_type <> 'uuid')
         OR (v_col.column_name IN ('seller_email', 'seller_name', 'payment_gateway', 'razorpay_order_id', 'razorpay_payment_id', 'razorpay_signature', 'verification_source', 'currency', 'status', 'gateway_method', 'bank_rrn', 'verified_by', 'failure_reason', 'refund_id') AND v_col.data_type NOT IN ('text', 'character varying'))
         OR (v_col.column_name = 'signature_verified' AND v_col.data_type <> 'boolean')
         OR (v_col.column_name = 'amount' AND v_col.data_type NOT IN ('numeric', 'decimal'))
         OR (v_col.column_name = 'amount_paise' AND v_col.data_type NOT IN ('integer', 'bigint'))
         OR (v_col.column_name = 'raw_gateway_response' AND v_col.data_type <> 'jsonb')
         OR (v_col.column_name IN ('verified_at', 'membership_activated_at', 'refunded_at', 'created_at', 'updated_at') AND v_col.data_type <> 'timestamp with time zone') THEN
        RAISE EXCEPTION 'Pre-existing column public.seller_membership_payments.% has incompatible type "%". Stopped without altering schema.',
          v_col.column_name, v_col.data_type;
      END IF;
    END LOOP;

    -- Columns that must allow NULL during initial order creation
    SELECT string_agg(column_name, ', ' ORDER BY ordinal_position)
    INTO v_bad_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'seller_membership_payments'
      AND column_name IN (
        'seller_name', 'razorpay_payment_id', 'razorpay_signature',
        'verification_source', 'gateway_method', 'bank_rrn',
        'raw_gateway_response', 'verified_at', 'verified_by',
        'failure_reason', 'refund_id', 'membership_activated_at', 'refunded_at'
      )
      AND is_nullable = 'NO'
      AND column_default IS NULL;

    IF v_bad_nullable IS NOT NULL THEN
      RAISE EXCEPTION 'Pre-existing table public.seller_membership_payments requires nullable lifecycle column(s) [%] to allow NULL without defaults. Stopped without modifying existing columns.',
        v_bad_nullable;
    END IF;

    -- Unexpected extra NOT NULL columns without defaults (e.g. legacy txnid)
    SELECT string_agg(column_name, ', ' ORDER BY ordinal_position)
    INTO v_unexpected_nn
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'seller_membership_payments'
      AND is_nullable = 'NO'
      AND column_default IS NULL
      AND is_identity = 'NO'
      AND is_generated = 'NEVER'
      AND column_name NOT IN (
        'id', 'seller_id', 'seller_email', 'seller_name', 'payment_gateway',
        'razorpay_order_id', 'razorpay_payment_id', 'razorpay_signature',
        'signature_verified', 'verification_source', 'amount', 'amount_paise',
        'currency', 'status', 'gateway_method', 'bank_rrn', 'raw_gateway_response',
        'verified_at', 'verified_by', 'failure_reason', 'refund_id',
        'membership_activated_at', 'refunded_at', 'created_at', 'updated_at'
      );

    IF v_unexpected_nn IS NOT NULL THEN
      RAISE EXCEPTION 'Pre-existing table public.seller_membership_payments has non-Razorpay NOT NULL column(s) without default: [%]. This blocks Razorpay order creation inserts; stopped without altering existing columns (approval required).',
        v_unexpected_nn;
    END IF;

    -- Verify duplicate-free unique keys & valid seller references
    EXECUTE 'SELECT COUNT(*) FROM public.seller_membership_payments p WHERE p.seller_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = p.seller_id)'
      INTO v_orphan_count;
    IF v_orphan_count > 0 THEN
      RAISE EXCEPTION 'Pre-existing table public.seller_membership_payments contains % row(s) with missing/orphan seller_id references. Stopped safely.',
        v_orphan_count;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'seller_membership_payments' AND column_name = 'razorpay_order_id'
    ) THEN
      EXECUTE 'SELECT COUNT(*) FROM (SELECT razorpay_order_id FROM public.seller_membership_payments WHERE razorpay_order_id IS NOT NULL GROUP BY razorpay_order_id HAVING COUNT(*) > 1) d'
        INTO v_dup_count;
      IF v_dup_count > 0 THEN
        RAISE EXCEPTION 'Pre-existing table public.seller_membership_payments has % duplicate razorpay_order_id value(s); cannot enforce unique constraint cleanly. Stopped safely.',
          v_dup_count;
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'seller_membership_payments' AND column_name = 'razorpay_payment_id'
    ) THEN
      EXECUTE 'SELECT COUNT(*) FROM (SELECT razorpay_payment_id FROM public.seller_membership_payments WHERE razorpay_payment_id IS NOT NULL GROUP BY razorpay_payment_id HAVING COUNT(*) > 1) d'
        INTO v_dup_count;
      IF v_dup_count > 0 THEN
        RAISE EXCEPTION 'Pre-existing table public.seller_membership_payments has % duplicate razorpay_payment_id value(s); cannot enforce unique constraint cleanly. Stopped safely.',
          v_dup_count;
      END IF;
    END IF;
  END IF;

  -- E. Structural validation if public.razorpay_transactions already exists
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'razorpay_transactions'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_schema = tc.constraint_schema
       AND kcu.constraint_name = tc.constraint_name
       AND kcu.table_name = tc.table_name
      JOIN information_schema.columns col
        ON col.table_schema = kcu.table_schema
       AND col.table_name = kcu.table_name
       AND col.column_name = kcu.column_name
      WHERE tc.table_schema = 'public'
        AND tc.table_name = 'razorpay_transactions'
        AND tc.constraint_type = 'PRIMARY KEY'
        AND kcu.column_name = 'id'
        AND col.data_type = 'uuid'
        AND col.is_nullable = 'NO'
    ) THEN
      RAISE EXCEPTION 'Pre-existing table public.razorpay_transactions must have a NOT NULL PRIMARY KEY on id (uuid). Stopped safely.';
    END IF;

    SELECT ccu.table_schema || '.' || ccu.table_name || '(' || ccu.column_name || ')'
    INTO v_bad_fk_target
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
     AND kcu.table_name = tc.table_name
    JOIN information_schema.constraint_column_usage ccu
      ON ccu.constraint_schema = tc.constraint_schema
     AND ccu.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'razorpay_transactions'
      AND tc.constraint_type = 'FOREIGN KEY'
      AND (
        (kcu.column_name = 'seller_id' AND (ccu.table_schema <> 'public' OR ccu.table_name <> 'profiles' OR ccu.column_name <> 'id'))
        OR (kcu.column_name = 'membership_payment_id' AND (ccu.table_schema <> 'public' OR ccu.table_name <> 'seller_membership_payments' OR ccu.column_name <> 'id'))
      )
    LIMIT 1;

    IF v_bad_fk_target IS NOT NULL THEN
      RAISE EXCEPTION 'Pre-existing table public.razorpay_transactions has incompatible foreign key target %. Stopped safely.',
        v_bad_fk_target;
    END IF;

    FOR v_col IN
      SELECT c.column_name, c.data_type
      FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = 'razorpay_transactions'
    LOOP
      IF (v_col.column_name IN ('id', 'membership_payment_id', 'seller_id') AND v_col.data_type <> 'uuid')
         OR (v_col.column_name IN ('razorpay_order_id', 'razorpay_payment_id', 'razorpay_refund_id', 'razorpay_event_id', 'event_type', 'status', 'currency', 'verification_source') AND v_col.data_type NOT IN ('text', 'character varying'))
         OR (v_col.column_name = 'signature_verified' AND v_col.data_type <> 'boolean')
         OR (v_col.column_name = 'amount' AND v_col.data_type NOT IN ('numeric', 'decimal'))
         OR (v_col.column_name = 'amount_paise' AND v_col.data_type NOT IN ('integer', 'bigint'))
         OR (v_col.column_name = 'raw_payload' AND v_col.data_type <> 'jsonb')
         OR (v_col.column_name = 'created_at' AND v_col.data_type <> 'timestamp with time zone') THEN
        RAISE EXCEPTION 'Pre-existing column public.razorpay_transactions.% has incompatible type "%". Stopped without altering schema.',
          v_col.column_name, v_col.data_type;
      END IF;
    END LOOP;

    SELECT string_agg(column_name, ', ' ORDER BY ordinal_position)
    INTO v_bad_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'razorpay_transactions'
      AND column_name IN ('membership_payment_id', 'razorpay_payment_id', 'razorpay_refund_id', 'razorpay_event_id', 'verification_source')
      AND is_nullable = 'NO'
      AND column_default IS NULL;

    IF v_bad_nullable IS NOT NULL THEN
      RAISE EXCEPTION 'Pre-existing table public.razorpay_transactions requires column(s) [%] to be nullable for order_created / checkout verification audit rows. Stopped safely.',
        v_bad_nullable;
    END IF;

    SELECT string_agg(column_name, ', ' ORDER BY ordinal_position)
    INTO v_unexpected_nn
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'razorpay_transactions'
      AND is_nullable = 'NO'
      AND column_default IS NULL
      AND is_identity = 'NO'
      AND is_generated = 'NEVER'
      AND column_name NOT IN (
        'id', 'membership_payment_id', 'seller_id', 'razorpay_order_id',
        'razorpay_payment_id', 'razorpay_refund_id', 'razorpay_event_id',
        'event_type', 'status', 'amount', 'amount_paise', 'currency',
        'signature_verified', 'verification_source', 'raw_payload', 'created_at'
      );

    IF v_unexpected_nn IS NOT NULL THEN
      RAISE EXCEPTION 'Pre-existing table public.razorpay_transactions has unexpected NOT NULL column(s) without default: [%]. Stopped safely.',
        v_unexpected_nn;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'razorpay_transactions' AND column_name = 'razorpay_event_id'
    ) THEN
      EXECUTE 'SELECT COUNT(*) FROM (SELECT razorpay_event_id FROM public.razorpay_transactions WHERE razorpay_event_id IS NOT NULL GROUP BY razorpay_event_id HAVING COUNT(*) > 1) d'
        INTO v_dup_count;
      IF v_dup_count > 0 THEN
        RAISE EXCEPTION 'Pre-existing table public.razorpay_transactions has % duplicate razorpay_event_id value(s). Stopped safely.',
          v_dup_count;
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'razorpay_transactions' AND column_name = 'razorpay_payment_id'
    ) AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'razorpay_transactions' AND column_name = 'event_type'
    ) THEN
      EXECUTE 'SELECT COUNT(*) FROM (SELECT razorpay_payment_id, event_type FROM public.razorpay_transactions WHERE razorpay_payment_id IS NOT NULL GROUP BY razorpay_payment_id, event_type HAVING COUNT(*) > 1) d'
        INTO v_dup_count;
      IF v_dup_count > 0 THEN
        RAISE EXCEPTION 'Pre-existing table public.razorpay_transactions has % duplicate (razorpay_payment_id, event_type) pair(s). Stopped safely.',
          v_dup_count;
      END IF;
    END IF;
  END IF;

  -- F. Structural validation if public.razorpay_webhook_events already exists
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'razorpay_webhook_events'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_schema = tc.constraint_schema
       AND kcu.constraint_name = tc.constraint_name
       AND kcu.table_name = tc.table_name
      JOIN information_schema.columns col
        ON col.table_schema = kcu.table_schema
       AND col.table_name = kcu.table_name
       AND col.column_name = kcu.column_name
      WHERE tc.table_schema = 'public'
        AND tc.table_name = 'razorpay_webhook_events'
        AND tc.constraint_type = 'PRIMARY KEY'
        AND kcu.column_name = 'id'
        AND col.data_type = 'uuid'
        AND col.is_nullable = 'NO'
    ) THEN
      RAISE EXCEPTION 'Pre-existing table public.razorpay_webhook_events must have a NOT NULL PRIMARY KEY on id (uuid). Stopped safely.';
    END IF;

    FOR v_col IN
      SELECT c.column_name, c.data_type
      FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = 'razorpay_webhook_events'
    LOOP
      IF (v_col.column_name = 'id' AND v_col.data_type <> 'uuid')
         OR (v_col.column_name IN ('razorpay_event_id', 'event_name', 'razorpay_order_id', 'razorpay_payment_id', 'processing_status') AND v_col.data_type NOT IN ('text', 'character varying'))
         OR (v_col.column_name = 'attempt_count' AND v_col.data_type NOT IN ('integer', 'bigint'))
         OR (v_col.column_name IN ('claimed_at', 'lease_expires_at', 'processed_at') AND v_col.data_type <> 'timestamp with time zone') THEN
        RAISE EXCEPTION 'Pre-existing column public.razorpay_webhook_events.% has incompatible type "%". Stopped without altering schema.',
          v_col.column_name, v_col.data_type;
      END IF;
    END LOOP;

    SELECT string_agg(column_name, ', ' ORDER BY ordinal_position)
    INTO v_bad_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'razorpay_webhook_events'
      AND column_name IN ('razorpay_order_id', 'razorpay_payment_id', 'processed_at')
      AND is_nullable = 'NO'
      AND column_default IS NULL;

    IF v_bad_nullable IS NOT NULL THEN
      RAISE EXCEPTION 'Pre-existing table public.razorpay_webhook_events requires column(s) [%] to be nullable. Stopped safely.',
        v_bad_nullable;
    END IF;

    SELECT string_agg(column_name, ', ' ORDER BY ordinal_position)
    INTO v_unexpected_nn
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'razorpay_webhook_events'
      AND is_nullable = 'NO'
      AND column_default IS NULL
      AND is_identity = 'NO'
      AND is_generated = 'NEVER'
      AND column_name NOT IN (
        'id', 'razorpay_event_id', 'event_name', 'razorpay_order_id',
        'razorpay_payment_id', 'processing_status', 'claimed_at',
        'lease_expires_at', 'attempt_count', 'processed_at'
      );

    IF v_unexpected_nn IS NOT NULL THEN
      RAISE EXCEPTION 'Pre-existing table public.razorpay_webhook_events has unexpected NOT NULL column(s) without default: [%]. Stopped safely.',
        v_unexpected_nn;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'razorpay_webhook_events' AND column_name = 'razorpay_event_id'
    ) THEN
      EXECUTE 'SELECT COUNT(*) FROM (SELECT razorpay_event_id FROM public.razorpay_webhook_events GROUP BY razorpay_event_id HAVING COUNT(*) > 1) d'
        INTO v_dup_count;
      IF v_dup_count > 0 THEN
        RAISE EXCEPTION 'Pre-existing table public.razorpay_webhook_events has % duplicate razorpay_event_id value(s). Stopped safely.',
          v_dup_count;
      END IF;
    END IF;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 1. PUBLIC.PROFILES (Add ONLY missing membership columns; preserve all existing)
-- ------------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS seller_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS subscription_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS subscription_price NUMERIC DEFAULT 999,
  ADD COLUMN IF NOT EXISTS membership_activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Inspect existing subscription_status CHECK constraints via information_schema.
-- NEVER drops an existing constraint; stops and reports if a conflicting constraint exists.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_valid_sub_check BOOLEAN := false;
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
    IF v_con.conname = 'profiles_subscription_status_check'
       OR (
         v_def ~* '\ysubscription_status\y'
         AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)'
       ) THEN
      IF v_def ILIKE '%none%'
         AND v_def ILIKE '%active%'
         AND v_def ILIKE '%pending%'
         AND v_def ILIKE '%failed%'
         AND v_def ILIKE '%refunded%' THEN
        v_has_valid_sub_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.profiles: existing constraint "%" (%) does not allow all required Razorpay subscription_status values (none, active, pending, failed, refunded). Stopped without dropping any constraint; approval required to alter it.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_valid_sub_check AND NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'profiles'
      AND constraint_name = 'profiles_subscription_status_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_subscription_status_check
      CHECK (subscription_status IN ('none', 'active', 'pending', 'failed', 'refunded', 'expired')) NOT VALID;

    BEGIN
      ALTER TABLE public.profiles VALIDATE CONSTRAINT profiles_subscription_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Existing profile subscription_status rows preserved; constraint enforced on new/updated rows.';
    END;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. PUBLIC.SELLER_MEMBERSHIP_PAYMENTS
-- ------------------------------------------------------------------------------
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
  amount NUMERIC(10,2) NOT NULL DEFAULT 999.00,
  amount_paise INTEGER NOT NULL DEFAULT 99900,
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

-- Ensure seller_id FK exists even if column was added prior without FK
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
     AND kcu.table_name = tc.table_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'seller_membership_payments'
      AND tc.constraint_type = 'FOREIGN KEY'
      AND kcu.column_name = 'seller_id'
  ) THEN
    ALTER TABLE public.seller_membership_payments
      ADD CONSTRAINT fk_seller_membership_payments_seller_id
      FOREIGN KEY (seller_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
  END IF;
END $$;

-- Inspect all CHECK constraints on seller_membership_payments via information_schema.
-- NEVER drops existing constraints; stops cleanly if any existing constraint conflicts.
DO $$
DECLARE
  v_con RECORD;
  v_def TEXT;
  v_has_amount_check BOOLEAN := false;
  v_has_paise_check BOOLEAN := false;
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
      AND tc.table_name = 'seller_membership_payments'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');

    IF v_con.conname = 'seller_membership_payments_amount_check'
       OR (v_def ~* '\yamount\y' AND v_def !~* '\yamount_paise\y' AND v_def !~* '\ystatus\y') THEN
      IF v_def ~* '\yamount\y\s*=\s*\(?999(\.0+)?(::numeric)?\)?(\s|$|\))' THEN
        v_has_amount_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.seller_membership_payments: existing constraint "%" (%) conflicts with amount = 999.00. Stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_con.conname = 'seller_membership_payments_amount_paise_check'
       OR (v_def ~* '\yamount_paise\y' AND v_def !~* '\ystatus\y') THEN
      IF v_def ~* '\yamount_paise\y\s*=\s*\(?99900(::integer)?\)?(\s|$|\))' THEN
        v_has_paise_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.seller_membership_payments: existing constraint "%" (%) conflicts with amount_paise = 99900. Stopped without dropping any constraint.',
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
        RAISE EXCEPTION 'Constraint conflict on public.seller_membership_payments: existing constraint "%" (%) does not allow all required Razorpay status values (created, pending, authorized, captured, failed, cancelled, refunded). Stopped without dropping any constraint; approval required to alter it.',
          v_con.conname, v_def;
      END IF;
    END IF;

    IF v_def ~* '\ypayment_gateway\y' AND v_def NOT ILIKE '%razorpay%' THEN
      RAISE EXCEPTION 'Constraint conflict on public.seller_membership_payments: existing constraint "%" (%) does not allow payment_gateway = ''razorpay''. Stopped safely.',
        v_con.conname, v_def;
    END IF;

    IF v_def ~* '\ycurrency\y' AND v_def NOT ILIKE '%INR%' THEN
      RAISE EXCEPTION 'Constraint conflict on public.seller_membership_payments: existing constraint "%" (%) does not allow currency = ''INR''. Stopped safely.',
        v_con.conname, v_def;
    END IF;
  END LOOP;

  IF NOT v_has_amount_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'seller_membership_payments' AND constraint_name = 'seller_membership_payments_amount_check'
  ) THEN
    ALTER TABLE public.seller_membership_payments
      ADD CONSTRAINT seller_membership_payments_amount_check
      CHECK (amount = 999.00) NOT VALID;
    BEGIN
      ALTER TABLE public.seller_membership_payments VALIDATE CONSTRAINT seller_membership_payments_amount_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical seller_membership_payments amount rows preserved; ₹999.00 enforced on future rows.';
    END;
  END IF;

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
      CHECK (status IN ('created', 'pending', 'authorized', 'captured', 'success', 'failed', 'cancelled', 'refunded')) NOT VALID;
    BEGIN
      ALTER TABLE public.seller_membership_payments VALIDATE CONSTRAINT seller_membership_payments_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical seller_membership_payments status rows preserved; Razorpay statuses enforced on future rows.';
    END;
  END IF;
END $$;

-- Unique constraints & indexes for Razorpay Order ID and Payment ID
DO $$
DECLARE
  v_dup_seller_captures BIGINT := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
     AND kcu.table_name = tc.table_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'seller_membership_payments'
      AND tc.constraint_type = 'UNIQUE'
      AND kcu.column_name = 'razorpay_order_id'
      AND (
        SELECT COUNT(*)
        FROM information_schema.key_column_usage k2
        WHERE k2.constraint_schema = tc.constraint_schema
          AND k2.constraint_name = tc.constraint_name
          AND k2.table_name = tc.table_name
      ) = 1
  ) THEN
    ALTER TABLE public.seller_membership_payments
      ADD CONSTRAINT uq_seller_membership_payments_razorpay_order_id UNIQUE (razorpay_order_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
     AND kcu.table_name = tc.table_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'seller_membership_payments'
      AND tc.constraint_type = 'UNIQUE'
      AND kcu.column_name = 'razorpay_payment_id'
      AND (
        SELECT COUNT(*)
        FROM information_schema.key_column_usage k2
        WHERE k2.constraint_schema = tc.constraint_schema
          AND k2.constraint_name = tc.constraint_name
          AND k2.table_name = tc.table_name
      ) = 1
  ) THEN
    ALTER TABLE public.seller_membership_payments
      ADD CONSTRAINT uq_seller_membership_payments_razorpay_payment_id UNIQUE (razorpay_payment_id);
  END IF;

  SELECT COUNT(*) INTO v_dup_seller_captures
  FROM (
    SELECT seller_id
    FROM public.seller_membership_payments
    WHERE status = 'captured' AND signature_verified = true
    GROUP BY seller_id
    HAVING COUNT(*) > 1
  ) dup;

  IF v_dup_seller_captures > 0 THEN
    RAISE EXCEPTION 'Data conflict: public.seller_membership_payments has % seller(s) with multiple verified captured payments. Stopped without dropping data; resolve duplicates before enforcing single lifetime pass index.',
      v_dup_seller_captures;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_seller_payments_seller
  ON public.seller_membership_payments (seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_seller_payments_status
  ON public.seller_membership_payments (status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_seller_payments_one_captured_per_seller
  ON public.seller_membership_payments (seller_id)
  WHERE status = 'captured' AND signature_verified = true;

-- ------------------------------------------------------------------------------
-- 3. PUBLIC.RAZORPAY_TRANSACTIONS (Immutable Audit & Transaction Log)
-- ------------------------------------------------------------------------------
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
  ADD COLUMN IF NOT EXISTS membership_payment_id UUID REFERENCES public.seller_membership_payments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT,
  ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT,
  ADD COLUMN IF NOT EXISTS razorpay_refund_id TEXT,
  ADD COLUMN IF NOT EXISTS razorpay_event_id TEXT,
  ADD COLUMN IF NOT EXISTS event_type TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT,
  ADD COLUMN IF NOT EXISTS amount NUMERIC(10,2) DEFAULT 999.00,
  ADD COLUMN IF NOT EXISTS amount_paise INTEGER NOT NULL DEFAULT 99900,
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS signature_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS verification_source TEXT,
  ADD COLUMN IF NOT EXISTS raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Ensure event_type & numeric CHECK constraints exist safely if pre-existing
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
      AND tc.table_name = 'razorpay_transactions'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');
    IF v_con.conname = 'razorpay_transactions_event_type_check'
       OR (v_def ~* '\yevent_type\y' AND v_def ~* '(=|\yIN\y|\yANY\y|\yARRAY\y)') THEN
      IF v_def ILIKE '%order_created%'
         AND v_def ILIKE '%payment_authorized%'
         AND v_def ILIKE '%payment_captured%'
         AND v_def ILIKE '%payment_failed%'
         AND v_def ILIKE '%payment_refunded%'
         AND v_def ILIKE '%webhook_verified%' THEN
        v_has_event_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.razorpay_transactions: existing constraint "%" (%) does not allow all required Razorpay event_type values. Stopped without dropping any constraint.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_event_check AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'razorpay_transactions' AND constraint_name = 'razorpay_transactions_event_type_check'
  ) THEN
    ALTER TABLE public.razorpay_transactions
      ADD CONSTRAINT razorpay_transactions_event_type_check
      CHECK (event_type IN (
        'order_created',
        'payment_authorized',
        'payment_captured',
        'payment_failed',
        'payment_refunded',
        'webhook_verified'
      )) NOT VALID;
    BEGIN
      ALTER TABLE public.razorpay_transactions VALIDATE CONSTRAINT razorpay_transactions_event_type_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical razorpay_transactions rows preserved; event_type enforced on future rows.';
    END;
  END IF;
END $$;

-- Unique constraint for webhook event IDs (prevents duplicate webhook audit rows)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
     AND kcu.table_name = tc.table_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'razorpay_transactions'
      AND tc.constraint_type = 'UNIQUE'
      AND kcu.column_name = 'razorpay_event_id'
      AND (
        SELECT COUNT(*)
        FROM information_schema.key_column_usage k2
        WHERE k2.constraint_schema = tc.constraint_schema
          AND k2.constraint_name = tc.constraint_name
          AND k2.table_name = tc.table_name
      ) = 1
  ) THEN
    ALTER TABLE public.razorpay_transactions
      ADD CONSTRAINT uq_razorpay_transactions_razorpay_event_id UNIQUE (razorpay_event_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_rzp_tx_seller
  ON public.razorpay_transactions (seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rzp_tx_order
  ON public.razorpay_transactions (razorpay_order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rzp_tx_unique_payment_event
  ON public.razorpay_transactions (razorpay_payment_id, event_type)
  WHERE razorpay_payment_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 4. PUBLIC.RAZORPAY_WEBHOOK_EVENTS (Atomic Claim + Lease Recovery Ledger)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.razorpay_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  razorpay_event_id TEXT NOT NULL,
  event_name TEXT NOT NULL,
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  processing_status TEXT NOT NULL DEFAULT 'processing'
    CHECK (processing_status IN ('processing', 'processed', 'ignored')),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '2 minutes'),
  attempt_count INTEGER NOT NULL DEFAULT 1,
  processed_at TIMESTAMPTZ,
  CONSTRAINT uq_razorpay_webhook_events_event_id UNIQUE (razorpay_event_id)
);

ALTER TABLE public.razorpay_webhook_events
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '2 minutes'),
  ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ;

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
      AND tc.table_name = 'razorpay_webhook_events'
      AND tc.constraint_type = 'CHECK'
      AND tc.constraint_name !~ '_not_null$'
      AND cc.check_clause !~* '^\s*\(?[a-zA-Z0-9_"]+\s+IS\s+NOT\s+NULL\)?\s*$'
  LOOP
    v_def := COALESCE(v_con.def, '');
    IF v_def ~* '\yprocessing_status\y' THEN
      IF v_def ILIKE '%processing%' AND v_def ILIKE '%processed%' AND v_def ILIKE '%ignored%' THEN
        v_has_status_check := true;
      ELSE
        RAISE EXCEPTION 'Constraint conflict on public.razorpay_webhook_events: existing constraint "%" (%) does not allow processing, processed, ignored. Stopped safely.',
          v_con.conname, v_def;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_status_check THEN
    ALTER TABLE public.razorpay_webhook_events
      ADD CONSTRAINT razorpay_webhook_events_processing_status_check
      CHECK (processing_status IN ('processing', 'processed', 'ignored')) NOT VALID;
    BEGIN
      ALTER TABLE public.razorpay_webhook_events VALIDATE CONSTRAINT razorpay_webhook_events_processing_status_check;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Historical razorpay_webhook_events rows preserved; processing_status enforced on new rows.';
    END;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
     AND kcu.table_name = tc.table_name
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'razorpay_webhook_events'
      AND tc.constraint_type = 'UNIQUE'
      AND kcu.column_name = 'razorpay_event_id'
      AND (
        SELECT COUNT(*)
        FROM information_schema.key_column_usage k2
        WHERE k2.constraint_schema = tc.constraint_schema
          AND k2.constraint_name = tc.constraint_name
          AND k2.table_name = tc.table_name
      ) = 1
  ) THEN
    ALTER TABLE public.razorpay_webhook_events
      ADD CONSTRAINT uq_razorpay_webhook_events_event_id UNIQUE (razorpay_event_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_rzp_webhook_events_order
  ON public.razorpay_webhook_events (razorpay_order_id);
CREATE INDEX IF NOT EXISTS idx_rzp_webhook_events_status_lease
  ON public.razorpay_webhook_events (processing_status, lease_expires_at);

CREATE FUNCTION public.claim_razorpay_webhook_event(
  p_event_id TEXT,
  p_event_name TEXT,
  p_order_id TEXT DEFAULT NULL,
  p_payment_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event_id TEXT;
  v_event_name TEXT;
  v_order_id TEXT;
  v_payment_id TEXT;
  v_claimed_id UUID;
  v_attempt_count INTEGER := 1;
  v_existing_status TEXT;
BEGIN
  IF NOT (
    session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NULL
      AND (current_user = 'service_role' OR COALESCE(auth.role(), '') = 'service_role')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: service_role required');
  END IF;

  v_event_id := NULLIF(TRIM(COALESCE(p_event_id, '')), '');
  IF v_event_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Missing razorpay_event_id');
  END IF;

  v_event_name := COALESCE(NULLIF(TRIM(COALESCE(p_event_name, '')), ''), 'unknown');
  v_order_id := NULLIF(TRIM(COALESCE(p_order_id, '')), '');
  v_payment_id := NULLIF(TRIM(COALESCE(p_payment_id, '')), '');

  -- 1. Try fresh atomic insert with a 2-minute execution lease
  INSERT INTO public.razorpay_webhook_events (
    razorpay_event_id,
    event_name,
    razorpay_order_id,
    razorpay_payment_id,
    processing_status,
    claimed_at,
    lease_expires_at,
    attempt_count
  ) VALUES (
    v_event_id,
    v_event_name,
    v_order_id,
    v_payment_id,
    'processing',
    NOW(),
    NOW() + INTERVAL '2 minutes',
    1
  )
  ON CONFLICT (razorpay_event_id) DO NOTHING
  RETURNING id, attempt_count INTO v_claimed_id, v_attempt_count;

  IF v_claimed_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'claimed', true,
      'duplicate_event', false,
      'reclaimed_stale_lease', false,
      'attempt_count', v_attempt_count,
      'webhook_event_row_id', v_claimed_id,
      'razorpay_event_id', v_event_id
    );
  END IF;

  -- 2. Reclaim ONLY if previous worker crashed/timed out while still in `processing`
  --    after the 2-minute lease expired. Only one concurrent retry wins row lock.
  UPDATE public.razorpay_webhook_events
  SET claimed_at = NOW(),
      lease_expires_at = NOW() + INTERVAL '2 minutes',
      attempt_count = attempt_count + 1,
      event_name = v_event_name,
      razorpay_order_id = COALESCE(v_order_id, razorpay_order_id),
      razorpay_payment_id = COALESCE(v_payment_id, razorpay_payment_id)
  WHERE razorpay_event_id = v_event_id
    AND processing_status = 'processing'
    AND lease_expires_at < NOW()
  RETURNING id, attempt_count INTO v_claimed_id, v_attempt_count;

  IF v_claimed_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'claimed', true,
      'duplicate_event', false,
      'reclaimed_stale_lease', true,
      'attempt_count', v_attempt_count,
      'webhook_event_row_id', v_claimed_id,
      'razorpay_event_id', v_event_id
    );
  END IF;

  SELECT processing_status
  INTO v_existing_status
  FROM public.razorpay_webhook_events
  WHERE razorpay_event_id = v_event_id;

  RETURN jsonb_build_object(
    'success', true,
    'claimed', false,
    'duplicate_event', true,
    'processing_status', v_existing_status,
    'razorpay_event_id', v_event_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_razorpay_webhook_event(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_razorpay_webhook_event(TEXT, TEXT, TEXT, TEXT) TO service_role;

CREATE FUNCTION public.finalize_razorpay_webhook_event(
  p_event_id TEXT,
  p_status TEXT DEFAULT 'processed'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event_id TEXT;
  v_status TEXT;
  v_affected INTEGER := 0;
BEGIN
  IF NOT (
    session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NULL
      AND (current_user = 'service_role' OR COALESCE(auth.role(), '') = 'service_role')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: service_role required');
  END IF;

  v_event_id := NULLIF(TRIM(COALESCE(p_event_id, '')), '');
  v_status := LOWER(TRIM(COALESCE(p_status, 'processed')));

  IF v_event_id IS NULL THEN
    RETURN jsonb_build_object('success', true);
  END IF;

  IF v_status = 'release' THEN
    DELETE FROM public.razorpay_webhook_events
    WHERE razorpay_event_id = v_event_id
      AND processing_status = 'processing';
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN jsonb_build_object('success', true, 'released', (v_affected > 0));
  END IF;

  IF v_status NOT IN ('processed', 'ignored') THEN
    v_status := 'processed';
  END IF;

  UPDATE public.razorpay_webhook_events
  SET processing_status = v_status,
      processed_at = NOW(),
      lease_expires_at = NOW()
  WHERE razorpay_event_id = v_event_id
    AND processing_status = 'processing';
  GET DIAGNOSTICS v_affected = ROW_COUNT;

  RETURN jsonb_build_object('success', true, 'status', v_status, 'updated', (v_affected > 0));
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_razorpay_webhook_event(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_razorpay_webhook_event(TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- 5. PROTECTION TRIGGERS (Strict NULL-Safe Guards & Behavior-Audited Sync)
-- ------------------------------------------------------------------------------
CREATE FUNCTION public.protect_seller_membership_payment()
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
  v_is_server := (
    session_user IN ('postgres', 'supabase_admin')
    OR current_user = 'service_role'
    OR COALESCE(auth.role(), '') = 'service_role'
    OR v_bypass = 'on'
  );

  IF NOT v_is_server THEN
    RAISE EXCEPTION 'Unauthorized modification of seller membership payment record (server service_role required).';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'refunded' AND NEW.status IS DISTINCT FROM 'refunded' THEN
      RAISE EXCEPTION 'Refunded membership payment record cannot transition to %.', NEW.status;
    END IF;
    IF OLD.status = 'captured' AND COALESCE(OLD.signature_verified, false) = true AND (NEW.status IS NULL OR NEW.status NOT IN ('captured', 'refunded')) THEN
      RAISE EXCEPTION 'Verified captured membership payment cannot downgrade to %.', NEW.status;
    END IF;
  END IF;

  IF COALESCE(NEW.signature_verified, false) = true
     OR NEW.status IN ('authorized', 'captured', 'refunded') THEN
    IF NEW.payment_gateway IS NULL
       OR NEW.payment_gateway <> 'razorpay'
       OR NULLIF(TRIM(COALESCE(NEW.razorpay_order_id, '')), '') IS NULL
       OR NULLIF(TRIM(COALESCE(NEW.razorpay_payment_id, '')), '') IS NULL
       OR NULLIF(TRIM(COALESCE(NEW.razorpay_signature, '')), '') IS NULL
       OR NEW.signature_verified IS DISTINCT FROM true
       OR NEW.verification_source IS NULL
       OR NEW.verification_source NOT IN ('edge_hmac_checkout', 'edge_hmac_webhook')
       OR NEW.amount IS NULL
       OR NEW.amount IS DISTINCT FROM 999.00
       OR NEW.amount_paise IS NULL
       OR NEW.amount_paise IS DISTINCT FROM 99900
       OR NEW.currency IS NULL
       OR UPPER(TRIM(NEW.currency)) <> 'INR' THEN
      RAISE EXCEPTION 'Razorpay membership payment requires verified Edge HMAC proof, order_id, payment_id, and 99900 paise (₹999.00 INR).';
    END IF;
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_seller_membership_payment() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_existing_trig TEXT;
BEGIN
  SELECT t.action_statement
  INTO v_existing_trig
  FROM information_schema.triggers t
  WHERE t.event_object_schema = 'public'
    AND t.event_object_table = 'seller_membership_payments'
    AND t.trigger_name = 'trg_protect_seller_membership_payment'
  LIMIT 1;

  IF v_existing_trig IS NOT NULL THEN
    RAISE EXCEPTION 'Existing trigger trg_protect_seller_membership_payment already exists (%). Stopped without silently overwriting or duplicating triggers.',
      v_existing_trig;
  END IF;

  CREATE TRIGGER trg_protect_seller_membership_payment
    BEFORE INSERT OR UPDATE ON public.seller_membership_payments
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_seller_membership_payment();
END $$;

-- Keep razorpay_transactions strictly append-only (no UPDATE or DELETE)
CREATE FUNCTION public.prevent_razorpay_tx_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Razorpay transaction ledger records are immutable and cannot be modified or deleted.';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_razorpay_tx_tampering() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_existing_trig TEXT;
BEGIN
  SELECT t.action_statement
  INTO v_existing_trig
  FROM information_schema.triggers t
  WHERE t.event_object_schema = 'public'
    AND t.event_object_table = 'razorpay_transactions'
    AND t.trigger_name = 'trg_prevent_razorpay_tx_tampering'
  LIMIT 1;

  IF v_existing_trig IS NOT NULL THEN
    RAISE EXCEPTION 'Existing trigger trg_prevent_razorpay_tx_tampering already exists (%). Stopped safely.',
      v_existing_trig;
  END IF;

  CREATE TRIGGER trg_prevent_razorpay_tx_tampering
    BEFORE UPDATE OR DELETE ON public.razorpay_transactions
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_razorpay_tx_tampering();
END $$;

-- Sync Seller profile on verified Razorpay capture or refund transition without duplicate side effects.
-- Compatible with public.profiles tables both with and without `role` / `status` columns.
CREATE FUNCTION public.trg_fn_razorpay_membership_sync()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_capture_transition BOOLEAN := false;
  v_is_refund_transition BOOLEAN := false;
BEGIN
  v_is_capture_transition := (
    NEW.payment_gateway = 'razorpay'
    AND NEW.status = 'captured'
    AND NEW.signature_verified IS TRUE
    AND NEW.verification_source IN ('edge_hmac_checkout', 'edge_hmac_webhook')
    AND NULLIF(TRIM(COALESCE(NEW.razorpay_order_id, '')), '') IS NOT NULL
    AND NULLIF(TRIM(COALESCE(NEW.razorpay_payment_id, '')), '') IS NOT NULL
    AND NEW.amount = 999.00
    AND NEW.amount_paise = 99900
    AND UPPER(TRIM(COALESCE(NEW.currency, ''))) = 'INR'
    AND (
      TG_OP = 'INSERT'
      OR OLD.status IS DISTINCT FROM 'captured'
      OR OLD.signature_verified IS DISTINCT FROM true
    )
  );

  v_is_refund_transition := (
    NEW.status = 'refunded'
    AND (
      TG_OP = 'INSERT'
      OR OLD.status IS DISTINCT FROM 'refunded'
    )
  );

  IF v_is_capture_transition THEN
    PERFORM set_config('clickbarry.bypass_profile_guard', 'on', true);
    UPDATE public.profiles p
    SET subscription_status = 'active',
        seller_verified = true,
        subscription_price = 999.00,
        membership_activated_at = COALESCE(p.membership_activated_at, NOW()),
        updated_at = NOW()
    WHERE p.id = NEW.seller_id
      AND (
        NOT (to_jsonb(p) ? 'role')
        OR NULLIF(TRIM(COALESCE(to_jsonb(p) ->> 'role', '')), '') IS NULL
        OR LOWER(TRIM(to_jsonb(p) ->> 'role')) = 'seller'
      )
      AND (
        NOT (to_jsonb(p) ? 'status')
        OR COALESCE(LOWER(TRIM(to_jsonb(p) ->> 'status')), 'active') = 'active'
      )
      AND (p.subscription_status IS DISTINCT FROM 'active' OR COALESCE(p.seller_verified, false) = false);
    PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);

  ELSIF v_is_refund_transition THEN
    PERFORM set_config('clickbarry.bypass_profile_guard', 'on', true);
    UPDATE public.profiles p
    SET subscription_status = 'refunded',
        seller_verified = false,
        updated_at = NOW()
    WHERE p.id = NEW.seller_id
      AND (p.subscription_status IS DISTINCT FROM 'refunded' OR COALESCE(p.seller_verified, false) = true);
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

    IF COALESCE(current_setting('clickbarry.referral_bonus_reversed', true), '') <> 'on'
       AND EXISTS (
         SELECT 1 FROM information_schema.routines
         WHERE routine_schema = 'public' AND routine_name = 'reverse_seller_referral_bonus'
       ) THEN
      PERFORM set_config('clickbarry.referral_bonus_reversed', 'on', true);
      BEGIN
        EXECUTE 'SELECT public.reverse_seller_referral_bonus($1, $2)'
          USING NEW.seller_id, 'Razorpay ₹999 membership payment status: ' || NEW.status;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Optional referral reversal skipped: %', SQLERRM;
      END;
    END IF;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('clickbarry.bypass_profile_guard', 'off', true);
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_razorpay_membership_sync() FROM PUBLIC, anon, authenticated;

-- Inspect ALL existing AFTER triggers on public.seller_membership_payments by actual definition.
-- Never skip blindly by trigger name; stop cleanly if an existing trigger is incompatible or risks duplicates.
DO $$
DECLARE
  v_trig RECORD;
  v_fn_name TEXT;
  v_routine_def TEXT;
  v_profiles_has_role BOOLEAN := false;
  v_profiles_has_status BOOLEAN := false;
  v_validated_sync_trig_count INTEGER := 0;
  v_handles_capture BOOLEAN := false;
  v_handles_refund BOOLEAN := false;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'role'
  ) INTO v_profiles_has_role;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'status'
  ) INTO v_profiles_has_status;

  FOR v_trig IN
    SELECT DISTINCT
      t.trigger_name,
      t.action_timing,
      t.action_statement
    FROM information_schema.triggers t
    WHERE t.event_object_schema = 'public'
      AND t.event_object_table = 'seller_membership_payments'
      AND t.action_timing = 'AFTER'
  LOOP
    IF v_trig.trigger_name = 'trg_razorpay_membership_sync' THEN
      RAISE EXCEPTION 'Trigger trg_razorpay_membership_sync already exists on public.seller_membership_payments (%). Stopped without silently overwriting or skipping.',
        v_trig.action_statement;
    END IF;

    v_fn_name := SUBSTRING(v_trig.action_statement FROM 'EXECUTE (?:FUNCTION|PROCEDURE) (?:[a-zA-Z0-9_"]+\.)?"?([a-zA-Z0-9_]+)"?\(');
    IF v_fn_name IS NULL THEN
      RAISE EXCEPTION 'Could not inspect routine for existing AFTER trigger "%" on public.seller_membership_payments (%). Stopped safely.',
        v_trig.trigger_name, v_trig.action_statement;
    END IF;

    SELECT r.routine_definition
    INTO v_routine_def
    FROM information_schema.routines r
    WHERE r.routine_schema = 'public'
      AND r.routine_name = v_fn_name
    LIMIT 1;

    IF v_routine_def IS NULL THEN
      RAISE EXCEPTION 'Could not read routine body for existing AFTER trigger "%" (public.%()). Stopped safely.',
        v_trig.trigger_name, v_fn_name;
    END IF;

    -- Fail loudly if existing trigger references profiles.role / profiles.status when absent from live profiles table
    IF (NOT v_profiles_has_role AND v_routine_def ~* '\yrole\s*=')
       OR (NOT v_profiles_has_status AND v_routine_def ~* '\ystatus\s*=') THEN
      RAISE EXCEPTION 'Existing AFTER trigger "%" calling public.%() on public.seller_membership_payments references missing profiles columns (`role` or `status`), which will fail at runtime on payment updates. Stopped without dropping existing trigger; approval required to replace/update it.',
        v_trig.trigger_name, v_fn_name;
    END IF;

    v_handles_capture := (
      v_routine_def ILIKE '%captured%'
      AND v_routine_def ILIKE '%seller_verified%'
      AND v_routine_def ILIKE '%subscription_status%'
    );
    v_handles_refund := (
      v_routine_def ILIKE '%refunded%'
      AND v_routine_def ILIKE '%seller_verified = false%'
    );

    IF NOT (v_handles_capture AND v_handles_refund) THEN
      RAISE EXCEPTION 'Existing AFTER trigger "%" calling public.%() on public.seller_membership_payments does not safely handle both Razorpay capture activation and refund revocation (or is a conflicting legacy trigger). Stopped without silently installing a duplicate sync trigger; approval required.',
        v_trig.trigger_name, v_fn_name;
    END IF;

    v_validated_sync_trig_count := v_validated_sync_trig_count + 1;
  END LOOP;

  IF v_validated_sync_trig_count > 1 THEN
    RAISE EXCEPTION 'Multiple membership sync AFTER triggers (% found) already exist on public.seller_membership_payments, which risks duplicate side effects. Stopped safely.',
      v_validated_sync_trig_count;
  END IF;

  IF v_validated_sync_trig_count = 0 THEN
    CREATE TRIGGER trg_razorpay_membership_sync
      AFTER INSERT OR UPDATE OF status, signature_verified ON public.seller_membership_payments
      FOR EACH ROW
      EXECUTE FUNCTION public.trg_fn_razorpay_membership_sync();
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 6. SECURE PAYMENT VERIFICATION RPC (SERVICE_ROLE ONLY; 12-ARG EXACT SIGNATURE)
-- ------------------------------------------------------------------------------
CREATE FUNCTION public.verify_razorpay_seller_membership(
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
  v_seller_json JSONB;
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
  v_payment_row_id UUID;
  v_updated_sub_status TEXT;
  v_updated_verified BOOLEAN;
  v_reward_res JSONB := NULL;
  v_has_fraud_logs BOOLEAN := false;
  v_has_audit_logs BOOLEAN := false;
  v_trigger_handles_referral BOOLEAN := false;
BEGIN
  -- Strictly allow ONLY Supabase Edge Functions running as service_role
  IF NOT (
    session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NULL
      AND (current_user = 'service_role' OR COALESCE(auth.role(), '') = 'service_role')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: service_role Edge Function required');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'referral_fraud_logs'
  ) INTO v_has_fraud_logs;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'admin_audit_logs'
  ) INTO v_has_audit_logs;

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

  IF LOWER(TRIM(COALESCE(p_payment_status, ''))) <> 'captured' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Razorpay payment status must be captured');
  END IF;

  IF p_amount_paise IS DISTINCT FROM 99900 OR UPPER(TRIM(COALESCE(p_currency, ''))) <> 'INR' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid payment amount or currency (expected 99900 paise / INR)');
  END IF;

  -- Validate Razorpay payload consistency against verified parameters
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
    IF v_has_fraud_logs THEN
      BEGIN
        EXECUTE 'INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata) VALUES ($1, $2, $3, $4, $5)'
          USING p_seller_id, 'payment_ownership_mismatch', 'critical',
            'Razorpay payload fields mismatched verified parameters.',
            jsonb_build_object('param_order_id', v_order_id, 'payload_order_id', v_payload_order_id, 'param_payment_id', v_payment_id, 'payload_payment_id', v_payload_payment_id);
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'Razorpay gateway payload validation mismatch');
  END IF;

  -- Lock Seller profile row safely without assuming `role` or `status` columns exist
  SELECT to_jsonb(p)
  INTO v_seller_json
  FROM public.profiles p
  WHERE p.id = p_seller_id
  FOR UPDATE;

  IF v_seller_json IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Seller profile not found');
  END IF;

  IF (v_seller_json ? 'status')
     AND NULLIF(TRIM(COALESCE(v_seller_json ->> 'status', '')), '') IS NOT NULL
     AND LOWER(TRIM(v_seller_json ->> 'status')) <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Seller account is suspended');
  END IF;

  IF (v_seller_json ? 'role')
     AND NULLIF(TRIM(COALESCE(v_seller_json ->> 'role', '')), '') IS NOT NULL
     AND LOWER(TRIM(v_seller_json ->> 'role')) <> 'seller' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Active Seller account not found');
  END IF;

  -- Lock and verify trusted server-created order row (NEVER activate from notes.seller_id alone)
  SELECT * INTO v_order_row
  FROM public.seller_membership_payments
  WHERE razorpay_order_id = v_order_id
  FOR UPDATE;

  IF v_order_row.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Trusted server-created Razorpay order record not found');
  END IF;

  IF v_order_row.seller_id <> p_seller_id
     OR v_order_row.amount_paise IS DISTINCT FROM 99900
     OR UPPER(TRIM(COALESCE(v_order_row.currency, ''))) <> 'INR'
     OR v_order_row.status = 'refunded' THEN
    IF v_has_fraud_logs THEN
      BEGIN
        EXECUTE 'INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata) VALUES ($1, $2, $3, $4, $5)'
          USING p_seller_id, 'payment_ownership_mismatch', 'critical',
            'Blocked Razorpay order verification due to seller/amount/refund mismatch.',
            jsonb_build_object('order_id', v_order_id, 'order_owner', v_order_row.seller_id, 'order_status', v_order_row.status);
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'Razorpay order ownership or state mismatch');
  END IF;

  -- Lock and verify payment_id uniqueness across orders/sellers
  SELECT * INTO v_pay_row
  FROM public.seller_membership_payments
  WHERE razorpay_payment_id = v_payment_id
  FOR UPDATE;

  IF v_pay_row.id IS NOT NULL AND (
    v_pay_row.seller_id <> p_seller_id
    OR (v_pay_row.razorpay_order_id IS NOT NULL AND v_pay_row.razorpay_order_id <> v_order_id)
  ) THEN
    IF v_has_fraud_logs THEN
      BEGIN
        EXECUTE 'INSERT INTO public.referral_fraud_logs (user_id, event_type, severity, details, metadata) VALUES ($1, $2, $3, $4, $5)'
          USING p_seller_id, 'payment_ownership_mismatch', 'critical',
            'Blocked Razorpay payment_id reuse across mismatched seller or order.',
            jsonb_build_object('order_id', v_order_id, 'payment_id', v_payment_id);
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'Razorpay payment ownership mismatch');
  END IF;

  -- Idempotent return if this exact order+payment was already captured & verified
  IF v_order_row.status = 'captured'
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

  -- Prevent duplicate membership activation with a different payment_id
  SELECT id, razorpay_payment_id INTO v_existing_active
  FROM public.seller_membership_payments
  WHERE seller_id = p_seller_id
    AND status = 'captured'
    AND signature_verified = true
    AND razorpay_payment_id IS DISTINCT FROM v_payment_id
  LIMIT 1;

  IF v_existing_active.id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Seller already has an active verified lifetime membership');
  END IF;

  PERFORM set_config('clickbarry.bypass_payment_guard', 'on', true);
  PERFORM set_config('clickbarry.bypass_profile_guard', 'on', true);

  -- 1) Activate Seller Lifetime Membership on profile (atomic with payment confirmation; rolls back on error)
  UPDATE public.profiles
  SET subscription_status = 'active',
      seller_verified = true,
      subscription_price = 999.00,
      membership_activated_at = COALESCE(membership_activated_at, NOW()),
      updated_at = NOW()
  WHERE id = p_seller_id
  RETURNING subscription_status, seller_verified
  INTO v_updated_sub_status, v_updated_verified;

  IF v_updated_sub_status IS DISTINCT FROM 'active' OR COALESCE(v_updated_verified, false) = false THEN
    RAISE EXCEPTION 'Existing profile protection trigger blocked Razorpay membership activation for seller %; review protect_profile_privileges() compatibility.', p_seller_id;
  END IF;

  -- 2) Update trusted verified payment record
  v_payment_row_id := v_order_row.id;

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

  -- 4) Optional audit log & referral reward isolated in subtransactions; avoid duplicate trigger call
  IF v_has_audit_logs THEN
    BEGIN
      EXECUTE 'INSERT INTO public.admin_audit_logs (admin_email, action, target_type, target_id, details) VALUES ($1, $2, $3, $4, $5)'
        USING 'system@clickbarry.com',
          'RAZORPAY_SELLER_MEMBERSHIP_CAPTURED',
          'seller',
          p_seller_id::text,
          'Verified Razorpay ₹999 (99900 paise) membership payment via ' || v_verif_source ||
          '. Order: ' || v_order_id || ', Payment: ' || v_payment_id;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.triggers t
    JOIN information_schema.routines r
      ON r.routine_schema = 'public'
     AND t.action_statement ~* ('\y' || r.routine_name || '\s*\(')
    WHERE t.event_object_schema = 'public'
      AND t.event_object_table = 'seller_membership_payments'
      AND t.action_timing = 'AFTER'
      AND r.routine_definition ILIKE '%process_seller_referral_reward%'
  ) INTO v_trigger_handles_referral;

  IF NOT v_trigger_handles_referral AND EXISTS (
    SELECT 1 FROM information_schema.routines
    WHERE routine_schema = 'public' AND routine_name = 'process_seller_referral_reward'
  ) THEN
    BEGIN
      EXECUTE 'SELECT public.process_seller_referral_reward($1, $2)'
        INTO v_reward_res
        USING p_seller_id, v_payment_id;
    EXCEPTION WHEN OTHERS THEN
      v_reward_res := jsonb_build_object('skipped', true, 'reason', SQLERRM);
    END;
  END IF;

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

-- ------------------------------------------------------------------------------
-- 7. ROW LEVEL SECURITY (Razorpay Tables Only; Definition-Verified & Non-Destructive)
-- ------------------------------------------------------------------------------
-- Uses RESTRICTIVE policies + column-scoped grants on seller_membership_payments
-- and complete client read denial on razorpay_transactions / razorpay_webhook_events
-- so sensitive gateway payloads, signatures, and audit rows stay inaccessible to clients.
-- Leaves all existing product, profile, and website_settings policies untouched.

ALTER TABLE public.seller_membership_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.razorpay_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.razorpay_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.seller_membership_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  seller_id,
  seller_email,
  seller_name,
  payment_gateway,
  razorpay_order_id,
  razorpay_payment_id,
  signature_verified,
  verification_source,
  amount,
  amount_paise,
  currency,
  status,
  gateway_method,
  bank_rrn,
  verified_at,
  failure_reason,
  refund_id,
  membership_activated_at,
  refunded_at,
  created_at,
  updated_at
) ON TABLE public.seller_membership_payments TO authenticated;
GRANT ALL ON TABLE public.seller_membership_payments TO service_role;

REVOKE ALL ON TABLE public.razorpay_transactions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.razorpay_transactions TO service_role;

REVOKE ALL ON TABLE public.razorpay_webhook_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.razorpay_webhook_events TO service_role;

DO $$
DECLARE
  v_has_is_admin BOOLEAN := false;
  v_spec RECORD;
  v_existing_pol RECORD;
  v_other_pol RECORD;
  v_norm_expected_qual TEXT;
  v_norm_actual_qual TEXT;
  v_norm_expected_wc TEXT;
  v_norm_actual_wc TEXT;
  v_expected_select_expr TEXT;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.routines
    WHERE routine_schema = 'public' AND routine_name = 'is_admin'
  ) INTO v_has_is_admin;

  v_expected_select_expr := CASE
    WHEN v_has_is_admin THEN '(auth.uid() = seller_id OR public.is_admin())'
    ELSE '(auth.uid() = seller_id)'
  END;

  -- Check every required policy by exact pg_policies definition before creating.
  -- NEVER swallow conflicting definitions with EXCEPTION WHEN duplicate_object.
  FOR v_spec IN
    SELECT * FROM (VALUES
      -- A. public.seller_membership_payments policies
      (
        'seller_membership_payments',
        'Sellers can view own membership payments',
        'PERMISSIVE',
        'SELECT',
        v_expected_select_expr,
        NULL::text,
        format('CREATE POLICY "Sellers can view own membership payments" ON public.seller_membership_payments FOR SELECT USING %s', v_expected_select_expr)
      ),
      (
        'seller_membership_payments',
        'Restrict membership payment reads to owner or admin',
        'RESTRICTIVE',
        'SELECT',
        CASE
          WHEN v_has_is_admin THEN '(auth.uid() IS NOT NULL AND (auth.uid() = seller_id OR public.is_admin()))'
          ELSE '(auth.uid() IS NOT NULL AND auth.uid() = seller_id)'
        END,
        NULL::text,
        CASE
          WHEN v_has_is_admin THEN 'CREATE POLICY "Restrict membership payment reads to owner or admin" ON public.seller_membership_payments AS RESTRICTIVE FOR SELECT USING (auth.uid() IS NOT NULL AND (auth.uid() = seller_id OR public.is_admin()))'
          ELSE 'CREATE POLICY "Restrict membership payment reads to owner or admin" ON public.seller_membership_payments AS RESTRICTIVE FOR SELECT USING (auth.uid() IS NOT NULL AND auth.uid() = seller_id)'
        END
      ),
      (
        'seller_membership_payments',
        'Restrict membership payment inserts to service_role',
        'RESTRICTIVE',
        'INSERT',
        NULL::text,
        'false',
        'CREATE POLICY "Restrict membership payment inserts to service_role" ON public.seller_membership_payments AS RESTRICTIVE FOR INSERT WITH CHECK (false)'
      ),
      (
        'seller_membership_payments',
        'Restrict membership payment updates to service_role',
        'RESTRICTIVE',
        'UPDATE',
        'false',
        'false',
        'CREATE POLICY "Restrict membership payment updates to service_role" ON public.seller_membership_payments AS RESTRICTIVE FOR UPDATE USING (false) WITH CHECK (false)'
      ),
      (
        'seller_membership_payments',
        'Restrict membership payment deletes to service_role',
        'RESTRICTIVE',
        'DELETE',
        'false',
        NULL::text,
        'CREATE POLICY "Restrict membership payment deletes to service_role" ON public.seller_membership_payments AS RESTRICTIVE FOR DELETE USING (false)'
      ),
      -- B. public.razorpay_transactions policies (zero client read/write)
      (
        'razorpay_transactions',
        'Restrict razorpay transaction reads to service_role',
        'RESTRICTIVE',
        'SELECT',
        'false',
        NULL::text,
        'CREATE POLICY "Restrict razorpay transaction reads to service_role" ON public.razorpay_transactions AS RESTRICTIVE FOR SELECT USING (false)'
      ),
      (
        'razorpay_transactions',
        'Restrict razorpay transaction inserts to service_role',
        'RESTRICTIVE',
        'INSERT',
        NULL::text,
        'false',
        'CREATE POLICY "Restrict razorpay transaction inserts to service_role" ON public.razorpay_transactions AS RESTRICTIVE FOR INSERT WITH CHECK (false)'
      ),
      (
        'razorpay_transactions',
        'Restrict razorpay transaction updates to service_role',
        'RESTRICTIVE',
        'UPDATE',
        'false',
        'false',
        'CREATE POLICY "Restrict razorpay transaction updates to service_role" ON public.razorpay_transactions AS RESTRICTIVE FOR UPDATE USING (false) WITH CHECK (false)'
      ),
      (
        'razorpay_transactions',
        'Restrict razorpay transaction deletes to service_role',
        'RESTRICTIVE',
        'DELETE',
        'false',
        NULL::text,
        'CREATE POLICY "Restrict razorpay transaction deletes to service_role" ON public.razorpay_transactions AS RESTRICTIVE FOR DELETE USING (false)'
      ),
      -- C. public.razorpay_webhook_events policies (zero client read/write)
      (
        'razorpay_webhook_events',
        'Restrict razorpay webhook events reads to service_role',
        'RESTRICTIVE',
        'SELECT',
        'false',
        NULL::text,
        'CREATE POLICY "Restrict razorpay webhook events reads to service_role" ON public.razorpay_webhook_events AS RESTRICTIVE FOR SELECT USING (false)'
      ),
      (
        'razorpay_webhook_events',
        'Restrict razorpay webhook events inserts to service_role',
        'RESTRICTIVE',
        'INSERT',
        NULL::text,
        'false',
        'CREATE POLICY "Restrict razorpay webhook events inserts to service_role" ON public.razorpay_webhook_events AS RESTRICTIVE FOR INSERT WITH CHECK (false)'
      ),
      (
        'razorpay_webhook_events',
        'Restrict razorpay webhook events updates to service_role',
        'RESTRICTIVE',
        'UPDATE',
        'false',
        'false',
        'CREATE POLICY "Restrict razorpay webhook events updates to service_role" ON public.razorpay_webhook_events AS RESTRICTIVE FOR UPDATE USING (false) WITH CHECK (false)'
      ),
      (
        'razorpay_webhook_events',
        'Restrict razorpay webhook events deletes to service_role',
        'RESTRICTIVE',
        'DELETE',
        'false',
        NULL::text,
        'CREATE POLICY "Restrict razorpay webhook events deletes to service_role" ON public.razorpay_webhook_events AS RESTRICTIVE FOR DELETE USING (false)'
      )
    ) AS s(tbl_name, pol_name, expected_perm, expected_cmd, expected_qual, expected_wc, create_ddl)
  LOOP
    SELECT permissive, cmd, roles, qual, with_check
    INTO v_existing_pol
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = v_spec.tbl_name
      AND policyname = v_spec.pol_name
    LIMIT 1;

    IF NOT FOUND THEN
      EXECUTE v_spec.create_ddl;
    ELSE
      v_norm_expected_qual := regexp_replace(replace(lower(COALESCE(v_spec.expected_qual, '')), 'public.', ''), '[\s()]+', '', 'g');
      v_norm_actual_qual := regexp_replace(replace(lower(COALESCE(v_existing_pol.qual, '')), 'public.', ''), '[\s()]+', '', 'g');
      v_norm_expected_wc := regexp_replace(replace(lower(COALESCE(v_spec.expected_wc, '')), 'public.', ''), '[\s()]+', '', 'g');
      v_norm_actual_wc := regexp_replace(replace(lower(COALESCE(v_existing_pol.with_check, '')), 'public.', ''), '[\s()]+', '', 'g');

      IF v_existing_pol.permissive IS DISTINCT FROM v_spec.expected_perm
         OR v_existing_pol.cmd IS DISTINCT FROM v_spec.expected_cmd
         OR v_norm_actual_qual IS DISTINCT FROM v_norm_expected_qual
         OR v_norm_actual_wc IS DISTINCT FROM v_norm_expected_wc
         OR NOT (v_existing_pol.roles && ARRAY['public'::name, 'authenticated'::name]) THEN
        RAISE EXCEPTION 'Conflicting existing RLS policy "%" on public.%: actual=(permissive=%, cmd=%, roles=%, qual=%, with_check=%) vs expected=(permissive=%, cmd=%, qual=%, with_check=%). Stopped without dropping any policy; approval required to replace it.',
          v_spec.pol_name,
          v_spec.tbl_name,
          v_existing_pol.permissive,
          v_existing_pol.cmd,
          v_existing_pol.roles::text,
          COALESCE(v_existing_pol.qual, '<null>'),
          COALESCE(v_existing_pol.with_check, '<null>'),
          v_spec.expected_perm,
          v_spec.expected_cmd,
          COALESCE(v_spec.expected_qual, '<null>'),
          COALESCE(v_spec.expected_wc, '<null>');
      END IF;
    END IF;
  END LOOP;

  -- Audit any OTHER pre-existing policies on the 3 payment tables for conflicting restrictions or unsafe permissive grants
  FOR v_other_pol IN
    SELECT tablename, policyname, permissive, cmd, roles, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('seller_membership_payments', 'razorpay_transactions', 'razorpay_webhook_events')
      AND policyname NOT IN (
        'Sellers can view own membership payments',
        'Restrict membership payment reads to owner or admin',
        'Restrict membership payment inserts to service_role',
        'Restrict membership payment updates to service_role',
        'Restrict membership payment deletes to service_role',
        'Restrict razorpay transaction reads to service_role',
        'Restrict razorpay transaction inserts to service_role',
        'Restrict razorpay transaction updates to service_role',
        'Restrict razorpay transaction deletes to service_role',
        'Restrict razorpay webhook events reads to service_role',
        'Restrict razorpay webhook events inserts to service_role',
        'Restrict razorpay webhook events updates to service_role',
        'Restrict razorpay webhook events deletes to service_role'
      )
  LOOP
    IF v_other_pol.permissive = 'RESTRICTIVE' THEN
      RAISE EXCEPTION 'Unexpected existing RESTRICTIVE RLS policy "%" on public.% (cmd=%, qual=%, with_check=%) may conflict with Razorpay access controls. Stopped without dropping any policy.',
        v_other_pol.policyname, v_other_pol.tablename, v_other_pol.cmd, COALESCE(v_other_pol.qual, '<null>'), COALESCE(v_other_pol.with_check, '<null>');
    END IF;

    IF v_other_pol.tablename IN ('razorpay_transactions', 'razorpay_webhook_events')
       AND (v_other_pol.roles && ARRAY['public'::name, 'anon'::name, 'authenticated'::name])
       AND regexp_replace(lower(COALESCE(v_other_pol.qual, v_other_pol.with_check, '')), '[\s()]+', '', 'g') = 'true' THEN
      RAISE EXCEPTION 'Unsafe unrestricted permissive RLS policy "%" on public.% (cmd=%, qual=%, with_check=%). Stopped safely; approval required to remove legacy policy.',
        v_other_pol.policyname, v_other_pol.tablename, v_other_pol.cmd, COALESCE(v_other_pol.qual, '<null>'), COALESCE(v_other_pol.with_check, '<null>');
    END IF;

    IF v_other_pol.tablename = 'seller_membership_payments'
       AND v_other_pol.cmd IN ('SELECT', 'ALL')
       AND (
         'anon' = ANY(v_other_pol.roles)
         OR regexp_replace(lower(COALESCE(v_other_pol.qual, '')), '[\s()]+', '', 'g') = 'true'
       ) THEN
      RAISE EXCEPTION 'Unsafe broad read RLS policy "%" on public.seller_membership_payments (cmd=%, roles=%, qual=%). Stopped safely; approval required to remove legacy policy.',
        v_other_pol.policyname, v_other_pol.cmd, v_other_pol.roles::text, COALESCE(v_other_pol.qual, '<null>');
    END IF;
  END LOOP;
END $$;

COMMIT;
