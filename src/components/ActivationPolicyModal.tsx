import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Lock,
  Loader2,
  X,
  ArrowRight,
} from 'lucide-react';

interface RazorpaySuccessResponse {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
}

interface RazorpayFailureResponse {
  error?: {
    code?: string;
    description?: string;
    reason?: string;
  };
}

interface RazorpayCheckoutInstance {
  open: () => void;
  on: (event: string, callback: (resp: RazorpayFailureResponse) => void) => void;
}

type RazorpayConstructor = new (options: Record<string, unknown>) => RazorpayCheckoutInstance;

function getRazorpayConstructor(): RazorpayConstructor | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay;
}

// Clear Key ID configuration: uses VITE_RAZORPAY_KEY_ID from .env if set,
// otherwise paste your Razorpay Key ID in place of "YOUR_RAZORPAY_KEY_ID".
const RAZORPAY_KEY_ID =
  (import.meta.env.VITE_RAZORPAY_KEY_ID || '').trim() || 'YOUR_RAZORPAY_KEY_ID';

const RAZORPAY_SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
const LIFETIME_ACTIVATION_AMOUNT_PAISE = 99900; // ₹999 in paise

export interface VerifiedRazorpayProof {
  razorpayOrderId?: string;
  razorpayPaymentId: string;
  razorpaySignature?: string;
}

interface ActivationPolicyModalProps {
  isOpen: boolean;
  sellerName: string;
  sellerEmail: string;
  sellerMobile?: string;
  onClose?: () => void;
  onErrorToast?: (message: string) => void;
  onConfirmPayment: (
    paymentProof: VerifiedRazorpayProof
  ) => Promise<{ success: boolean; error?: string }>;
  onComplete: () => void;
}

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (getRazorpayConstructor()) return Promise.resolve(true);

  const existing = document.querySelector<HTMLScriptElement>(
    `script[src="${RAZORPAY_SCRIPT_SRC}"]`
  );
  if (existing) {
    return new Promise((resolve) => {
      if (getRazorpayConstructor()) {
        resolve(true);
        return;
      }
      const timeout = window.setTimeout(() => resolve(Boolean(getRazorpayConstructor())), 6000);
      existing.addEventListener(
        'load',
        () => {
          window.clearTimeout(timeout);
          resolve(Boolean(getRazorpayConstructor()));
        },
        { once: true }
      );
      existing.addEventListener(
        'error',
        () => {
          window.clearTimeout(timeout);
          resolve(false);
        },
        { once: true }
      );
    });
  }

  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = RAZORPAY_SCRIPT_SRC;
    script.async = true;
    script.onload = () => resolve(Boolean(getRazorpayConstructor()));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export const ActivationPolicyModal: React.FC<ActivationPolicyModalProps> = ({
  isOpen,
  sellerName,
  sellerEmail,
  sellerMobile,
  onClose,
  onErrorToast,
  onConfirmPayment,
  onComplete,
}) => {
  const [agreed, setAgreed] = useState(false);
  const [paymentStage, setPaymentStage] = useState<
    'idle' | 'preparing' | 'checkout_open' | 'saving' | 'success'
  >('idle');
  const [validationError, setValidationError] = useState('');

  // Dynamically load https://checkout.razorpay.com/v1/checkout.js when user reaches Step 3
  useEffect(() => {
    if (isOpen) {
      loadRazorpayCheckoutScript().catch(() => {});
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const isBusy = paymentStage !== 'idle' && paymentStage !== 'success';

  const reportError = (message: string) => {
    setValidationError(message);
    onErrorToast?.(message);
  };

  const handlePayClick = async () => {
    if (isBusy || paymentStage === 'success') return;

    if (!agreed) {
      reportError(
        'Please confirm that you agree to the Terms, Sales Guarantee & Strict Content Policy.'
      );
      return;
    }

    setValidationError('');
    setPaymentStage('preparing');

    const apiBase = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

    try {
      // Load Razorpay script and check whether Express backend (/api/create-order) is running
      const [scriptReady, keyRes, orderRes] = await Promise.all([
        loadRazorpayCheckoutScript(),
        fetch(`${apiBase}/api/razorpay-key`).catch(() => null),
        fetch(`${apiBase}/api/create-order`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: LIFETIME_ACTIVATION_AMOUNT_PAISE,
            currency: 'INR',
            receipt: `cb_seller_${Date.now()}`,
          }),
        }).catch(() => null),
      ]);

      const keyContentType = keyRes?.headers.get('content-type') || '';
      const serverKeyData =
        keyRes && keyRes.ok && keyContentType.includes('application/json')
          ? ((await keyRes.json().catch(() => ({}))) as { key_id?: string })
          : {};

      const resolvedKeyId =
        (serverKeyData.key_id || '').trim() ||
        (RAZORPAY_KEY_ID !== 'YOUR_RAZORPAY_KEY_ID' ? RAZORPAY_KEY_ID : '');

      if (!resolvedKeyId || resolvedKeyId === 'YOUR_RAZORPAY_KEY_ID') {
        setPaymentStage('idle');
        reportError(
          'Razorpay Key ID is not configured. Paste your Key ID into RAZORPAY_KEY_ID or set VITE_RAZORPAY_KEY_ID.'
        );
        return;
      }

      // If Express backend responded with JSON order_id, include it and verify via /api/verify-payment;
      // on static hosting (where /api returns HTML or 404), open Razorpay Standard Checkout directly.
      const orderContentType = orderRes?.headers.get('content-type') || '';
      const hasBackendOrderApi = Boolean(orderRes && orderContentType.includes('application/json'));
      let backendOrderId: string | undefined;

      if (hasBackendOrderApi && orderRes) {
        const orderData = (await orderRes.json().catch(() => ({}))) as {
          order_id?: string;
          error?: string;
        };
        if (orderRes.ok && orderData.order_id) {
          backendOrderId = orderData.order_id;
        }
      }

      const RazorpayCtor = getRazorpayConstructor();
      if (!scriptReady || !RazorpayCtor) {
        setPaymentStage('idle');
        reportError(
          'Unable to load Razorpay Checkout. Please check your internet connection or disable ad blockers and try again.'
        );
        return;
      }

      setPaymentStage('checkout_open');

      const checkoutOptions: Record<string, unknown> = {
        key: resolvedKeyId,
        amount: LIFETIME_ACTIVATION_AMOUNT_PAISE,
        currency: 'INR',
        name: 'Clickbarry',
        description: 'Lifetime Seller Subscription (One-Time)',
        ...(backendOrderId ? { order_id: backendOrderId } : {}),
        prefill: {
          name: sellerName,
          email: sellerEmail,
          contact: sellerMobile || '',
        },
        theme: {
          color: '#1A73E8',
        },
        modal: {
          ondismiss: () => {
            setPaymentStage((curr) => (curr === 'checkout_open' ? 'idle' : curr));
            reportError(
              'Payment cancelled. You can stay on this screen and retry whenever you are ready.'
            );
          },
        },
        handler: async (response: RazorpaySuccessResponse) => {
          const razorpayPaymentId = response?.razorpay_payment_id || '';
          const razorpayOrderId = response?.razorpay_order_id || '';
          const razorpaySignature = response?.razorpay_signature || '';

          if (!razorpayPaymentId) {
            setPaymentStage('idle');
            reportError('Razorpay did not return a payment ID. Please retry.');
            return;
          }

          setPaymentStage('saving');
          setValidationError('');

          try {
            // If backend created an order_id and returned signature, verify HMAC signature server-side first
            if (backendOrderId && razorpayOrderId && razorpaySignature) {
              const verifyRes = await fetch(`${apiBase}/api/verify-payment`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  razorpay_order_id: razorpayOrderId,
                  razorpay_payment_id: razorpayPaymentId,
                  razorpay_signature: razorpaySignature,
                }),
              });

              const verifyContentType = verifyRes.headers.get('content-type') || '';
              if (verifyContentType.includes('application/json')) {
                const verifyData = (await verifyRes.json().catch(() => ({}))) as {
                  verified?: boolean;
                  error?: string;
                };
                if (!verifyRes.ok || !verifyData.verified) {
                  setPaymentStage('idle');
                  reportError(
                    verifyData.error ||
                      'Payment signature verification failed. Please retry or contact support.'
                  );
                  return;
                }
              }
            }

            const result = await onConfirmPayment({
              razorpayOrderId: razorpayOrderId || undefined,
              razorpayPaymentId,
              razorpaySignature: razorpaySignature || undefined,
            });

            if (!result.success) {
              setPaymentStage('idle');
              reportError(
                result.error ||
                  'Payment received, but could not save your seller profile. Please try again.'
              );
              return;
            }

            setPaymentStage('success');
            window.setTimeout(() => {
              onComplete();
            }, 850);
          } catch {
            setPaymentStage('idle');
            reportError(
              'Network error while finalizing your ₹999 subscription. Please retry.'
            );
          }
        },
      };

      const rzp = new RazorpayCtor(checkoutOptions);

      rzp.on('payment.failed', (failureResponse: RazorpayFailureResponse) => {
        setPaymentStage('idle');
        const reason =
          failureResponse?.error?.description ||
          failureResponse?.error?.reason ||
          'Payment failed in Razorpay Checkout. Please retry with another payment method.';
        reportError(reason);
      });

      rzp.open();
    } catch {
      setPaymentStage('idle');
      reportError('Unable to initialize Razorpay Checkout. Please check your connection and retry.');
    }
  };

  const buttonLabel =
    paymentStage === 'preparing'
      ? 'Opening Razorpay Checkout...'
      : paymentStage === 'checkout_open'
      ? 'Complete Payment in Razorpay Window...'
      : paymentStage === 'saving'
      ? 'Activating Seller Account...'
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#202124]/55 backdrop-blur-[2px] p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="activate-seller-modal-title"
    >
      <div className="w-full max-w-[560px] bg-white rounded-2xl border border-[#DADCE0] shadow-[0_12px_36px_rgba(32,33,36,0.18)] overflow-hidden my-auto">
        {/* Top Modal Header */}
        <div className="px-6 py-5 border-b border-[#E8EAED] flex items-start justify-between gap-4 bg-white">
          <div>
            <p className="text-xs font-medium text-[#1A73E8] uppercase tracking-wider mb-1">
              Step 3 of 3 • Seller Activation
            </p>
            <h2
              id="activate-seller-modal-title"
              className="text-xl font-bold text-[#202124] tracking-tight"
            >
              Activate Your Lifetime Seller Account
            </h2>
            <p className="text-sm text-[#5F6368] mt-1">
              Account: <span className="font-medium text-[#202124]">{sellerName}</span> ({sellerEmail})
            </p>
          </div>
          {onClose && paymentStage === 'idle' && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close activation modal"
              className="p-1.5 rounded-lg text-[#5F6368] hover:text-[#202124] hover:bg-[#F1F3F4] transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Body Content */}
        <div className="p-6 space-y-4">
          {paymentStage === 'success' ? (
            <div className="py-10 text-center space-y-3">
              <div className="w-14 h-14 rounded-full bg-[#E6F4EA] text-[#1E8E3E] flex items-center justify-center mx-auto border border-[#CEEAD6]">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-[#202124]">
                Payment Successful — ₹999 Lifetime Subscription
              </h3>
              <p className="text-sm text-[#5F6368] max-w-sm mx-auto">
                Your seller account is now submitted for compliance review. Redirecting to your Seller Dashboard...
              </p>
            </div>
          ) : (
            <>
              {/* Pricing Banner */}
              <div className="rounded-xl bg-[#F8F9FA] border border-[#DADCE0] p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold text-[#202124]">
                    ₹999 One-Time Subscription — Lifetime Access (No recurring fees)
                  </p>
                  <p className="text-xs text-[#5F6368] mt-0.5">
                    Includes verified seller review, unlimited legitimate link publishing after approval, and referral rewards.
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <span className="font-mono-tabular text-2xl font-bold text-[#1A73E8]">₹999</span>
                  <span className="block text-[11px] font-medium text-[#5F6368]">INR • One-time</span>
                </div>
              </div>

              {/* Warning Box */}
              <div className="rounded-xl bg-[#FEF7E0] border border-[#F29900]/45 p-4 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-[#B06000] shrink-0 mt-0.5" />
                <div className="text-[13px] leading-relaxed text-[#202124]">
                  <span className="font-semibold text-[#B06000]">Strict Content Policy:</span>{' '}
                  You can promote any legitimate affiliate link EXCEPT adult or sexual products. Listing any sexual or adult product will result in an immediate and PERMANENT account ban without refund.
                </div>
              </div>

              {/* Guarantee Box */}
              <div className="rounded-xl bg-[#E6F4EA] border border-[#1E8E3E]/35 p-4 flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-[#1E8E3E] shrink-0 mt-0.5" />
                <div className="text-[13px] leading-relaxed text-[#202124]">
                  <span className="font-semibold text-[#137333]">1st-Month Sales Guarantee:</span>{' '}
                  New sellers get a guarantee of 5 to 10 sales within their first 30 days after approval. If you get fewer than 5 sales within 1 month, your ₹999 subscription fee will be eligible for refund.
                </div>
              </div>

              {/* Mandatory Checkbox */}
              <label className="flex items-start gap-3 p-3.5 rounded-xl border border-[#DADCE0] hover:bg-[#F8F9FA] transition-colors cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={agreed}
                  disabled={isBusy}
                  onChange={(e) => {
                    setAgreed(e.target.checked);
                    if (e.target.checked) setValidationError('');
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-[#5F6368] text-[#1A73E8] focus:ring-[#1A73E8] cursor-pointer"
                />
                <span className="text-sm font-medium text-[#202124]">
                  I agree to the Terms, Sales Guarantee &amp; Strict Content Policy
                </span>
              </label>

              {validationError && (
                <p
                  role="alert"
                  className="text-xs font-medium text-[#D93025] bg-[#FCE8E6] border border-[#FAD2CF] rounded-lg px-3 py-2"
                >
                  {validationError}
                </p>
              )}

              {/* Primary Razorpay Payment Action */}
              <button
                type="button"
                onClick={handlePayClick}
                disabled={isBusy}
                className="w-full h-12 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:opacity-70 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors shadow-[0_1px_2px_rgba(26,115,232,0.3)] cursor-pointer"
              >
                {buttonLabel ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{buttonLabel}</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4" />
                    <span>Pay ₹999 with Razorpay</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <p className="text-[11px] text-center text-[#5F6368]">
                Secured by Razorpay Standard Checkout • 256-bit encrypted • ₹999 One-Time Payment
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
