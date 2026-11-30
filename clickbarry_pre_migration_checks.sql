-- ==============================================================================
-- CLICKBARRY: PRE-MIGRATION READ-ONLY HEALTH & SCHEMA CHECKS
-- File: clickbarry_pre_migration_checks.sql
-- Execute these SELECT queries in Supabase SQL Editor BEFORE running
-- clickbarry_repair_migration_v2.sql. Zero mutations.
-- ==============================================================================

-- 1. Check current affiliate_wallets.available_balance generated expression
SELECT
  table_name,
  column_name,
  is_generated,
  generation_expression
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'affiliate_wallets'
  AND column_name = 'available_balance';

-- 2. Check for any views depending on affiliate_wallets.available_balance
SELECT
  view_schema,
  view_name,
  table_name,
  column_name
FROM information_schema.view_column_usage
WHERE table_schema = 'public'
  AND table_name = 'affiliate_wallets'
  AND column_name = 'available_balance';

-- 3. Inspect existing CHECK constraints on critical tables (information_schema only)
SELECT
  tc.table_name,
  tc.constraint_name,
  cc.check_clause
FROM information_schema.table_constraints tc
JOIN information_schema.check_constraints cc
  ON cc.constraint_schema = tc.constraint_schema
 AND cc.constraint_name = tc.constraint_name
WHERE tc.table_schema = 'public'
  AND tc.constraint_type = 'CHECK'
  AND tc.table_name IN (
    'products',
    'affiliate_wallets',
    'wallet_ledger',
    'seller_membership_payments',
    'referral_fraud_logs',
    'withdrawal_requests'
  )
  AND tc.constraint_name !~ '_not_null$'
ORDER BY tc.table_name, tc.constraint_name;

-- 4. Detect any wallet balance vs ledger discrepancies before repair
WITH ledger_totals AS (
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
  aw.affiliate_id,
  aw.total_approved_earnings,
  aw.reserved_balance,
  aw.clawback_deficit_balance,
  aw.available_balance AS current_db_available,
  GREATEST(0, ROUND(aw.total_approved_earnings - aw.reserved_balance - aw.clawback_deficit_balance, 2)) AS expected_available,
  ROUND(COALESCE(l.approved_credits, 0) - COALESCE(l.reversed_debits, 0) - COALESCE(w.paid_total, 0), 2) AS ledger_net_balance,
  COALESCE(w.active_reserved, 0) AS withdrawal_reserved
FROM public.affiliate_wallets aw
LEFT JOIN ledger_totals l ON l.affiliate_id = aw.affiliate_id
LEFT JOIN wdr_totals w ON w.affiliate_id = aw.affiliate_id
WHERE aw.available_balance IS DISTINCT FROM GREATEST(0, ROUND(aw.total_approved_earnings - aw.reserved_balance - aw.clawback_deficit_balance, 2))
   OR aw.reserved_balance IS DISTINCT FROM COALESCE(w.active_reserved, 0)
   OR aw.clawback_deficit_balance > 0;

-- 5. Detect published/approved products belonging to suspended or unpaid/refunded sellers
SELECT
  p.id AS product_id,
  p.title,
  p.seller_id,
  pr.email AS seller_email,
  pr.status AS seller_status,
  pr.subscription_status AS seller_subscription_status
FROM public.products p
JOIN public.profiles pr ON pr.id = p.seller_id
WHERE p.status = 'published'
  AND p.approval_status = 'approved'
  AND (pr.status <> 'active' OR (pr.role <> 'admin' AND pr.subscription_status <> 'active'));

-- 6. Check current RLS policies on products, affiliate_products, commission_records & wallet_ledger
SELECT
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'products',
    'affiliate_products',
    'product_events',
    'commission_records',
    'wallet_ledger',
    'withdrawal_requests',
    'seller_membership_payments'
  )
ORDER BY tablename, policyname;
