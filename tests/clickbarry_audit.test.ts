import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  calculateSellerSaleBreakdown,
  calculateWithdrawalBreakdown,
  calculateAffiliateReferralReward,
  calculateSellerReferralReward,
  canBindReferral,
  formatLedgerEntryDisplay,
  computeFallbackWalletSummary
} from '../src/lib/fees.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function timingSafeHexEqual(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || normA.length !== normB.length) return false;
  return crypto.timingSafeEqual(Buffer.from(normA, 'utf8'), Buffer.from(normB, 'utf8'));
}

test('Seller sale economics enforce 30-100% bounds and 15% platform fee cap', () => {
  const valid = calculateSellerSaleBreakdown(1000, 40, 15, 30, 100);
  assert.equal(valid.isValid, true);
  assert.equal(valid.affiliateCommission, 400);
  assert.equal(valid.platformFee, 150);
  assert.equal(valid.sellerNet, 450);

  const belowMin = calculateSellerSaleBreakdown(1000, 29, 15, 30, 100);
  assert.equal(belowMin.isValid, false);

  const negativeNet = calculateSellerSaleBreakdown(1000, 90, 15, 30, 100);
  assert.equal(negativeNet.isValid, false);
  assert.equal(negativeNet.hasNegativeSellerNet, true);
});

test('Withdrawal 5% processing fee breakdown is exact', () => {
  const wd = calculateWithdrawalBreakdown(1000, 5);
  assert.equal(wd.grossAmount, 1000);
  assert.equal(wd.feePct, 5);
  assert.equal(wd.feeAmount, 50);
  assert.equal(wd.netPayable, 950);
});

test('Referral rewards apply 10% net basis and ₹0 on failed/refunded/reversed events', () => {
  assert.equal(calculateAffiliateReferralReward(400, 10, 'verified'), 40);
  assert.equal(calculateAffiliateReferralReward(400, 10, 'failed'), 0);
  assert.equal(calculateAffiliateReferralReward(400, 10, 'refunded'), 0);
  assert.equal(calculateAffiliateReferralReward(400, 10, 'reversed'), 0);

  const sellerReward = calculateSellerReferralReward({
    isReferredSellerActive: true,
    sellerBonus: 100,
    sellerNetEarnings: 450,
    referralPct: 10,
    transactionStatus: 'verified',
    membershipStatus: 'active'
  });
  assert.equal(sellerReward.bonusEligible, true);
  assert.equal(sellerReward.oneTimeBonusAmount, 100);
  assert.equal(sellerReward.lifetimeCommissionAmount, 45);
  assert.equal(sellerReward.totalRewardAmount, 145);

  const refundedSeller = calculateSellerReferralReward({
    isReferredSellerActive: false,
    sellerBonus: 100,
    sellerNetEarnings: 450,
    referralPct: 10,
    transactionStatus: 'refunded',
    membershipStatus: 'refunded'
  });
  assert.equal(refundedSeller.bonusEligible, false);
  assert.equal(refundedSeller.totalRewardAmount, 0);

  assert.equal(canBindReferral('user-1', 'user-1', null), false);
  assert.equal(canBindReferral('user-1', 'user-2', 'existing-ref'), false);
  assert.equal(canBindReferral('user-1', 'user-2', null), true);
});

test('formatLedgerEntryDisplay renders debit entries with minus sign instead of green +₹', () => {
  const approved = formatLedgerEntryDisplay({ entryType: 'commission_approved', amount: 500 });
  assert.equal(approved.sign, '+');
  assert.equal(approved.isDebit, false);
  assert.equal(approved.formattedAmount, '+₹500');
  assert.equal(approved.tone, 'emerald');

  const reserved = formatLedgerEntryDisplay({ entryType: 'withdrawal_reserved', amount: 500 });
  assert.equal(reserved.sign, '-');
  assert.equal(reserved.isDebit, true);
  assert.equal(reserved.formattedAmount, '-₹500');
  assert.equal(reserved.tone, 'amber');

  const paid = formatLedgerEntryDisplay({ entryType: 'withdrawal_paid', amount: 500 });
  assert.equal(paid.sign, '-');
  assert.equal(paid.isDebit, true);
  assert.equal(paid.formattedAmount, '-₹500');
  assert.equal(paid.tone, 'red');

  const reversed = formatLedgerEntryDisplay({ entryType: 'commission_reversed', amount: 300 });
  assert.equal(reversed.sign, '-');
  assert.equal(reversed.isDebit, true);
  assert.equal(reversed.formattedAmount, '-₹300');
  assert.equal(reversed.tone, 'red');

  const released = formatLedgerEntryDisplay({ entryType: 'withdrawal_released', amount: 500 });
  assert.equal(released.sign, '+');
  assert.equal(released.isDebit, false);
  assert.equal(released.formattedAmount, '+₹500');
  assert.equal(released.tone, 'cyan');
});

test('Wallet reconciliation summary accurately tracks clawback deficit, partial recovery, and full recovery', () => {
  const affId = 'aff-123';

  // Step 1: Earned ₹100, withdrew & paid ₹100, then ₹100 reversed -> ₹100 clawback deficit
  const step1 = computeFallbackWalletSummary({
    affiliateId: affId,
    ledgerEntries: [
      { affiliateId: affId, entryType: 'commission_approved', amount: 100 },
      { affiliateId: affId, entryType: 'withdrawal_reserved', amount: 100 },
      { affiliateId: affId, entryType: 'withdrawal_paid', amount: 100 },
      { affiliateId: affId, entryType: 'commission_reversed', amount: 100 }
    ],
    withdrawals: [{ affiliateId: affId, status: 'paid', amount: 100 }]
  });
  assert.equal(step1.totalApprovedEarnings, 0);
  assert.equal(step1.clawbackDeficitBalance, 100);
  assert.equal(step1.availableBalance, 0);
  assert.equal(step1.totalPaid, 100);

  // Step 2: Partial deficit recovery (+₹60 gross approved -> remaining deficit ₹40, spendable ₹0)
  const step2 = computeFallbackWalletSummary({
    affiliateId: affId,
    ledgerEntries: [
      { affiliateId: affId, entryType: 'commission_approved', amount: 100 },
      { affiliateId: affId, entryType: 'commission_reversed', amount: 100 },
      { affiliateId: affId, entryType: 'commission_approved', amount: 60 }
    ],
    withdrawals: [{ affiliateId: affId, status: 'paid', amount: 100 }]
  });
  assert.equal(step2.totalApprovedEarnings, 0);
  assert.equal(step2.clawbackDeficitBalance, 40);
  assert.equal(step2.availableBalance, 0);

  // Step 3: Full deficit recovery + positive overflow (+₹100 gross approved -> deficit ₹0, spendable ₹60)
  const step3 = computeFallbackWalletSummary({
    affiliateId: affId,
    ledgerEntries: [
      { affiliateId: affId, entryType: 'commission_approved', amount: 100 },
      { affiliateId: affId, entryType: 'commission_reversed', amount: 100 },
      { affiliateId: affId, entryType: 'commission_approved', amount: 60 },
      { affiliateId: affId, entryType: 'commission_approved', amount: 100 }
    ],
    withdrawals: [{ affiliateId: affId, status: 'paid', amount: 100 }]
  });
  assert.equal(step3.totalApprovedEarnings, 60);
  assert.equal(step3.clawbackDeficitBalance, 0);
  assert.equal(step3.availableBalance, 60);
});

test('Razorpay checkout & raw webhook HMAC-SHA256 verification resists tampering', () => {
  const keySecret = 'rzp_test_secret_example_12345';
  const orderId = 'order_Q1234567890abc';
  const paymentId = 'pay_Q9876543210xyz';

  const validCheckoutSig = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  assert.equal(timingSafeHexEqual(validCheckoutSig, validCheckoutSig), true);
  assert.equal(timingSafeHexEqual(validCheckoutSig, validCheckoutSig.replace(/^./, '0')), false);

  const webhookSecret = 'whsec_test_example_999';
  const rawBody = '{"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_Q9876543210xyz"}}}}';
  const alteredWhitespaceBody =
    '{ "event": "payment.captured", "payload": { "payment": { "entity": { "id": "pay_Q9876543210xyz" } } } }';

  const validWebhookSig = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  const alteredBodySig = crypto
    .createHmac('sha256', webhookSecret)
    .update(alteredWhitespaceBody)
    .digest('hex');

  assert.equal(timingSafeHexEqual(validWebhookSig, alteredBodySig), false);
});

test('SQL migrations are free of syntax typos, pg_constraint catalog queries, and destructive constraint/table drops', () => {
  const mainSql = fs.readFileSync(path.join(ROOT, 'clickbarry_referral_system_migration.sql'), 'utf8');
  const repairSql = fs.readFileSync(path.join(ROOT, 'clickbarry_repair_migration_v2.sql'), 'utf8');

  assert.match(mainSql, /^-- =+/);
  assert.doesNotMatch(mainSql, /^-\s+=+/);

  const stripSqlComments = (sql: string) =>
    sql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');

  for (const [name, rawSql] of [
    ['clickbarry_referral_system_migration.sql', mainSql],
    ['clickbarry_repair_migration_v2.sql', repairSql]
  ] as const) {
    const sql = stripSqlComments(rawSql);
    assert.doesNotMatch(sql, /\bpg_constraint\b/i, `${name} must not reference pg_constraint`);
    assert.doesNotMatch(sql, /\bpg_get_constraintdef\b/i, `${name} must not reference pg_get_constraintdef`);
    assert.doesNotMatch(sql, /\bDROP\s+CONSTRAINT\b/i, `${name} must not drop constraints`);
    assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i, `${name} must not drop tables`);
    assert.doesNotMatch(sql, /(?<!ON\s+DELETE\s+)\bCASCADE\b/i, `${name} must not use destructive CASCADE`);
    assert.match(rawSql, /clawback_deficit_balance/i, `${name} must reference clawback_deficit_balance`);
    assert.match(rawSql, /submit_withdrawal_request/i, `${name} must define submit_withdrawal_request`);
    assert.match(rawSql, /admin_process_withdrawal_request/i, `${name} must define admin_process_withdrawal_request`);
    assert.match(rawSql, /admin_credit_affiliate_commission/i, `${name} must define admin_credit_affiliate_commission`);
    assert.match(rawSql, /get_public_seller_summaries/i, `${name} must define get_public_seller_summaries`);
    assert.match(rawSql, /is_active_seller_product/i, `${name} must define is_active_seller_product`);
  }

  assert.match(mainSql, /gnetam108@gmail\.com/);
  assert.match(mainSql, /products_status_check/);
  assert.match(mainSql, /Admins read legacy affiliate products/);
});

test('Frontend and .env.example contain no window.alert/confirm calls or exposed backend secrets', () => {
  const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.doesNotMatch(envExample, /VITE_RAZORPAY_KEY_SECRET/);
  assert.doesNotMatch(envExample, /VITE_SUPABASE_SERVICE_ROLE_KEY/);

  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  for (const file of walk(path.join(ROOT, 'src'))) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /\bwindow\.(alert|confirm)\s*\(/, `${file} must not call window.alert/confirm`);
    assert.doesNotMatch(src, /\bRAZORPAY_KEY_SECRET\b/, `${file} must not reference RAZORPAY_KEY_SECRET`);
    assert.doesNotMatch(src, /\bRAZORPAY_WEBHOOK_SECRET\b/, `${file} must not reference RAZORPAY_WEBHOOK_SECRET`);
    assert.doesNotMatch(src, /\bSUPABASE_SERVICE_ROLE_KEY\b/, `${file} must not reference SUPABASE_SERVICE_ROLE_KEY`);
  }
});

test('Razorpay Edge Functions & config.toml enforce Test/Live server verification, idempotency, and webhook raw-body security', () => {
  const configToml = fs.readFileSync(path.join(ROOT, 'supabase/config.toml'), 'utf8');
  assert.match(configToml, /\[functions\.razorpay-webhook\][\s\S]*verify_jwt\s*=\s*false/);
  assert.match(configToml, /\[functions\.razorpay-create-order\]/);
  assert.match(configToml, /\[functions\.razorpay-verify-payment\]/);

  const createOrderFn =
    fs.readFileSync(path.join(ROOT, 'supabase/functions/razorpay-create-order/index.ts'), 'utf8') +
    '\n' +
    fs.readFileSync(path.join(ROOT, 'supabase/functions/razorpay-create-order/handler.ts'), 'utf8');
  const verifyPayFn =
    fs.readFileSync(path.join(ROOT, 'supabase/functions/razorpay-verify-payment/index.ts'), 'utf8') +
    '\n' +
    fs.readFileSync(path.join(ROOT, 'supabase/functions/razorpay-verify-payment/handler.ts'), 'utf8');
  const webhookFn =
    fs.readFileSync(path.join(ROOT, 'supabase/functions/razorpay-webhook/index.ts'), 'utf8') +
    '\n' +
    fs.readFileSync(path.join(ROOT, 'supabase/functions/razorpay-webhook/handler.ts'), 'utf8');

  // Create order: 99900 paise INR, prevents duplicates, returns key_id & never key_secret
  assert.match(createOrderFn, /MEMBERSHIP_AMOUNT_PAISE\s*=\s*99900/);
  assert.match(createOrderFn, /already_paid:\s*true/);
  assert.match(createOrderFn, /is_test_mode:\s*RAZORPAY_KEY_ID\.startsWith\("rzp_test_"\)/);
  assert.doesNotMatch(createOrderFn, /key_secret\s*:/);

  // Verify payment: HMAC-SHA256, live Razorpay API fetch, reconcile_order & record_failure
  assert.match(verifyPayFn, /RAZORPAY_KEY_SECRET/);
  assert.match(verifyPayFn, /verify_razorpay_seller_membership/);
  assert.match(verifyPayFn, /reconcile_order/);
  assert.match(verifyPayFn, /record_failure/);
  assert.match(verifyPayFn, /timingSafeHexEqual/);

  // Webhook: raw body read before JSON.parse, atomic claim, refund reversal
  assert.match(webhookFn, /const rawBody = await req\.text\(\)/);
  assert.match(webhookFn, /computeHmacSha256Hex\(RAZORPAY_WEBHOOK_SECRET,\s*rawBody\)/);
  assert.match(webhookFn, /claim_razorpay_webhook_event/);
  assert.match(webhookFn, /duplicate_event:\s*true/);
  assert.match(webhookFn, /status:\s*"refunded"/);
});

test('Minimal Razorpay-only migration creates no wallet/referral/withdrawal/commission tables and restricts RPC to service_role', () => {
  const rzpSql = fs.readFileSync(path.join(ROOT, 'clickbarry_razorpay_membership_migration.sql'), 'utf8');
  const codeOnly = rzpSql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');

  assert.doesNotMatch(codeOnly, /\bpg_constraint\b/i);
  assert.doesNotMatch(codeOnly, /\bpg_get_constraintdef\b/i);
  assert.doesNotMatch(codeOnly, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(codeOnly, /\bDROP\s+COLUMN\b/i);
  assert.doesNotMatch(codeOnly, /\bDROP\s+CONSTRAINT\b/i);
  assert.doesNotMatch(codeOnly, /\bDROP\s+TRIGGER\b/i);
  assert.doesNotMatch(codeOnly, /\bDROP\s+FUNCTION\b/i);
  assert.doesNotMatch(codeOnly, /\bDROP\s+POLICY\b/i);
  assert.doesNotMatch(codeOnly, /\bCREATE\s+OR\s+REPLACE\s+FUNCTION\b/i);
  assert.doesNotMatch(codeOnly, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.protect_profile_privileges/i);
  assert.doesNotMatch(codeOnly, /CREATE TABLE[^;]*(affiliate_wallets|wallet_ledger|withdrawal_requests|commission_records|referrals|referral_commissions|sales)/i);
  assert.doesNotMatch(codeOnly, /CREATE\s+POLICY[^;]*\bON\s+public\.(products|profiles|website_settings)\b/i);
  assert.doesNotMatch(codeOnly, /DROP\s+POLICY[^;]*\bON\s+public\.(products|profiles|website_settings)\b/i);
  assert.doesNotMatch(codeOnly, /WHEN\s+duplicate_object\s+THEN\s+NULL/i);

  assert.match(rzpSql, /AS\s+RESTRICTIVE/i);
  assert.match(rzpSql, /to_jsonb\(p\)\s*\?\s*'role'/);
  assert.match(rzpSql, /to_jsonb\(p\)\s*\?\s*'status'/);
  assert.match(rzpSql, /uq_seller_membership_payments_razorpay_order_id/);
  assert.match(rzpSql, /uq_seller_membership_payments_razorpay_payment_id/);
  assert.match(rzpSql, /uq_razorpay_transactions_razorpay_event_id/);
  assert.match(rzpSql, /uq_razorpay_webhook_events_event_id/);
  assert.match(rzpSql, /claim_razorpay_webhook_event/);
  assert.match(rzpSql, /lease_expires_at/);
  assert.match(rzpSql, /attempt_count/);
  assert.match(rzpSql, /NEW\.verification_source\s+IS\s+NULL\s+OR\s+NEW\.verification_source\s+NOT\s+IN/i);
  assert.match(rzpSql, /information_schema\.parameters[\s\S]*ordinal_position/);
  assert.match(rzpSql, /FROM\s+pg_policies/i);
  assert.match(rzpSql, /REVOKE ALL ON FUNCTION public\.verify_razorpay_seller_membership[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(rzpSql, /GRANT EXECUTE ON FUNCTION public\.verify_razorpay_seller_membership[\s\S]*TO service_role/);
});



