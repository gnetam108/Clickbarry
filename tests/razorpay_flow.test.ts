import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { handleCreateOrder } from '../supabase/functions/razorpay-create-order/handler.ts';
import { handleVerifyPayment } from '../supabase/functions/razorpay-verify-payment/handler.ts';
import { handleWebhook } from '../supabase/functions/razorpay-webhook/handler.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

const TEST_ENV: Record<string, string> = {
  SUPABASE_URL: 'https://xhkverrkjhfqrvqraafb.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  RAZORPAY_KEY_ID: 'rzp_test_clickbarry_123',
  RAZORPAY_KEY_SECRET: 'rzp_test_secret_example_999999',
  RAZORPAY_WEBHOOK_SECRET: 'whsec_test_example_888888',
};

const getTestEnv = (name: string) => TEST_ENV[name];

function hmacHex(secret: string, msg: string): string {
  return crypto.createHmac('sha256', secret).update(msg).digest('hex');
}

interface MockState {
  authUsers: Record<string, { id: string; email: string; user_metadata?: Record<string, any> }>;
  profiles: Record<string, any>[];
  payments: Record<string, any>[];
  transactions: Record<string, any>[];
  webhookEvents: Record<string, any>[];
  fraudLogs: Record<string, any>[];
  simulateProfileTriggerBlock?: boolean;
  verifyRpcCalls: number;
}

function createMockSupabase(state: MockState) {
  return () => ({
    auth: {
      async getUser(token: string) {
        const user = state.authUsers[token];
        if (!user) return { data: { user: null }, error: { message: 'Invalid token' } };
        return { data: { user }, error: null };
      },
    },
    from(table: string) {
      const getRows = () => {
        if (table === 'profiles') return state.profiles;
        if (table === 'seller_membership_payments') return state.payments;
        if (table === 'razorpay_transactions') return state.transactions;
        if (table === 'razorpay_webhook_events') return state.webhookEvents;
        if (table === 'referral_fraud_logs') return state.fraudLogs;
        return [];
      };

      const filters: Array<(row: any) => boolean> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitCount: number | null = null;
      let pendingOp: 'select' | 'insert' | 'update' = 'select';
      let pendingPayload: any = null;

      const execQuery = async () => {
        const rows = getRows();
        if (pendingOp === 'insert') {
          const item = {
            id: pendingPayload.id || `${table}_${rows.length + 1}`,
            created_at: pendingPayload.created_at || new Date().toISOString(),
            updated_at: pendingPayload.updated_at || new Date().toISOString(),
            ...pendingPayload,
          };
          if (
            table === 'razorpay_transactions' &&
            item.razorpay_event_id &&
            rows.some((r) => r.razorpay_event_id === item.razorpay_event_id)
          ) {
            return { data: null, error: { code: '23505', message: 'duplicate key value' } };
          }
          rows.push(item);
          return { data: item, error: null };
        }

        if (pendingOp === 'update') {
          const updated: any[] = [];
          for (const row of rows) {
            if (filters.every((fn) => fn(row))) {
              Object.assign(row, pendingPayload, { updated_at: new Date().toISOString() });
              updated.push(row);
            }
          }
          return { data: updated, error: null };
        }

        let matched = rows.filter((row) => filters.every((fn) => fn(row)));
        if (orderCol) {
          matched = [...matched].sort((a, b) => {
            const va = a[orderCol!] ?? '';
            const vb = b[orderCol!] ?? '';
            if (va === vb) return 0;
            return orderAsc ? (va > vb ? 1 : -1) : va < vb ? 1 : -1;
          });
        }
        if (limitCount !== null) matched = matched.slice(0, limitCount);
        return { data: matched, error: null };
      };

      const builder: any = {
        select() {
          return builder;
        },
        insert(payload: any) {
          pendingOp = 'insert';
          pendingPayload = payload;
          return builder;
        },
        update(payload: any) {
          pendingOp = 'update';
          pendingPayload = payload;
          return builder;
        },
        eq(col: string, val: any) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: any[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        not(col: string, op: string, val: any) {
          if (op === 'is' && val === null) {
            filters.push((r) => r[col] !== null && r[col] !== undefined);
          } else if (op === 'in') {
            const parsed = String(val)
              .replace(/[()"]/g, '')
              .split(',')
              .map((s) => s.trim());
            filters.push((r) => !parsed.includes(r[col]));
          }
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return builder;
        },
        limit(n: number) {
          limitCount = n;
          return builder;
        },
        async single() {
          const res = await execQuery();
          if (res.error) return res;
          const row = Array.isArray(res.data) ? res.data[0] : res.data;
          if (!row) return { data: null, error: { message: 'Not found' } };
          return { data: row, error: null };
        },
        async maybeSingle() {
          const res = await execQuery();
          if (res.error) return res;
          const row = Array.isArray(res.data) ? res.data[0] || null : res.data;
          return { data: row, error: null };
        },
        then(resolve: any, reject: any) {
          return execQuery().then(resolve, reject);
        },
      };
      return builder;
    },
    async rpc(fnName: string, args: Record<string, any>) {
      if (fnName === 'claim_razorpay_webhook_event') {
        assert.deepEqual(
          Object.keys(args).sort(),
          ['p_event_id', 'p_event_name', 'p_order_id', 'p_payment_id']
        );
        const now = Date.now();
        const existing = state.webhookEvents.find(
          (e) => e.razorpay_event_id === args.p_event_id
        );
        if (existing) {
          if (
            existing.processing_status === 'processing' &&
            typeof existing.lease_expires_at_ms === 'number' &&
            existing.lease_expires_at_ms < now
          ) {
            existing.claimed_at_ms = now;
            existing.lease_expires_at_ms = now + 120_000;
            existing.attempt_count = (existing.attempt_count || 1) + 1;
            return {
              data: {
                success: true,
                claimed: true,
                duplicate_event: false,
                reclaimed_stale_lease: true,
                attempt_count: existing.attempt_count,
                webhook_event_row_id: existing.id,
                razorpay_event_id: args.p_event_id,
              },
              error: null,
            };
          }
          return {
            data: {
              success: true,
              claimed: false,
              duplicate_event: true,
              processing_status: existing.processing_status,
              razorpay_event_id: args.p_event_id,
            },
            error: null,
          };
        }
        const row = {
          id: `wh_evt_${state.webhookEvents.length + 1}`,
          razorpay_event_id: args.p_event_id,
          event_name: args.p_event_name,
          razorpay_order_id: args.p_order_id,
          razorpay_payment_id: args.p_payment_id,
          processing_status: 'processing',
          claimed_at_ms: now,
          lease_expires_at_ms: now + 120_000,
          attempt_count: 1,
        };
        state.webhookEvents.push(row);
        return {
          data: {
            success: true,
            claimed: true,
            duplicate_event: false,
            reclaimed_stale_lease: false,
            attempt_count: 1,
            webhook_event_row_id: row.id,
            razorpay_event_id: args.p_event_id,
          },
          error: null,
        };
      }

      if (fnName === 'finalize_razorpay_webhook_event') {
        assert.deepEqual(Object.keys(args).sort(), ['p_event_id', 'p_status']);
        if (args.p_status === 'release') {
          state.webhookEvents = state.webhookEvents.filter(
            (e) => !(e.razorpay_event_id === args.p_event_id && e.processing_status === 'processing')
          );
          return { data: { success: true, released: true }, error: null };
        }
        const row = state.webhookEvents.find(
          (e) => e.razorpay_event_id === args.p_event_id && e.processing_status === 'processing'
        );
        if (row) row.processing_status = args.p_status || 'processed';
        return { data: { success: true, status: args.p_status || 'processed' }, error: null };
      }

      if (fnName === 'verify_razorpay_seller_membership') {
        assert.deepEqual(
          Object.keys(args).sort(),
          [
            'p_amount_paise',
            'p_bank_rrn',
            'p_currency',
            'p_gateway_method',
            'p_payment_status',
            'p_raw_payload',
            'p_razorpay_event_id',
            'p_razorpay_order_id',
            'p_razorpay_payment_id',
            'p_razorpay_signature',
            'p_seller_id',
            'p_verification_source',
          ]
        );
        state.verifyRpcCalls += 1;

        // Snapshot for atomic PostgreSQL transaction rollback simulation
        const profileSnap = JSON.parse(JSON.stringify(state.profiles));
        const paymentSnap = JSON.parse(JSON.stringify(state.payments));
        const txSnap = JSON.parse(JSON.stringify(state.transactions));

        try {
          const orderRow = state.payments.find(
            (p) => p.razorpay_order_id === args.p_razorpay_order_id
          );
          if (!orderRow) {
            return {
              data: { success: false, error: 'Trusted server-created Razorpay order record not found' },
              error: null,
            };
          }
          if (orderRow.seller_id !== args.p_seller_id || orderRow.status === 'refunded') {
            return {
              data: { success: false, error: 'Razorpay order ownership or state mismatch' },
              error: null,
            };
          }
          if (
            orderRow.status === 'captured' &&
            orderRow.signature_verified === true &&
            orderRow.razorpay_payment_id === args.p_razorpay_payment_id
          ) {
            return {
              data: {
                success: true,
                already_processed: true,
                membership_payment_id: orderRow.id,
                seller_id: args.p_seller_id,
              },
              error: null,
            };
          }

          const existingActive = state.payments.find(
            (p) =>
              p.seller_id === args.p_seller_id &&
              p.status === 'captured' &&
              p.signature_verified === true &&
              p.razorpay_payment_id !== args.p_razorpay_payment_id
          );
          if (existingActive) {
            return {
              data: {
                success: false,
                error: 'Seller already has an active verified lifetime membership',
              },
              error: null,
            };
          }

          const profile = state.profiles.find((p) => p.id === args.p_seller_id);
          if (!profile) {
            throw new Error('Seller profile not found');
          }

          // Simulate trigger protection blocking profile activation -> triggers full rollback
          if (state.simulateProfileTriggerBlock) {
            throw new Error(
              `Existing profile protection trigger blocked Razorpay membership activation for seller ${args.p_seller_id}`
            );
          }

          profile.subscription_status = 'active';
          profile.seller_verified = true;
          profile.subscription_price = 999;
          profile.membership_activated_at = new Date().toISOString();

          orderRow.status = 'captured';
          orderRow.signature_verified = true;
          orderRow.razorpay_payment_id = args.p_razorpay_payment_id;
          orderRow.razorpay_signature = args.p_razorpay_signature;
          orderRow.verification_source = args.p_verification_source;
          orderRow.gateway_method = args.p_gateway_method;
          orderRow.bank_rrn = args.p_bank_rrn;

          state.transactions.push({
            id: `tx_${state.transactions.length + 1}`,
            membership_payment_id: orderRow.id,
            seller_id: args.p_seller_id,
            razorpay_order_id: args.p_razorpay_order_id,
            razorpay_payment_id: args.p_razorpay_payment_id,
            razorpay_event_id: args.p_razorpay_event_id,
            event_type: 'payment_captured',
            status: 'captured',
          });

          return {
            data: {
              success: true,
              membership_payment_id: orderRow.id,
              seller_id: args.p_seller_id,
            },
            error: null,
          };
        } catch (err: any) {
          // Full rollback of profile, payments, and transaction rows
          state.profiles = profileSnap;
          state.payments = paymentSnap;
          state.transactions = txSnap;
          return {
            data: null,
            error: { message: err?.message || 'Transaction rolled back' },
          };
        }
      }

      return { data: null, error: { message: `Unknown RPC ${fnName}` } };
    },
  });
}

function makeLeanSellerState(): MockState {
  return {
    authUsers: {
      'token-seller-1': {
        id: 'seller-uuid-1',
        email: 'seller1@clickbarry.com',
        user_metadata: { full_name: 'Seller One', role: 'seller' },
      },
      'token-seller-2': {
        id: 'seller-uuid-2',
        email: 'seller2@clickbarry.com',
        user_metadata: { full_name: 'Seller Two', role: 'seller' },
      },
      'token-affiliate-1': {
        id: 'aff-uuid-1',
        email: 'aff1@clickbarry.com',
        user_metadata: { full_name: 'Affiliate One', role: 'affiliate' },
      },
    },
    // Lean profiles schema: NO `role` or `status` columns!
    profiles: [
      {
        id: 'seller-uuid-1',
        email: 'seller1@clickbarry.com',
        full_name: 'Seller One',
        seller_verified: false,
        subscription_status: 'none',
      },
      {
        id: 'seller-uuid-2',
        email: 'seller2@clickbarry.com',
        full_name: 'Seller Two',
        seller_verified: false,
        subscription_status: 'none',
      },
      {
        id: 'aff-uuid-1',
        email: 'aff1@clickbarry.com',
        full_name: 'Affiliate One',
        seller_verified: false,
        subscription_status: 'none',
      },
    ],
    payments: [],
    transactions: [],
    webhookEvents: [],
    fraudLogs: [],
    verifyRpcCalls: 0,
  };
}

test('Razorpay Test-Mode order creation works on lean profiles, rejects tampered amounts & affiliates, and reuses unpaid open orders', async () => {
  const state = makeLeanSellerState();
  const createSupabaseAdmin = createMockSupabase(state);
  let createdOrdersCount = 0;

  const mockFetch = (async (url: string, init?: RequestInit) => {
    if (url === 'https://api.razorpay.com/v1/orders' && init?.method === 'POST') {
      createdOrdersCount += 1;
      const body = JSON.parse(String(init.body));
      assert.equal(body.amount, 99900);
      assert.equal(body.currency, 'INR');
      return new Response(
        JSON.stringify({
          id: `order_TestOrder${createdOrdersCount}Abc`,
          amount: 99900,
          currency: 'INR',
          status: 'created',
          notes: body.notes,
        }),
        { status: 200 }
      );
    }
    if (url.startsWith('https://api.razorpay.com/v1/orders/order_TestOrder1Abc') && init?.method === 'GET') {
      return new Response(
        JSON.stringify({
          id: 'order_TestOrder1Abc',
          amount: 99900,
          amount_paid: 0,
          currency: 'INR',
          status: 'created',
          notes: { seller_id: 'seller-uuid-1' },
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  // 1. Disallowed CORS origin rejected
  const badOriginRes = await handleCreateOrder(
    new Request('https://edge.local/razorpay-create-order', {
      method: 'POST',
      headers: { Origin: 'https://evil-phish.example', Authorization: 'Bearer token-seller-1' },
      body: '{}',
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(badOriginRes.status, 403);

  // 2. Affiliate rejected (affiliate registration is free)
  const affRes = await handleCreateOrder(
    new Request('https://edge.local/razorpay-create-order', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-affiliate-1' },
      body: '{}',
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(affRes.status, 403);

  // 3. Client amount override (₹1) rejected
  const tamperRes = await handleCreateOrder(
    new Request('https://edge.local/razorpay-create-order', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: JSON.stringify({ amount: 1, currency: 'USD' }),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(tamperRes.status, 400);

  // 4. Valid Test-Mode order creation
  const okRes = await handleCreateOrder(
    new Request('https://edge.local/razorpay-create-order', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: '{}',
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.success, true);
  assert.equal(okJson.is_test_mode, true);
  assert.equal(okJson.amount, 999);
  assert.equal(okJson.amount_paise, 99900);
  assert.equal(okJson.currency, 'INR');
  assert.equal(okJson.order_id, 'order_TestOrder1Abc');
  assert.equal(okJson.reused_order, false);
  assert.equal(state.payments.length, 1);

  // 5. Duplicate click reuses open order instead of spawning new Razorpay order
  const reuseRes = await handleCreateOrder(
    new Request('https://edge.local/razorpay-create-order', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: '{}',
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(reuseRes.status, 200);
  const reuseJson = await reuseRes.json();
  assert.equal(reuseJson.reused_order, true);
  assert.equal(reuseJson.order_id, 'order_TestOrder1Abc');
  assert.equal(createdOrdersCount, 1);
});

test('Payment verification enforces HMAC, live capture, ₹999 INR, and seller ownership', async () => {
  const state = makeLeanSellerState();
  state.payments.push({
    id: 'payrow_1',
    seller_id: 'seller-uuid-1',
    seller_email: 'seller1@clickbarry.com',
    payment_gateway: 'razorpay',
    razorpay_order_id: 'order_ValidOrder123',
    amount: 999,
    amount_paise: 99900,
    currency: 'INR',
    status: 'created',
    signature_verified: false,
  });
  const createSupabaseAdmin = createMockSupabase(state);

  const validSig = hmacHex(TEST_ENV.RAZORPAY_KEY_SECRET, 'order_ValidOrder123|pay_ValidPay123');

  let livePayMock = {
    id: 'pay_ValidPay123',
    order_id: 'order_ValidOrder123',
    amount: 99900,
    currency: 'INR',
    status: 'captured',
    captured: true,
    amount_refunded: 0,
    refund_status: null,
    method: 'upi',
    notes: { seller_id: 'seller-uuid-1' },
    acquirer_data: { rrn: 'RRN12345' },
  };
  let liveOrderMock = {
    id: 'order_ValidOrder123',
    amount: 99900,
    currency: 'INR',
    notes: { seller_id: 'seller-uuid-1' },
  };

  const mockFetch = (async (url: string) => {
    if (url.includes('/v1/payments/')) return new Response(JSON.stringify(livePayMock), { status: 200 });
    if (url.includes('/v1/orders/')) return new Response(JSON.stringify(liveOrderMock), { status: 200 });
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  // 1. Invalid signature -> 400, profile remains unverified
  const badSigRes = await handleVerifyPayment(
    new Request('https://edge.local/razorpay-verify-payment', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: JSON.stringify({
        razorpay_order_id: 'order_ValidOrder123',
        razorpay_payment_id: 'pay_ValidPay123',
        razorpay_signature: '0'.repeat(64),
      }),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(badSigRes.status, 400);
  assert.equal(state.profiles[0].seller_verified, false);

  // 2. Wrong seller ownership (seller-2 tries verifying seller-1's order) -> 403
  const wrongOwnerRes = await handleVerifyPayment(
    new Request('https://edge.local/razorpay-verify-payment', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-2' },
      body: JSON.stringify({
        razorpay_order_id: 'order_ValidOrder123',
        razorpay_payment_id: 'pay_ValidPay123',
        razorpay_signature: validSig,
      }),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(wrongOwnerRes.status, 403);
  assert.equal(state.profiles[0].seller_verified, false);

  // 3. Wrong amount (10000 paise instead of 99900) -> 400
  livePayMock = { ...livePayMock, amount: 10000 };
  const wrongAmtRes = await handleVerifyPayment(
    new Request('https://edge.local/razorpay-verify-payment', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: JSON.stringify({
        razorpay_order_id: 'order_ValidOrder123',
        razorpay_payment_id: 'pay_ValidPay123',
        razorpay_signature: validSig,
      }),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(wrongAmtRes.status, 400);

  // 4. Wrong currency (USD instead of INR) -> 400
  livePayMock = { ...livePayMock, amount: 99900, currency: 'USD' };
  const wrongCurrRes = await handleVerifyPayment(
    new Request('https://edge.local/razorpay-verify-payment', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: JSON.stringify({
        razorpay_order_id: 'order_ValidOrder123',
        razorpay_payment_id: 'pay_ValidPay123',
        razorpay_signature: validSig,
      }),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(wrongCurrRes.status, 400);

  // 5. Uncaptured authorized payment -> 409 (membership stays locked)
  livePayMock = { ...livePayMock, currency: 'INR', status: 'authorized', captured: false };
  const uncapturedRes = await handleVerifyPayment(
    new Request('https://edge.local/razorpay-verify-payment', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: JSON.stringify({
        razorpay_order_id: 'order_ValidOrder123',
        razorpay_payment_id: 'pay_ValidPay123',
        razorpay_signature: validSig,
      }),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(uncapturedRes.status, 409);
  assert.equal(state.profiles[0].seller_verified, false);

  // 6. Successful ₹999 captured payment verification -> 200 & activates membership
  livePayMock = { ...livePayMock, status: 'captured', captured: true };
  const okRes = await handleVerifyPayment(
    new Request('https://edge.local/razorpay-verify-payment', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: JSON.stringify({
        razorpay_order_id: 'order_ValidOrder123',
        razorpay_payment_id: 'pay_ValidPay123',
        razorpay_signature: validSig,
      }),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.success, true);
  assert.equal(state.profiles[0].seller_verified, true);
  assert.equal(state.profiles[0].subscription_status, 'active');
  assert.equal(state.payments[0].status, 'captured');
});

test('Transaction rolls back completely if profile activation fails or is blocked by trigger', async () => {
  const state = makeLeanSellerState();
  state.simulateProfileTriggerBlock = true;
  state.payments.push({
    id: 'payrow_rb_1',
    seller_id: 'seller-uuid-1',
    payment_gateway: 'razorpay',
    razorpay_order_id: 'order_RollbackOrder1',
    amount: 999,
    amount_paise: 99900,
    currency: 'INR',
    status: 'created',
    signature_verified: false,
  });
  const createSupabaseAdmin = createMockSupabase(state);
  const validSig = hmacHex(TEST_ENV.RAZORPAY_KEY_SECRET, 'order_RollbackOrder1|pay_RollbackPay1');

  const mockFetch = (async (url: string) => {
    if (url.includes('/v1/payments/')) {
      return new Response(
        JSON.stringify({
          id: 'pay_RollbackPay1',
          order_id: 'order_RollbackOrder1',
          amount: 99900,
          currency: 'INR',
          status: 'captured',
          captured: true,
          amount_refunded: 0,
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        id: 'order_RollbackOrder1',
        amount: 99900,
        currency: 'INR',
        notes: { seller_id: 'seller-uuid-1' },
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const res = await handleVerifyPayment(
    new Request('https://edge.local/razorpay-verify-payment', {
      method: 'POST',
      headers: { Origin: 'https://clickbarry.com', Authorization: 'Bearer token-seller-1' },
      body: JSON.stringify({
        razorpay_order_id: 'order_RollbackOrder1',
        razorpay_payment_id: 'pay_RollbackPay1',
        razorpay_signature: validSig,
      }),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );

  assert.equal(res.status, 400);
  // Entire transaction rolled back: profile unverified, payment still 'created', no captured tx logged
  assert.equal(state.profiles[0].seller_verified, false);
  assert.equal(state.profiles[0].subscription_status, 'none');
  assert.equal(state.payments[0].status, 'created');
  assert.equal(state.payments[0].signature_verified, false);
  assert.equal(state.transactions.length, 0);
});

test('Webhook handles concurrent duplicates, notes-only spoofing, payment.failed, refund reversal, and stale captures safely', async () => {
  const state = makeLeanSellerState();
  state.payments.push({
    id: 'payrow_wh_1',
    seller_id: 'seller-uuid-1',
    seller_email: 'seller1@clickbarry.com',
    payment_gateway: 'razorpay',
    razorpay_order_id: 'order_WebhookTrusted1',
    amount: 999,
    amount_paise: 99900,
    currency: 'INR',
    status: 'created',
    signature_verified: false,
  });
  const createSupabaseAdmin = createMockSupabase(state);

  let mockPaymentState: any = {
    id: 'pay_WhPay1',
    order_id: 'order_WebhookTrusted1',
    amount: 99900,
    currency: 'INR',
    status: 'captured',
    captured: true,
    amount_refunded: 0,
    refund_status: null,
    method: 'card',
    notes: { seller_id: 'seller-uuid-1' },
  };
  let mockOrderState: any = {
    id: 'order_WebhookTrusted1',
    amount: 99900,
    currency: 'INR',
    notes: { seller_id: 'seller-uuid-1' },
  };

  const mockFetch = (async (url: string) => {
    if (url.includes('/v1/payments/')) return new Response(JSON.stringify(mockPaymentState), { status: 200 });
    if (url.includes('/v1/orders/')) return new Response(JSON.stringify(mockOrderState), { status: 200 });
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  // 1. Tampered raw webhook body fails signature verification -> 401
  const captureBody = JSON.stringify({
    event: 'payment.captured',
    created_at: 1733200000,
    payload: { payment: { entity: { id: 'pay_WhPay1', order_id: 'order_WebhookTrusted1' } } },
  });
  const captureSig = hmacHex(TEST_ENV.RAZORPAY_WEBHOOK_SECRET, captureBody);

  const badRawRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: {
        'x-razorpay-signature': captureSig,
        'x-razorpay-event-id': 'evt_concurrent_1',
      },
      body: captureBody.replace(':', ': '),
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(badRawRes.status, 401);

  // 2. Concurrent duplicate webhook deliveries -> only ONE invokes verification RPC
  const makeConcurrentReq = () =>
    handleWebhook(
      new Request('https://edge.local/razorpay-webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': captureSig,
          'x-razorpay-event-id': 'evt_concurrent_1',
        },
        body: captureBody,
      }),
      { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
    );

  const [resA, resB] = await Promise.all([makeConcurrentReq(), makeConcurrentReq()]);
  assert.equal(resA.status, 200);
  assert.equal(resB.status, 200);
  const [jsonA, jsonB] = await Promise.all([resA.json(), resB.json()]);
  assert.equal([jsonA.duplicate_event, jsonB.duplicate_event].filter(Boolean).length, 1);
  assert.equal(state.verifyRpcCalls, 1);
  assert.equal(state.profiles[0].seller_verified, true);

  // 3. Untrusted order (notes.seller_id present, NO server-created DB order) -> NEVER activates
  const untrustedOrderId = 'order_FakeNotesOnly99';
  mockPaymentState = {
    ...mockPaymentState,
    id: 'pay_FakeNotesOnly99',
    order_id: untrustedOrderId,
    notes: { seller_id: 'seller-uuid-2' },
  };
  mockOrderState = {
    id: untrustedOrderId,
    amount: 99900,
    currency: 'INR',
    notes: { seller_id: 'seller-uuid-2' },
  };
  const notesOnlyBody = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_FakeNotesOnly99', order_id: untrustedOrderId } } },
  });
  const notesOnlyRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: {
        'x-razorpay-signature': hmacHex(TEST_ENV.RAZORPAY_WEBHOOK_SECRET, notesOnlyBody),
        'x-razorpay-event-id': 'evt_untrusted_notes_only',
      },
      body: notesOnlyBody,
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(notesOnlyRes.status, 200);
  const notesOnlyJson = await notesOnlyRes.json();
  assert.equal(notesOnlyJson.ignored, true);
  assert.equal(state.profiles[1].seller_verified, false);

  // 4. Payment failure records failed status on unpaid order without activating membership
  state.payments.push({
    id: 'payrow_fail_2',
    seller_id: 'seller-uuid-2',
    payment_gateway: 'razorpay',
    razorpay_order_id: 'order_FailOrder2',
    amount: 999,
    amount_paise: 99900,
    currency: 'INR',
    status: 'created',
    signature_verified: false,
  });
  mockPaymentState = {
    id: 'pay_Failed2',
    order_id: 'order_FailOrder2',
    amount: 99900,
    currency: 'INR',
    status: 'failed',
    error_description: 'Insufficient funds',
    notes: { seller_id: 'seller-uuid-2' },
  };
  mockOrderState = { id: 'order_FailOrder2', amount: 99900, currency: 'INR', notes: { seller_id: 'seller-uuid-2' } };
  const failBody = JSON.stringify({
    event: 'payment.failed',
    payload: { payment: { entity: { id: 'pay_Failed2', order_id: 'order_FailOrder2' } } },
  });
  const failRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: {
        'x-razorpay-signature': hmacHex(TEST_ENV.RAZORPAY_WEBHOOK_SECRET, failBody),
        'x-razorpay-event-id': 'evt_fail_2',
      },
      body: failBody,
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(failRes.status, 200);
  assert.equal(state.payments[1].status, 'failed');
  assert.equal(state.profiles[1].seller_verified, false);

  // 5. Refund webhook updates order to refunded & stale late capture cannot re-activate
  mockPaymentState = {
    id: 'pay_WhPay1',
    order_id: 'order_WebhookTrusted1',
    amount: 99900,
    currency: 'INR',
    status: 'refunded',
    refund_status: 'full',
    amount_refunded: 99900,
    notes: { seller_id: 'seller-uuid-1' },
  };
  mockOrderState = {
    id: 'order_WebhookTrusted1',
    amount: 99900,
    currency: 'INR',
    notes: { seller_id: 'seller-uuid-1' },
  };
  const refundBody = JSON.stringify({
    event: 'refund.processed',
    payload: {
      payment: { entity: { id: 'pay_WhPay1', order_id: 'order_WebhookTrusted1' } },
      refund: { entity: { id: 'rfnd_Test1', payment_id: 'pay_WhPay1' } },
    },
  });
  const refundRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: {
        'x-razorpay-signature': hmacHex(TEST_ENV.RAZORPAY_WEBHOOK_SECRET, refundBody),
        'x-razorpay-event-id': 'evt_refund_1',
      },
      body: refundBody,
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(refundRes.status, 200);
  assert.equal(state.payments[0].status, 'refunded');

  // Stale payment.captured arriving after refund -> ignored cleanly
  const staleCaptureBody = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_WhPay1', order_id: 'order_WebhookTrusted1' } } },
  });
  const staleCaptureRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: {
        'x-razorpay-signature': hmacHex(TEST_ENV.RAZORPAY_WEBHOOK_SECRET, staleCaptureBody),
        'x-razorpay-event-id': 'evt_stale_capture_after_refund',
      },
      body: staleCaptureBody,
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(staleCaptureRes.status, 200);
  const staleJson = await staleCaptureRes.json();
  assert.equal(staleJson.ignored, true);
  assert.equal(state.payments[0].status, 'refunded');
});

test('Frontend checkout UI and AuthContext cleanly handle lean profiles, cancellation, failure retry, and safe column reads', () => {
  const modalSrc = fs.readFileSync(path.join(ROOT, 'src/components/PayUCheckoutModal.tsx'), 'utf8');
  const membershipCtxSrc = fs.readFileSync(path.join(ROOT, 'src/context/PayUMembershipContext.tsx'), 'utf8');
  const authCtxSrc = fs.readFileSync(path.join(ROOT, 'src/context/AuthContext.tsx'), 'utf8');

  // Modal displays ₹999, cancellation (ondismiss), payment.failed handler, retry label, and server verification
  assert.match(modalSrc, /₹999/);
  assert.match(modalSrc, /ondismiss:/);
  assert.match(modalSrc, /rzp\.on\('payment\.failed'/);
  assert.match(modalSrc, /Retry ₹999 with Razorpay/);
  assert.match(modalSrc, /verifyAndActivatePayment/);

  // PayUMembershipContext selects explicit public columns (no select('*') / raw_gateway_response leak)
  assert.match(membershipCtxSrc, /SAFE_MEMBERSHIP_PAYMENT_COLUMNS/);
  assert.doesNotMatch(membershipCtxSrc, /from\('seller_membership_payments'\)\s*\.select\('\*'\)/);

  // AuthContext uses select('*') on profiles so missing role/status columns never erase membership flags
  assert.match(authCtxSrc, /from\('profiles'\)\s*\n\s*\.select\('\*'\)/);
});

test('Webhook recovers crashed processing claims after lease expiration and distinguishes transient release vs ignored rejection', async () => {
  const state = makeLeanSellerState();
  state.payments.push({
    id: 'payrow_lease_1',
    seller_id: 'seller-uuid-1',
    seller_email: 'seller1@clickbarry.com',
    payment_gateway: 'razorpay',
    razorpay_order_id: 'order_LeaseOrder1',
    amount: 999,
    amount_paise: 99900,
    currency: 'INR',
    status: 'created',
    signature_verified: false,
  });

  // Simulate a crashed previous worker that left event in `processing` with an expired lease
  state.webhookEvents.push({
    id: 'wh_evt_crashed',
    razorpay_event_id: 'evt_crashed_worker_1',
    event_name: 'payment.captured',
    razorpay_order_id: 'order_LeaseOrder1',
    razorpay_payment_id: 'pay_LeasePay1',
    processing_status: 'processing',
    claimed_at_ms: Date.now() - 180_000,
    lease_expires_at_ms: Date.now() + 60_000, // active first
    attempt_count: 1,
  });

  const createSupabaseAdmin = createMockSupabase(state);
  const mockFetch = (async (url: string) => {
    if (url.includes('/v1/payments/')) {
      return new Response(
        JSON.stringify({
          id: 'pay_LeasePay1',
          order_id: 'order_LeaseOrder1',
          amount: 99900,
          currency: 'INR',
          status: 'captured',
          captured: true,
          amount_refunded: 0,
          refund_status: null,
          notes: { seller_id: 'seller-uuid-1' },
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        id: 'order_LeaseOrder1',
        amount: 99900,
        currency: 'INR',
        notes: { seller_id: 'seller-uuid-1' },
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const eventBody = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_LeasePay1', order_id: 'order_LeaseOrder1' } } },
  });
  const sig = hmacHex(TEST_ENV.RAZORPAY_WEBHOOK_SECRET, eventBody);

  // 1. While active lease has not expired -> treated as in-flight duplicate
  const activeLeaseRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: { 'x-razorpay-signature': sig, 'x-razorpay-event-id': 'evt_crashed_worker_1' },
      body: eventBody,
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(activeLeaseRes.status, 200);
  const activeLeaseJson = await activeLeaseRes.json();
  assert.equal(activeLeaseJson.duplicate_event, true);
  assert.equal(state.profiles[0].seller_verified, false);

  // 2. Once lease expires -> retry reclaims stale `processing` event and activates membership
  state.webhookEvents[0].lease_expires_at_ms = Date.now() - 1000;
  const reclaimedRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: { 'x-razorpay-signature': sig, 'x-razorpay-event-id': 'evt_crashed_worker_1' },
      body: eventBody,
    }),
    { getEnv: getTestEnv, createSupabaseAdmin, fetchImpl: mockFetch }
  );
  assert.equal(reclaimedRes.status, 200);
  assert.equal(state.webhookEvents[0].processing_status, 'processed');
  assert.equal(state.webhookEvents[0].attempt_count, 2);
  assert.equal(state.profiles[0].seller_verified, true);

  // 3. Transient DB exception (`rpcErr`) releases claim & returns 500 for safe retry
  const stateTransient = makeLeanSellerState();
  stateTransient.simulateProfileTriggerBlock = true;
  stateTransient.payments.push({
    id: 'payrow_tr_1',
    seller_id: 'seller-uuid-1',
    payment_gateway: 'razorpay',
    razorpay_order_id: 'order_LeaseOrder1',
    amount: 999,
    amount_paise: 99900,
    currency: 'INR',
    status: 'created',
    signature_verified: false,
  });
  const transientRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: { 'x-razorpay-signature': sig, 'x-razorpay-event-id': 'evt_transient_500' },
      body: eventBody,
    }),
    { getEnv: getTestEnv, createSupabaseAdmin: createMockSupabase(stateTransient), fetchImpl: mockFetch }
  );
  assert.equal(transientRes.status, 500);
  assert.equal(stateTransient.webhookEvents.length, 0);

  // 4. Deterministic RPC rejection (`!rpcResult.success`) finalizes as `ignored` so retries deduplicate cleanly
  const stateRejected = makeLeanSellerState();
  stateRejected.payments.push(
    {
      id: 'payrow_existing_captured',
      seller_id: 'seller-uuid-1',
      payment_gateway: 'razorpay',
      razorpay_order_id: 'order_OldCaptured1',
      razorpay_payment_id: 'pay_OldCaptured1',
      amount: 999,
      amount_paise: 99900,
      currency: 'INR',
      status: 'captured',
      signature_verified: true,
    },
    {
      id: 'payrow_rej_1',
      seller_id: 'seller-uuid-1',
      payment_gateway: 'razorpay',
      razorpay_order_id: 'order_LeaseOrder1',
      amount: 999,
      amount_paise: 99900,
      currency: 'INR',
      status: 'created',
      signature_verified: false,
    }
  );
  const rejectedRes = await handleWebhook(
    new Request('https://edge.local/razorpay-webhook', {
      method: 'POST',
      headers: { 'x-razorpay-signature': sig, 'x-razorpay-event-id': 'evt_rejected_400' },
      body: eventBody,
    }),
    { getEnv: getTestEnv, createSupabaseAdmin: createMockSupabase(stateRejected), fetchImpl: mockFetch }
  );
  assert.equal(rejectedRes.status, 400);
  assert.equal(stateRejected.webhookEvents[0].processing_status, 'ignored');
});

