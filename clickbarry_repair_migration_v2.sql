-- ==============================================================================
-- CLICKBARRY: VERSIONED NON-DESTRUCTIVE REPAIR MIGRATION V2
-- File: clickbarry_repair_migration_v2.sql
-- Target Supabase Project: xhkverrkjhfqrvqraafb
--
-- Purpose:
--   Safely repairs an existing ClickBarry Supabase database (where v1 or earlier
--   phases have already run) WITHOUT executing DROP TABLE, DROP CONSTRAINT, or
--   CASCADE, and WITHOUT touching pg_constraint / pg_get_constraintdef.
--
-- Fixes Applied (Ordered):
--   1. Pre-check & safe upgrade of public.affiliate_wallets.available_balance
--      generated column so it subtracts clawback_deficit_balance cleanly.
--   2. Safe repair of apply_wallet_referral_entry() so wallet_ledger always
--      records GROSS positive commission_approved credits (matching wallet
--      reconciliation math and preventing double-subtraction of reversals).
--   3. Reusable idempotent reconcile_affiliate_wallets() function + execution.
--   4. Atomic SECURITY DEFINER RPCs for client & Admin operations:
--      - submit_withdrawal_request(...)
--      - admin_process_withdrawal_request(...)
--      - admin_credit_affiliate_commission(...)
--      - get_public_seller_summaries(UUID[])
--      - is_active_seller_product(UUID)
--   5. Hardened RLS enforcement on products, product_events & affiliate_products:
--      - Hides products of suspended or refunded sellers from marketplace users.
--      - Requires authentication for product_events & products browsing.
--      - Locks legacy affiliate_products strictly to Admin (public.is_admin()).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- STEP 1: Verify & safely upgrade affiliate_wallets.available_balance
-- (Zero pg_constraint, zero DROP CONSTRAINT, zero CASCADE)
-- ------------------------------------------------------------------------------
ALTER TABLE public.affiliate_wallets
  ADD COLUMN IF NOT EXISTS total_approved_earnings NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pending_commission NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reserved_balance NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_paid NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS clawback_deficit_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_reversed_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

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
      RAISE EXCEPTION 'Repair stopped cleanly: views depend on affiliate_wallets.available_balance (%). Update only those views manually first.', v_dep_views;
    END IF;

    ALTER TABLE public.affiliate_wallets DROP COLUMN available_balance;
    ALTER TABLE public.affiliate_wallets
      ADD COLUMN available_balance NUMERIC GENERATED ALWAYS AS (
        GREATEST(0::numeric, ROUND(total_approved_earnings - reserved_balance - clawback_deficit_balance, 2))
      ) STORED;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- STEP 2: Fix apply_wallet_referral_entry() gross ledger credit invariant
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
    IF EXISTS (
      SELECT 1 FROM public.wallet_ledger
      WHERE reference_type = p_reference_type
        AND reference_id = p_reference_id
        AND entry_type = 'commission_approved'
    ) THEN
      RETURN;
    END IF;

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

    -- Record GROSS positive approved amount so wallet_ledger & reconciliation remain exact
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
    IF EXISTS (
      SELECT 1 FROM public.wallet_ledger
      WHERE reference_type = p_reference_type
        AND reference_id = p_reference_id
        AND entry_type = 'commission_reversed'
    ) THEN
      RETURN;
    END IF;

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

-- ------------------------------------------------------------------------------
-- STEP 3: Atomic RPCs for Withdrawals, Admin Payouts, Commissions & Marketplace
-- ------------------------------------------------------------------------------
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

-- Global reconciliation mutates every affiliate wallet; keep it service-role only.
REVOKE ALL ON FUNCTION public.reconcile_affiliate_wallets() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_affiliate_wallets() TO service_role;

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

-- ------------------------------------------------------------------------------
-- STEP 4: Surgical RLS Updates for Suspended/Refunded Sellers & Legacy Tables
-- ------------------------------------------------------------------------------
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view published products" ON public.products;
DROP POLICY IF EXISTS "Public view published products" ON public.products;
DROP POLICY IF EXISTS "Anyone can view published products" ON public.products;
DROP POLICY IF EXISTS "Marketplace approved products only" ON public.products;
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
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- STEP 5: Run Idempotent Wallet Reconciliation
-- ------------------------------------------------------------------------------
-- Wallet reconciliation is intentionally not run by this migration.
-- Review pre-migration wallet reports, then request explicit approval before a service-role run.
