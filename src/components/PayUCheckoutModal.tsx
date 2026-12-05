import React, { useState, useEffect } from 'react';
import { usePayUMembership } from '../context/PayUMembershipContext';
import { useAuth } from '../context/AuthContext';
import {
  X,
  ShieldCheck,
  CheckCircle2,
  Lock,
  Sparkles,
  Info,
  CreditCard,
  AlertCircle,
  Loader2,
  RefreshCw
} from 'lucide-react';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, callback: (resp: any) => void) => void;
    };
  }
}

const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  const existing = document.querySelector<HTMLScriptElement>(
    `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`
  );
  if (existing) {
    return new Promise((resolve) => {
      if (window.Razorpay) {
        resolve(true);
        return;
      }
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
    });
  }

  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

interface PayUCheckoutModalProps {
  onSuccessRedirect?: () => void;
}

type CheckoutStep = 'idle' | 'creating_order' | 'checkout_open' | 'verifying' | 'syncing';

export const PayUCheckoutModal: React.FC<PayUCheckoutModalProps> = ({ onSuccessRedirect }) => {
  const {
    isCheckoutOpen,
    closeCheckout,
    isLifetimeSeller,
    isTestMode,
    membershipStatus,
    membershipStatusLabel,
    membershipPayment,
    initiatePayment,
    verifyAndActivatePayment,
    reconcilePendingOrder,
    recordFailedAttempt
  } = usePayUMembership();
  const { user, profile } = useAuth();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<CheckoutStep>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isCheckoutOpen) {
      setName(profile?.full_name || user?.user_metadata?.full_name || '');
      setEmail(user?.email || '');
      setErrorMessage(null);
      setSuccessMessage(null);
      setStep('idle');
      loadRazorpayCheckoutScript().catch(() => {});
    }
  }, [isCheckoutOpen, profile, user]);

  if (!isCheckoutOpen) return null;

  const isBusy = step !== 'idle';

  const handlePayWithRazorpay = async () => {
    if (isLifetimeSeller || isBusy) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setStep('creating_order');

    const [scriptLoaded, orderRes] = await Promise.all([
      loadRazorpayCheckoutScript(),
      initiatePayment()
    ]);

    if (orderRes.alreadyPaid) {
      setStep('syncing');
      const recRes = await reconcilePendingOrder(orderRes.orderId);
      setStep('idle');
      if (recRes.success) {
        setSuccessMessage(recRes.message);
      } else if (recRes.error) {
        setErrorMessage(recRes.error);
      }
      return;
    }

    if (!orderRes.success || !orderRes.checkoutData) {
      setStep('idle');
      setErrorMessage(orderRes.error || 'Could not initiate ₹999 Razorpay order.');
      return;
    }

    if (!scriptLoaded || !window.Razorpay) {
      setStep('idle');
      setErrorMessage(
        'Could not load Razorpay Checkout. Please check your internet connection or disable ad blockers and try again.'
      );
      return;
    }

    const { keyId, orderId, amountPaise, currency } = orderRes.checkoutData;

    try {
      setStep('checkout_open');
      const rzp = new window.Razorpay({
        key: keyId,
        amount: amountPaise,
        currency,
        name: 'ClickBarry',
        description: 'Seller Lifetime Membership Pass (₹999 One-Time)',
        order_id: orderId,
        prefill: {
          name: name.trim() || profile?.full_name || '',
          email: email.trim() || user?.email || ''
        },
        notes: {
          seller_id: user?.id || ''
        },
        theme: {
          color: '#ec4899'
        },
        modal: {
          ondismiss: () => {
            setStep('idle');
            setErrorMessage(
              'Checkout window was closed before completing payment. Your Seller Membership remains inactive until ₹999 is verified.'
            );
          }
        },
        handler: async (response: {
          razorpay_order_id?: string;
          razorpay_payment_id?: string;
          razorpay_signature?: string;
        }) => {
          if (
            !response?.razorpay_order_id ||
            !response?.razorpay_payment_id ||
            !response?.razorpay_signature
          ) {
            setStep('idle');
            setErrorMessage('Razorpay returned an incomplete payment response.');
            return;
          }

          setStep('verifying');
          setErrorMessage(null);

          const verifyRes = await verifyAndActivatePayment({
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature
          });

          setStep('idle');

          if (verifyRes.success) {
            setSuccessMessage(
              verifyRes.message || '₹999 payment verified! Your Seller Lifetime Membership is now ACTIVE.'
            );
          } else {
            setErrorMessage(verifyRes.error || verifyRes.message || 'Server payment verification failed.');
          }
        }
      });

      rzp.on('payment.failed', (resp: any) => {
        const desc =
          resp?.error?.description ||
          resp?.error?.reason ||
          'Payment failed or was declined. Your Seller Membership was not activated.';
        const failedOrderId = resp?.error?.metadata?.order_id || orderId;
        const failedPayId = resp?.error?.metadata?.payment_id || undefined;
        setStep('idle');
        setErrorMessage(desc);
        recordFailedAttempt({
          razorpay_order_id: failedOrderId,
          razorpay_payment_id: failedPayId,
          error_description: desc
        }).catch(() => {});
      });

      rzp.open();
    } catch (err: any) {
      setStep('idle');
      setErrorMessage(err?.message || 'Unable to launch Razorpay Checkout.');
    }
  };

  const handleRefreshStatus = async () => {
    if (isBusy) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setStep('syncing');
    const res = await reconcilePendingOrder(membershipPayment?.razorpayOrderId);
    setStep('idle');
    if (res.success) {
      setSuccessMessage(res.message);
    } else if (res.error) {
      setErrorMessage(res.error);
    }
  };

  const statusBadgeClass =
    isLifetimeSeller || membershipStatus === 'active'
      ? 'text-emerald-300 bg-emerald-500/20 border-emerald-500/40'
      : membershipStatus === 'failed' || membershipStatus === 'refunded'
      ? 'text-red-300 bg-red-500/20 border-red-500/40'
      : 'text-amber-300 bg-amber-500/20 border-amber-500/40';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="w-full max-w-xl rounded-3xl bg-[#120a2e] border border-purple-800/80 shadow-2xl p-6 sm:p-8 space-y-6 relative overflow-hidden max-h-[95vh] overflow-y-auto">
        <div className="absolute -top-12 -right-12 w-40 h-40 bg-pink-600/20 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-12 -left-12 w-40 h-40 bg-purple-600/20 rounded-full blur-3xl pointer-events-none" />

        {/* Header */}
        <div className="flex items-start justify-between relative z-10">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-widest text-pink-400 bg-pink-500/20 border border-pink-500/40 px-3 py-0.5 rounded-full flex items-center gap-1">
                <Sparkles className="w-3 h-3" />
                Lifetime Seller Pass
              </span>
              <span className={`text-[11px] font-bold border px-2.5 py-0.5 rounded-full ${statusBadgeClass}`}>
                Status: {membershipStatusLabel}
              </span>
              {isTestMode && (
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-300 bg-cyan-500/15 border border-cyan-500/40 px-2.5 py-0.5 rounded-full">
                  Test Mode
                </span>
              )}
            </div>
            <h3 className="text-2xl font-black text-white tracking-tight">
              Seller Lifetime Membership (₹999)
            </h3>
            <p className="text-xs text-slate-300">
              One-time payment of ₹999 INR via Razorpay. Unlocks your Seller Dashboard &amp; product publishing permanently after server payment verification.
            </p>
          </div>
          <button
            onClick={() => {
              if (step !== 'verifying') closeCheckout();
            }}
            disabled={step === 'verifying'}
            className="text-slate-400 hover:text-white p-1.5 rounded-xl hover:bg-white/5 cursor-pointer transition-colors disabled:opacity-50"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Plan Value Breakdown */}
        <div className="p-4 rounded-2xl bg-[#1a0f44] border border-purple-700/60 space-y-3 relative z-10">
          <div className="flex items-baseline justify-between border-b border-purple-800/60 pb-3">
            <div>
              <span className="font-extrabold text-sm text-white block">One-Time Lifetime Membership</span>
              <span className="text-[11px] text-pink-300">No monthly subscription • No recurring billing</span>
            </div>
            <div className="text-right">
              <span className="text-3xl font-black text-emerald-400">₹999</span>
              <span className="text-[10px] text-slate-400 block font-mono">INR (One-Time)</span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1 text-slate-200">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Unlock Full Seller Dashboard &amp; Publishing</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Real-time Product, Clicks &amp; Sales Analytics</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Verified Creator Profile &amp; Payout Ledger</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Access to ClickBarry Affiliate Army</span>
            </div>
          </div>
        </div>

        {/* Gateway / Verification Notice */}
        {isLifetimeSeller ? (
          <div className="p-4 rounded-2xl bg-emerald-950/50 border border-emerald-500/50 flex items-start gap-3 text-xs text-emerald-100 relative z-10">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <span className="font-bold text-emerald-300 block">
                Your Seller Lifetime Membership is Active
              </span>
              <p className="text-slate-300 leading-relaxed">
                Verified ₹999 Razorpay payment confirmed on your account. Your Seller Dashboard and product submission tools are unlocked.
              </p>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-2xl bg-purple-950/50 border border-pink-500/40 flex items-start gap-3 text-xs text-slate-200 relative z-10">
            <ShieldCheck className="w-5 h-5 text-pink-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <span className="font-bold text-pink-300 block">
                Razorpay Secure Checkout — Server-Verified Activation
              </span>
              <p className="text-slate-300 leading-relaxed">
                Supports UPI, Credit/Debit Cards, NetBanking &amp; Wallets. Your Seller Membership activates only after Razorpay confirms ₹999 payment capture with our server.
              </p>
            </div>
          </div>
        )}

        {/* Success Banner */}
        {successMessage && (
          <div className="p-3.5 rounded-2xl bg-emerald-950/60 border border-emerald-500/60 flex items-start gap-2.5 text-xs text-emerald-100 relative z-10">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed font-semibold">{successMessage}</span>
          </div>
        )}

        {/* Error Banner */}
        {errorMessage && (
          <div className="p-3.5 rounded-2xl bg-red-950/60 border border-red-500/60 flex items-start gap-2.5 text-xs text-red-100 relative z-10">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{errorMessage}</span>
          </div>
        )}

        {/* Affiliate Free Notice */}
        <div className="p-3 rounded-xl bg-purple-950/40 border border-purple-800/60 flex items-center gap-2 text-xs text-slate-300 relative z-10">
          <Info className="w-4 h-4 text-indigo-400 shrink-0" />
          <span>
            <strong>Note for Affiliates:</strong> Affiliate registration and promotion are <strong>100% FREE</strong> forever.
          </span>
        </div>

        {/* Billing Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs relative z-10">
          <div>
            <label className="font-bold text-slate-300 block mb-1">Seller Full Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={isLifetimeSeller || isBusy}
              placeholder="Your full name"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#160d3d] border border-purple-800 text-white placeholder-slate-500 focus:outline-none focus:border-pink-500 disabled:opacity-60"
            />
          </div>
          <div>
            <label className="font-bold text-slate-300 block mb-1">Billing Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={isLifetimeSeller || isBusy}
              placeholder="seller@example.com"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#160d3d] border border-purple-800 text-white placeholder-slate-500 focus:outline-none focus:border-pink-500 disabled:opacity-60"
            />
          </div>
        </div>

        {/* Razorpay Checkout Action */}
        <div className="space-y-2.5 relative z-10 pt-1">
          {isLifetimeSeller ? (
            <button
              type="button"
              onClick={() => {
                closeCheckout();
                onSuccessRedirect?.();
              }}
              className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-emerald-600/25"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Continue to Unlocked Seller Dashboard</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePayWithRazorpay}
              disabled={isBusy}
              className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-pink-500 via-rose-500 to-pink-600 hover:from-pink-600 hover:to-rose-700 text-white font-extrabold text-sm shadow-lg shadow-pink-600/30 flex items-center justify-center gap-2 cursor-pointer transition-all disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isBusy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    {step === 'creating_order'
                      ? 'Creating Secure Razorpay Order...'
                      : step === 'checkout_open'
                      ? 'Complete Payment in Razorpay Window...'
                      : step === 'verifying'
                      ? 'Verifying ₹999 Payment with Server...'
                      : 'Refreshing Membership Status...'}
                  </span>
                </>
              ) : (
                <>
                  <CreditCard className="w-4 h-4" />
                  <span>
                    {membershipStatus === 'failed' || errorMessage
                      ? 'Retry ₹999 with Razorpay'
                      : 'Pay ₹999 with Razorpay'}
                  </span>
                </>
              )}
            </button>
          )}

          {!isLifetimeSeller && membershipPayment && (
            <button
              type="button"
              onClick={handleRefreshStatus}
              disabled={isBusy}
              className="w-full py-2 rounded-xl bg-[#1b1046] hover:bg-[#24165c] border border-purple-800/70 text-slate-300 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${step === 'syncing' ? 'animate-spin' : ''}`} />
              <span>Already Paid? Refresh Verification Status</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-purple-900/60 text-[11px] text-slate-400 relative z-10">
          <div className="flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-emerald-400" />
            <span>HMAC-SHA256 &amp; Razorpay API Verified</span>
          </div>
          <span>One-Time ₹999 INR</span>
        </div>
      </div>
    </div>
  );
};
