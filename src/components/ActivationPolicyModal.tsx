import React, { useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Lock,
  Loader2,
  X,
  ArrowRight,
} from 'lucide-react';

interface ActivationPolicyModalProps {
  isOpen: boolean;
  sellerName: string;
  sellerEmail: string;
  onClose?: () => void;
  onConfirmPayment: () => Promise<{ success: boolean; error?: string }>;
  onComplete: () => void;
}

export const ActivationPolicyModal: React.FC<ActivationPolicyModalProps> = ({
  isOpen,
  sellerName,
  sellerEmail,
  onClose,
  onConfirmPayment,
  onComplete,
}) => {
  const [agreed, setAgreed] = useState(false);
  const [paymentStage, setPaymentStage] = useState<'idle' | 'processing' | 'success'>('idle');
  const [validationError, setValidationError] = useState('');

  if (!isOpen) return null;

  const handlePayClick = async () => {
    if (!agreed) {
      setValidationError(
        'Please confirm that you agree to the Terms, Sales Guarantee & Strict Content Policy.'
      );
      return;
    }
    setValidationError('');
    setPaymentStage('processing');

    await new Promise((resolve) => window.setTimeout(resolve, 650));
    const result = await onConfirmPayment();
    if (!result.success) {
      setPaymentStage('idle');
      setValidationError(result.error || 'Could not complete seller activation. Please try again.');
      return;
    }

    setPaymentStage('success');
    window.setTimeout(() => {
      onComplete();
    }, 850);
  };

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
                Payment Verified — ₹999 Lifetime Access Active
              </h3>
              <p className="text-sm text-[#5F6368] max-w-sm mx-auto">
                Your Verified Seller badge and 30-day sales guarantee window are now live. Redirecting to your Seller Dashboard...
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
                    Includes verified seller status, unlimited legitimate link publishing, and referral rewards.
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <span className="font-mono-tabular text-2xl font-bold text-[#1A73E8]">₹999</span>
                  <span className="block text-[11px] font-medium text-[#5F6368]">INR • One-time</span>
                </div>
              </div>

              {/* Warning Box (Amber hairline all-around border) */}
              <div className="rounded-xl bg-[#FEF7E0] border border-[#F29900]/45 p-4 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-[#B06000] shrink-0 mt-0.5" />
                <div className="text-[13px] leading-relaxed text-[#202124]">
                  <span className="font-semibold text-[#B06000]">Strict Content Policy:</span>{' '}
                  You can promote any legitimate affiliate link EXCEPT adult or sexual products. Listing any sexual or adult product will result in an immediate and PERMANENT account ban without refund.
                </div>
              </div>

              {/* Guarantee Box (Green hairline all-around border) */}
              <div className="rounded-xl bg-[#E6F4EA] border border-[#1E8E3E]/35 p-4 flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-[#1E8E3E] shrink-0 mt-0.5" />
                <div className="text-[13px] leading-relaxed text-[#202124]">
                  <span className="font-semibold text-[#137333]">1st-Month Sales Guarantee:</span>{' '}
                  New sellers get a guarantee of 5 to 10 sales within their first 30 days. If you get fewer than 5 sales within 1 month, your ₹999 subscription fee will be automatically refunded.
                </div>
              </div>

              {/* Mandatory Checkbox */}
              <label className="flex items-start gap-3 p-3.5 rounded-xl border border-[#DADCE0] hover:bg-[#F8F9FA] transition-colors cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={agreed}
                  disabled={paymentStage === 'processing'}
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
                <p className="text-xs font-medium text-[#D93025] bg-[#FCE8E6] border border-[#FAD2CF] rounded-lg px-3 py-2">
                  {validationError}
                </p>
              )}

              {/* Primary Payment Action */}
              <button
                type="button"
                onClick={handlePayClick}
                disabled={paymentStage === 'processing'}
                className="w-full h-12 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:opacity-70 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors shadow-[0_1px_2px_rgba(26,115,232,0.3)] cursor-pointer"
              >
                {paymentStage === 'processing' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Processing ₹999 Activation...</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4" />
                    <span>Pay ₹999 &amp; Access Dashboard</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <p className="text-[11px] text-center text-[#5F6368]">
                256-bit encrypted checkout • Lifetime seller access activates immediately upon verification
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
