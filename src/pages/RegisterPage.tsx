import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { ClickbarryLogo } from '../components/ClickbarryLogo';
import {
  ActivationPolicyModal,
  VerifiedRazorpayProof,
} from '../components/ActivationPolicyModal';
import { useSellerPlatform } from '../context/SellerPlatformContext';
import {
  BUSINESS_TYPES,
  BusinessType,
  COUNTRY_CODES,
  SELLER_CATEGORIES,
  SellerCategory,
} from '../types/seller';

interface Step1Errors {
  firstName?: string;
  surname?: string;
  email?: string;
  password?: string;
  mobileNumber?: string;
}

interface Step2Errors {
  businessType?: string;
  primaryCategory?: string;
  businessDescription?: string;
}

export const RegisterPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    draft,
    updateDraft,
    isEmailRegistered,
    activateAndRegisterSeller,
    showNotice,
  } = useSellerPlatform();

  const [step, setStep] = useState<1 | 2>(draft.step === 2 ? 2 : 1);
  const [showActivationModal, setShowActivationModal] = useState(draft.step === 3);
  const [showPassword, setShowPassword] = useState(false);

  const [step1Errors, setStep1Errors] = useState<Step1Errors>({});
  const [step2Errors, setStep2Errors] = useState<Step2Errors>({});

  const validateStep1 = (): boolean => {
    const errors: Step1Errors = {};
    if (draft.firstName.trim().length < 2) {
      errors.firstName = 'Enter your first name (minimum 2 characters).';
    }
    if (draft.surname.trim().length < 1) {
      errors.surname = 'Enter your surname.';
    }
    const emailTrimmed = draft.email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      errors.email = 'Enter a valid email address.';
    } else if (isEmailRegistered(emailTrimmed)) {
      errors.email = 'An account with this email already exists. Please sign in instead.';
    }
    if (draft.password.length < 6) {
      errors.password = 'Password must be at least 6 characters long.';
    }
    const digitsOnly = draft.mobileNumber.replace(/\D/g, '');
    if (draft.countryCode === '+91') {
      if (digitsOnly.length !== 10) {
        errors.mobileNumber = 'Enter a valid 10-digit Indian mobile number.';
      }
    } else if (digitsOnly.length < 7 || digitsOnly.length > 15) {
      errors.mobileNumber = 'Enter a valid mobile number (7 to 15 digits).';
    }

    setStep1Errors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleStep1Continue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateStep1()) return;
    updateDraft({ step: 2 });
    setStep(2);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const validateStep2 = (): boolean => {
    const errors: Step2Errors = {};
    if (!draft.businessType) {
      errors.businessType = 'Please select your business type.';
    }
    if (!draft.primaryCategory) {
      errors.primaryCategory = 'Please select your primary product category.';
    }
    if (draft.businessDescription.trim().length < 20) {
      errors.businessDescription =
        'Please describe your affiliate products or audience (at least 20 characters).';
    }
    setStep2Errors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleStep2Continue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateStep2()) return;
    updateDraft({ step: 3 });
    setShowActivationModal(true);
  };

  const handlePaymentConfirmed = async (paymentProof: VerifiedRazorpayProof) => {
    return activateAndRegisterSeller(paymentProof);
  };

  const handleActivationComplete = () => {
    setShowActivationModal(false);
    navigate('/dashboard', { replace: true });
  };

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#202124] flex flex-col">
      {/* Minimal Header */}
      <header className="h-16 bg-white border-b border-[#E8EAED] px-4 sm:px-6 flex items-center justify-between">
        <ClickbarryLogo onClick={() => navigate('/')} />
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('/auth?mode=login')}
            className="text-sm font-medium text-[#1A73E8] hover:underline cursor-pointer"
          >
            Already a seller? Login
          </button>
          <button
            type="button"
            onClick={() => navigate('/auth')}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5F6368] hover:text-[#202124] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Back</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-[580px] space-y-6">
          {/* Clean Stepper */}
          <div className="bg-white rounded-xl border border-[#DADCE0] px-5 py-4 flex items-center justify-between gap-2">
            {[
              { num: 1, label: 'Personal Details' },
              { num: 2, label: 'Business Approval' },
              { num: 3, label: '₹999 Activation' },
            ].map((item, idx) => {
              const currentStepNum = showActivationModal ? 3 : step;
              const isCompleted = currentStepNum > item.num;
              const isActive = currentStepNum === item.num;
              return (
                <React.Fragment key={item.num}>
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center shrink-0 transition-colors ${
                        isCompleted
                          ? 'bg-[#1E8E3E] text-white'
                          : isActive
                          ? 'bg-[#1A73E8] text-white'
                          : 'bg-[#F1F3F4] text-[#5F6368] border border-[#DADCE0]'
                      }`}
                    >
                      {isCompleted ? <Check className="w-4 h-4" /> : item.num}
                    </span>
                    <span
                      className={`text-xs sm:text-sm font-semibold truncate ${
                        isActive || isCompleted ? 'text-[#202124]' : 'text-[#5F6368]'
                      }`}
                    >
                      {item.label}
                    </span>
                  </div>
                  {idx < 2 && <div className="hidden sm:block flex-1 h-px bg-[#DADCE0] mx-2" />}
                </React.Fragment>
              );
            })}
          </div>

          {/* Main Registration Form Card */}
          <div className="bg-white rounded-2xl border border-[#DADCE0] shadow-[0_2px_10px_rgba(32,33,36,0.06)] p-6 sm:p-8">
            {step === 1 ? (
              <form onSubmit={handleStep1Continue} className="space-y-5" noValidate>
                <div className="border-b border-[#E8EAED] pb-4">
                  <p className="text-xs font-semibold text-[#1A73E8] uppercase tracking-wider">
                    Step 1 of 3
                  </p>
                  <h1 className="font-display text-2xl font-bold text-[#202124] mt-1">
                    Personal Seller Details
                  </h1>
                  <p className="text-sm text-[#5F6368] mt-1">
                    Create your verified seller profile. Your email and mobile number are used for payout and refund notifications.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="reg-first-name"
                      className="block text-xs font-semibold text-[#202124] mb-1.5"
                    >
                      First Name *
                    </label>
                    <input
                      id="reg-first-name"
                      type="text"
                      value={draft.firstName}
                      onChange={(e) => {
                        updateDraft({ firstName: e.target.value });
                        if (step1Errors.firstName) {
                          setStep1Errors((prev) => ({ ...prev, firstName: undefined }));
                        }
                      }}
                      placeholder="Rahul"
                      className="w-full h-11 px-3.5 rounded-lg border border-[#DADCE0] text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                    />
                    {step1Errors.firstName && (
                      <p className="text-xs text-[#D93025] mt-1">{step1Errors.firstName}</p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="reg-surname"
                      className="block text-xs font-semibold text-[#202124] mb-1.5"
                    >
                      Surname *
                    </label>
                    <input
                      id="reg-surname"
                      type="text"
                      value={draft.surname}
                      onChange={(e) => {
                        updateDraft({ surname: e.target.value });
                        if (step1Errors.surname) {
                          setStep1Errors((prev) => ({ ...prev, surname: undefined }));
                        }
                      }}
                      placeholder="Sharma"
                      className="w-full h-11 px-3.5 rounded-lg border border-[#DADCE0] text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                    />
                    {step1Errors.surname && (
                      <p className="text-xs text-[#D93025] mt-1">{step1Errors.surname}</p>
                    )}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reg-email"
                    className="block text-xs font-semibold text-[#202124] mb-1.5"
                  >
                    Email Address *
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    value={draft.email}
                    onChange={(e) => {
                      updateDraft({ email: e.target.value });
                      if (step1Errors.email) {
                        setStep1Errors((prev) => ({ ...prev, email: undefined }));
                      }
                    }}
                    placeholder="rahul@company.com"
                    className="w-full h-11 px-3.5 rounded-lg border border-[#DADCE0] text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                  />
                  {step1Errors.email && (
                    <p className="text-xs text-[#D93025] mt-1">{step1Errors.email}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="reg-password"
                    className="block text-xs font-semibold text-[#202124] mb-1.5"
                  >
                    Password *
                  </label>
                  <div className="relative">
                    <input
                      id="reg-password"
                      type={showPassword ? 'text' : 'password'}
                      value={draft.password}
                      onChange={(e) => {
                        updateDraft({ password: e.target.value });
                        if (step1Errors.password) {
                          setStep1Errors((prev) => ({ ...prev, password: undefined }));
                        }
                      }}
                      placeholder="Minimum 6 characters"
                      className="w-full h-11 pl-3.5 pr-10 rounded-lg border border-[#DADCE0] text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#5F6368] hover:text-[#202124] cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {step1Errors.password && (
                    <p className="text-xs text-[#D93025] mt-1">{step1Errors.password}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="reg-mobile"
                    className="block text-xs font-semibold text-[#202124] mb-1.5"
                  >
                    Mobile Number *
                  </label>
                  <div className="flex gap-2.5">
                    <select
                      aria-label="Country code"
                      value={draft.countryCode}
                      onChange={(e) => updateDraft({ countryCode: e.target.value })}
                      className="w-[140px] h-11 px-2.5 rounded-lg border border-[#DADCE0] bg-[#F8F9FA] text-sm font-medium text-[#202124] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 cursor-pointer"
                    >
                      {COUNTRY_CODES.map((c) => {
                        const displayCode = c.code === '+1-CA' ? '+1' : c.code;
                        return (
                          <option key={c.code} value={displayCode}>
                            {c.flag} {displayCode} ({c.country})
                          </option>
                        );
                      })}
                    </select>
                    <input
                      id="reg-mobile"
                      type="tel"
                      inputMode="numeric"
                      value={draft.mobileNumber}
                      onChange={(e) => {
                        updateDraft({ mobileNumber: e.target.value });
                        if (step1Errors.mobileNumber) {
                          setStep1Errors((prev) => ({ ...prev, mobileNumber: undefined }));
                        }
                      }}
                      placeholder={draft.countryCode === '+91' ? '9876543210' : 'Mobile number'}
                      className="flex-1 h-11 px-3.5 rounded-lg border border-[#DADCE0] text-sm font-mono-tabular text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                    />
                  </div>
                  {step1Errors.mobileNumber && (
                    <p className="text-xs text-[#D93025] mt-1">{step1Errors.mobileNumber}</p>
                  )}
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    className="w-full h-11 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <span>Continue</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleStep2Continue} className="space-y-5" noValidate>
                <div className="border-b border-[#E8EAED] pb-4 flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-semibold text-[#1A73E8] uppercase tracking-wider">
                      Step 2 of 3
                    </p>
                    <h1 className="font-display text-2xl font-bold text-[#202124] mt-1">
                      Business Approval Details
                    </h1>
                    <p className="text-sm text-[#5F6368] mt-1">
                      Help us verify your legitimate seller niche prior to ₹999 lifetime activation.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="reg-business-type"
                      className="block text-xs font-semibold text-[#202124] mb-1.5"
                    >
                      Business Type *
                    </label>
                    <select
                      id="reg-business-type"
                      value={draft.businessType}
                      onChange={(e) =>
                        updateDraft({ businessType: e.target.value as BusinessType })
                      }
                      className="w-full h-11 px-3 rounded-lg border border-[#DADCE0] bg-white text-sm text-[#202124] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 cursor-pointer"
                    >
                      {BUSINESS_TYPES.map((bt) => (
                        <option key={bt} value={bt}>
                          {bt}
                        </option>
                      ))}
                    </select>
                    {step2Errors.businessType && (
                      <p className="text-xs text-[#D93025] mt-1">{step2Errors.businessType}</p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="reg-primary-category"
                      className="block text-xs font-semibold text-[#202124] mb-1.5"
                    >
                      Primary Category *
                    </label>
                    <select
                      id="reg-primary-category"
                      value={draft.primaryCategory}
                      onChange={(e) =>
                        updateDraft({ primaryCategory: e.target.value as SellerCategory })
                      }
                      className="w-full h-11 px-3 rounded-lg border border-[#DADCE0] bg-white text-sm text-[#202124] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 cursor-pointer"
                    >
                      {SELLER_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                    {step2Errors.primaryCategory && (
                      <p className="text-xs text-[#D93025] mt-1">{step2Errors.primaryCategory}</p>
                    )}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="reg-business-desc"
                      className="block text-xs font-semibold text-[#202124]"
                    >
                      Business Description *
                    </label>
                    <span className="text-[11px] font-mono-tabular text-[#5F6368]">
                      {draft.businessDescription.trim().length} / 20 min chars
                    </span>
                  </div>
                  <textarea
                    id="reg-business-desc"
                    rows={4}
                    value={draft.businessDescription}
                    onChange={(e) => {
                      updateDraft({ businessDescription: e.target.value });
                      if (step2Errors.businessDescription) {
                        setStep2Errors((prev) => ({ ...prev, businessDescription: undefined }));
                      }
                    }}
                    placeholder="Describe the legitimate affiliate products or brands you promote and your target customers..."
                    className="w-full p-3.5 rounded-lg border border-[#DADCE0] text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 resize-y"
                  />
                  {step2Errors.businessDescription && (
                    <p className="text-xs text-[#D93025] mt-1">
                      {step2Errors.businessDescription}
                    </p>
                  )}
                </div>

                <div className="rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-3.5 flex items-center gap-3 text-xs text-[#5F6368]">
                  <ShieldCheck className="w-4 h-4 text-[#1E8E3E] shrink-0" />
                  <span>
                    Next step opens the mandatory ₹999 Lifetime Seller Activation &amp; Policy confirmation modal before dashboard access.
                  </span>
                </div>

                <div className="pt-2 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      updateDraft({ step: 1 });
                      setStep(1);
                    }}
                    className="h-11 px-5 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#F8F9FA] text-sm font-medium text-[#202124] cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    className="flex-1 h-11 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Lock className="w-4 h-4" />
                    <span>Continue</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </main>

      {/* Step 3: Mandatory Subscription & Policy Popup Modal */}
      <ActivationPolicyModal
        isOpen={showActivationModal}
        sellerName={`${draft.firstName} ${draft.surname}`.trim() || 'New Seller'}
        sellerEmail={draft.email}
        sellerMobile={`${draft.countryCode}${draft.mobileNumber.replace(/\D/g, '')}`}
        onClose={() => {
          setShowActivationModal(false);
          updateDraft({ step: 2 });
        }}
        onErrorToast={(msg) => showNotice(msg, 'error')}
        onConfirmPayment={handlePaymentConfirmed}
        onComplete={handleActivationComplete}
      />
    </div>
  );
};
