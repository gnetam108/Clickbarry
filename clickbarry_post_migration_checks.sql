-- ==============================================================================
-- CLICKBARRY: POST-MIGRATION READ-ONLY VERIFICATION QUERIES
-- File: clickbarry_post_migration_checks.sql
-- Execute these SELECT queries in Supabase SQL Editor AFTER running
-- clickbarry_referral_system_migration.sql / clickbarry_repair_migration_v2.sql.
-- ==============================================================================

-- 1. Confirm affiliate_wallets.available_balance subtracts clawback_deficit_balance
SELECT
  table_name,
  column_name,
  is_generated,
  generation_expression
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'affiliate_wallets'
  AND column_name = 'available_balance';

-- 2. Confirm products_status_check is still intact and matches ('draft', 'published')
SELECT
  tc.constraint_name,
  cc.check_clause
FROM information_schema.table_constraints tc
JOIN information_schema.check_constraints cc
  ON cc.constraint_schema = tc.constraint_schema
 AND cc.constraint_name = tc.constraint_name
WHERE tc.table_schema = 'public'
  AND tc.table_name = 'products'
  AND tc.constraint_name = 'products_status_check';

-- 3. Confirm all required security/wallet/marketplace RPCs exist
SELECT
  routine_name,
  security_type
FROM information_schema.routines
WHERE routine_schema = 'public'
  AND routine_name IN (
    'is_admin',
    'apply_wallet_referral_entry',
    'reconcile_affiliate_wallets',
    'submit_withdrawal_request',
    'admin_process_withdrawal_request',
    'admin_credit_affiliate_commission',
    'get_public_seller_summaries',
    'is_active_seller_product',
    'verify_razorpay_seller_membership'
  )
ORDER BY routine_name;

-- 4. Verify zero wallet discrepancies remain across affiliate_wallets
SELECT
  COUNT(*) AS mismatched_wallets
FROM public.affiliate_wallets
WHERE available_balance IS DISTINCT FROM GREATEST(0::numeric, ROUND(total_approved_earnings - reserved_balance - clawback_deficit_balance, 2));

-- 5. Confirm zero unauthenticated SELECT policies remain on products or affiliate_products
SELECT
  tablename,
  policyname,
  cmd,
  qual,
  with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('products', 'affiliate_products', 'commission_records', 'seller_membership_payments')
ORDER BY tablename, policyname;

-- 6. Confirm Super Admin whitelist & admin_users alignment
SELECT
  u.id,
  u.email,
  u.email_confirmed_at IS NOT NULL AS email_confirmed,
  au.role AS admin_table_role
FROM auth.users u
LEFT JOIN public.admin_users au ON au.id = u.id
WHERE LOWER(TRIM(COALESCE(u.email, ''))) = 'gnetam108@gmail.com';
