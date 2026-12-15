import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { createOrderHandler, verifyPaymentHandler } from '../server/razorpay.ts';

function mockReqRes(body: unknown) {
  const req = { body } as Request;
  let statusCode = 200;
  let jsonBody: any = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return this;
    },
  } as unknown as Response;
  return { req, res, getStatus: () => statusCode, getBody: () => jsonBody };
}

test('POST /api/create-order validates minimum 100 paise, auth errors, and API failures', async () => {
  const missingCreds = createOrderHandler(() => ({ keyId: '', keySecret: '' }));
  {
    const { req, res, getStatus } = mockReqRes({ amount: 99900, currency: 'INR' });
    await missingCreds(req, res);
    assert.equal(getStatus(), 401);
  }

  const handlerWithMockClient = createOrderHandler(
    () => ({ keyId: 'rzp_test_unit', keySecret: 'secret_unit' }),
    () => ({
      orders: {
        async create({ amount, currency }) {
          if (amount === 40100) {
            throw { statusCode: 401, error: { code: 'AUTHENTICATION_ERROR', description: 'Authentication failed' } };
          }
          if (amount === 50000) {
            throw { statusCode: 500, error: { description: 'Razorpay upstream error' } };
          }
          return { id: 'order_UnitTest123', amount, currency };
        },
      },
    })
  );

  // Below 100 paise -> 400
  {
    const { req, res, getStatus } = mockReqRes({ amount: 99, currency: 'INR' });
    await handlerWithMockClient(req, res);
    assert.equal(getStatus(), 400);
  }

  // Auth failure -> 401
  {
    const { req, res, getStatus } = mockReqRes({ amount: 40100, currency: 'INR' });
    await handlerWithMockClient(req, res);
    assert.equal(getStatus(), 401);
  }

  // Upstream failure -> 500
  {
    const { req, res, getStatus } = mockReqRes({ amount: 50000, currency: 'INR' });
    await handlerWithMockClient(req, res);
    assert.equal(getStatus(), 500);
  }

  // Valid ₹999 order (99900 paise) -> 200
  {
    const { req, res, getStatus, getBody } = mockReqRes({
      amount: 99900,
      currency: 'INR',
      receipt: 'cb_rcpt_test',
    });
    await handlerWithMockClient(req, res);
    assert.equal(getStatus(), 200);
    assert.deepEqual(getBody(), {
      order_id: 'order_UnitTest123',
      amount: 99900,
      currency: 'INR',
    });
  }
});

test('POST /api/verify-payment validates missing fields and HMAC-SHA256 signature match', () => {
  const secret = 'test_razorpay_secret_key_123';
  const handler = verifyPaymentHandler(() => ({ keyId: 'rzp_test_unit', keySecret: secret }));

  // Missing fields -> 400
  {
    const { req, res, getStatus, getBody } = mockReqRes({
      razorpay_order_id: 'order_123',
    });
    handler(req, res);
    assert.equal(getStatus(), 400);
    assert.equal(getBody().verified, false);
  }

  // Invalid signature -> 400
  {
    const { req, res, getStatus, getBody } = mockReqRes({
      razorpay_order_id: 'order_123',
      razorpay_payment_id: 'pay_456',
      razorpay_signature: 'a'.repeat(64),
    });
    handler(req, res);
    assert.equal(getStatus(), 400);
    assert.equal(getBody().verified, false);
  }

  // Valid signature -> 200
  {
    const orderId = 'order_123';
    const paymentId = 'pay_456';
    const validSig = crypto
      .createHmac('sha256', secret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const { req, res, getStatus, getBody } = mockReqRes({
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: validSig,
    });
    handler(req, res);
    assert.equal(getStatus(), 200);
    assert.equal(getBody().verified, true);
    assert.equal(getBody().success, true);
  }
});
