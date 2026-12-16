import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import Razorpay from 'razorpay';

export interface RazorpayEnvConfig {
  keyId: string;
  keySecret: string;
}

export interface CreateOrderBody {
  amount?: unknown;
  currency?: unknown;
  receipt?: unknown;
}

export interface VerifyPaymentBody {
  razorpay_order_id?: unknown;
  razorpay_payment_id?: unknown;
  razorpay_signature?: unknown;
}

export interface RazorpayOrderClient {
  orders: {
    create: (params: {
      amount: number;
      currency: string;
      receipt: string;
    }) => Promise<{ id: string; amount: number | string; currency: string }>;
  };
}

function readRazorpayCredentials(): RazorpayEnvConfig {
  return {
    keyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    keySecret: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
  };
}

function defaultCreateClient(keyId: string, keySecret: string): RazorpayOrderClient {
  return new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  }) as unknown as RazorpayOrderClient;
}

export function timingSafeHexCompare(expectedHex: string, actualHex: string): boolean {
  const normExpected = expectedHex.trim().toLowerCase();
  const normActual = actualHex.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normExpected) || !/^[a-f0-9]{64}$/.test(normActual)) {
    return false;
  }
  const bufExpected = Buffer.from(normExpected, 'hex');
  const bufActual = Buffer.from(normActual, 'hex');
  if (bufExpected.length !== bufActual.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufExpected, bufActual);
}

export function publicKeyHandler(
  getCredentials: () => RazorpayEnvConfig = readRazorpayCredentials
) {
  return (_req: Request, res: Response): void => {
    const { keyId } = getCredentials();
    res.status(200).json({ key_id: keyId });
  };
}

export function createOrderHandler(
  getCredentials: () => RazorpayEnvConfig = readRazorpayCredentials,
  createClient: (keyId: string, keySecret: string) => RazorpayOrderClient = defaultCreateClient
) {
  return async (req: Request, res: Response): Promise<void> => {
    const { keyId, keySecret } = getCredentials();
    if (!keyId || !keySecret) {
      res.status(401).json({
        error: 'Razorpay credentials are not configured on the server.',
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as CreateOrderBody;
    const rawAmount = typeof body.amount === 'string' ? Number(body.amount) : body.amount;

    if (
      typeof rawAmount !== 'number' ||
      !Number.isFinite(rawAmount) ||
      !Number.isInteger(rawAmount) ||
      rawAmount < 100
    ) {
      res.status(400).json({
        error: 'Invalid amount. Minimum order amount is 100 paise (integer).',
      });
      return;
    }

    const rawCurrency =
      typeof body.currency === 'string' && body.currency.trim()
        ? body.currency.trim().toUpperCase()
        : 'INR';

    if (!/^[A-Z]{3}$/.test(rawCurrency)) {
      res.status(400).json({
        error: 'Invalid currency code. Expected a 3-letter ISO currency code (e.g. INR).',
      });
      return;
    }

    const rawReceipt =
      typeof body.receipt === 'string' && body.receipt.trim()
        ? body.receipt.trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40)
        : `cb_rcpt_${Date.now()}`;

    try {
      const client = createClient(keyId, keySecret);
      const order = await client.orders.create({
        amount: rawAmount,
        currency: rawCurrency,
        receipt: rawReceipt,
      });

      res.status(200).json({
        order_id: order.id,
        amount: Number(order.amount),
        currency: order.currency,
      });
    } catch (err: unknown) {
      const rzpErr = err as {
        statusCode?: number;
        error?: { code?: string; description?: string };
        message?: string;
      };

      const statusCode = Number(rzpErr?.statusCode || 0);
      const description =
        rzpErr?.error?.description || rzpErr?.message || 'Failed to create Razorpay order.';

      if (
        statusCode === 401 ||
        rzpErr?.error?.code === 'AUTHENTICATION_ERROR' ||
        /authentication/i.test(description)
      ) {
        res.status(401).json({
          error: 'Razorpay authentication failed. Please verify server API credentials.',
        });
        return;
      }

      res.status(500).json({
        error: description,
      });
    }
  };
}

export function verifyPaymentHandler(
  getCredentials: () => RazorpayEnvConfig = readRazorpayCredentials
) {
  return (req: Request, res: Response): void => {
    const { keySecret } = getCredentials();
    if (!keySecret) {
      res.status(401).json({
        verified: false,
        success: false,
        error: 'Razorpay secret key is not configured on the server.',
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as VerifyPaymentBody;
    const orderId = typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
    const paymentId =
      typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
    const signature =
      typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';

    if (!orderId || !paymentId || !signature) {
      res.status(400).json({
        verified: false,
        success: false,
        error:
          'Missing required payment fields: razorpay_order_id, razorpay_payment_id, and razorpay_signature are required.',
      });
      return;
    }

    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    if (!timingSafeHexCompare(expectedSignature, signature)) {
      res.status(400).json({
        verified: false,
        success: false,
        error: 'Payment signature verification failed. Payment was not marked as paid.',
      });
      return;
    }

    res.status(200).json({
      verified: true,
      success: true,
      order_id: orderId,
      payment_id: paymentId,
    });
  };
}
