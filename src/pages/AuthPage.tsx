import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  LogIn,
  UserPlus,
  ShieldCheck,
  Loader2,
  KeyRound,
  CheckCircle2,
  X,
} from 'lucide-react';
import { sendPasswordResetEmail } from 'firebase/auth';
import { auth } from '../lib/firebase';
import { ClickbarryLogo } from '../components/ClickbarryLogo';
import { useSellerPlatform } from '../context/SellerPlatformContext';

export const AuthPage: React.FC<{ initialView?: 'choose' | 'login' }> = ({
  initialView = 'choose',
}) => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { currentSeller, loginSeller } = useSellerPlatform();

  const queryMode = searchParams.get('mode');
  const [view, setView] = useState<'choose' | 'login'>(
    queryMode === 'login' ? 'login' : initialView
  );

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Forgot Password modal state
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetError, setResetError] = useState('');
  const [resetSuccess, setResetSuccess] = useState('');
  const [isSendingReset, setIsSendingReset] = useState(false);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError('');
    if (!email.trim() || !password) {
      setError('Please enter both your registered email address and password.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await loginSeller(email, password);
      if (!res.success) {
        setError(res.error || 'Unable to sign in.');
        return;
      }
      navigate('/dashboard', { replace: true });
    } finally {
      setIsSubmitting(false);
    }
  };

  const openResetModal = () => {
    setResetEmail(email.trim());
    setResetError('');
    setResetSuccess('');
    setResetModalOpen(true);
  };

  const handlePasswordResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSendingReset) return;
    setResetError('');
    setResetSuccess('');

    const cleanEmail = resetEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setResetError('Please enter a valid registered email address.');
      return;
    }

    setIsSendingReset(true);
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setResetSuccess(
        'Password reset link sent! Please check your email inbox (and spam folder) to reset your password.'
      );
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/user-not-found') {
        setResetError(
          'No seller account found with this email address. Please verify the email or register a new seller account.'
        );
      } else if (code === 'auth/invalid-email') {
        setResetError('Please enter a valid email address.');
      } else if (code === 'auth/too-many-requests') {
        setResetError(
          'Too many reset attempts detected. Please wait a few minutes before trying again.'
        );
      } else {
        setResetError(
          err instanceof Error && err.message
            ? err.message
            : 'Unable to send password reset email right now. Please try again.'
        );
      }
    } finally {
      setIsSendingReset(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#202124] flex flex-col">
      {/* Minimal Header */}
      <header className="h-16 bg-white border-b border-[#E8EAED] px-4 sm:px-6 flex items-center justify-between">
        <ClickbarryLogo onClick={() => navigate('/')} />
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5F6368] hover:text-[#202124] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Home</span>
        </button>
      </header>

      {/* Centered Google-style Auth Card */}
      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-[460px] bg-white rounded-2xl border border-[#DADCE0] shadow-[0_2px_10px_rgba(32,33,36,0.06)] p-7 sm:p-8 space-y-6">
          {/* Card Header */}
          <div className="text-center space-y-2">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#E8F0FE] text-[#1967D2] text-xs font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Strictly for Verified Sellers</span>
            </div>
            <h1 className="font-display text-2xl font-bold text-[#202124] tracking-tight">
              {view === 'choose' ? 'Welcome to Clickbarry Sellers' : 'Seller Account Login'}
            </h1>
            <p className="text-sm text-[#5F6368]">
              {view === 'choose'
                ? 'Choose how you want to access your Clickbarry Seller workspace.'
                : 'Sign in with your verified seller email and password.'}
            </p>
          </div>

          {/* Active Session Shortcut if already logged in */}
          {currentSeller?.isActivated && (
            <div className="rounded-xl bg-[#E6F4EA] border border-[#CEEAD6] p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[#137333]">Signed in as Verified Seller</p>
                <p className="text-sm font-medium text-[#202124] truncate">
                  {currentSeller.firstName} {currentSeller.surname}
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/dashboard')}
                className="px-3.5 py-2 rounded-lg bg-[#1E8E3E] hover:bg-[#137333] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                Open Dashboard
              </button>
            </div>
          )}

          {view === 'choose' ? (
            <div className="space-y-3.5">
              {/* Login Option */}
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setView('login');
                }}
                className="w-full text-left rounded-xl border border-[#DADCE0] hover:border-[#1A73E8] hover:bg-[#F8F9FA] p-5 transition-colors flex items-center justify-between gap-4 group cursor-pointer"
              >
                <div className="flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded-lg bg-[#E8F0FE] text-[#1A73E8] flex items-center justify-center shrink-0">
                    <LogIn className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="font-display text-base font-bold text-[#202124] group-hover:text-[#1A73E8]">
                      Login
                    </p>
                    <p className="text-xs text-[#5F6368] mt-0.5 leading-relaxed">
                      Already an activated seller? Access your affiliate links, 30-day sales tracker, and referral wallet.
                    </p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-[#5F6368] group-hover:text-[#1A73E8] shrink-0" />
              </button>

              {/* Register Option */}
              <button
                type="button"
                onClick={() => navigate('/register')}
                className="w-full text-left rounded-xl border border-[#DADCE0] hover:border-[#1A73E8] hover:bg-[#F8F9FA] p-5 transition-colors flex items-center justify-between gap-4 group cursor-pointer"
              >
                <div className="flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded-lg bg-[#1A73E8] text-white flex items-center justify-center shrink-0">
                    <UserPlus className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="font-display text-base font-bold text-[#202124] group-hover:text-[#1A73E8]">
                      Register
                    </p>
                    <p className="text-xs text-[#5F6368] mt-0.5 leading-relaxed">
                      New seller? Complete 3-step verification &amp; ₹999 lifetime activation with 30-day sales tracking.
                    </p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-[#5F6368] group-hover:text-[#1A73E8] shrink-0" />
              </button>
            </div>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-4" noValidate>
              <div>
                <label
                  htmlFor="seller-login-email"
                  className="block text-xs font-semibold text-[#202124] mb-1.5"
                >
                  Email Address
                </label>
                <input
                  id="seller-login-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="seller@company.com"
                  autoComplete="email"
                  className="w-full h-11 px-3.5 rounded-lg border border-[#DADCE0] bg-white text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                />
              </div>

              <div>
                <label
                  htmlFor="seller-login-password"
                  className="block text-xs font-semibold text-[#202124] mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="seller-login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    autoComplete="current-password"
                    className="w-full h-11 pl-3.5 pr-10 rounded-lg border border-[#DADCE0] bg-white text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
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
                <div className="mt-1.5 flex justify-end">
                  <button
                    type="button"
                    onClick={openResetModal}
                    className="text-xs font-semibold text-[#1A73E8] hover:underline cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                </div>
              </div>

              {error && (
                <div className="rounded-lg bg-[#FCE8E6] border border-[#FAD2CF] px-3.5 py-2.5 text-xs font-medium text-[#D93025]">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full h-11 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:opacity-70 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Signing In...</span>
                  </>
                ) : (
                  <>
                    <span>Sign In to Dashboard</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <div className="pt-2 border-t border-[#E8EAED] flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setView('choose');
                  }}
                  className="text-[#5F6368] hover:text-[#202124] font-medium cursor-pointer"
                >
                  ← Back to options
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/register')}
                  className="text-[#1A73E8] font-semibold hover:underline cursor-pointer"
                >
                  Create new Seller account
                </button>
              </div>
            </form>
          )}
        </div>
      </main>

      {/* Forgot Password Modal */}
      {resetModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#202124]/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="forgot-password-title"
        >
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#DADCE0] shadow-xl p-6 sm:p-7 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#E8F0FE] border border-[#D2E3FC] text-[#1A73E8] flex items-center justify-center shrink-0">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="forgot-password-title"
                    className="font-display text-lg font-bold text-[#202124]"
                  >
                    Reset Your Password
                  </h2>
                  <p className="text-xs text-[#5F6368]">
                    We&apos;ll email you a secure Firebase password reset link
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setResetModalOpen(false)}
                aria-label="Close password reset dialog"
                className="p-1.5 rounded-lg text-[#5F6368] hover:bg-[#F1F3F4] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePasswordResetSubmit} className="space-y-4" noValidate>
              <div>
                <label
                  htmlFor="reset-seller-email"
                  className="block text-xs font-semibold text-[#202124] mb-1.5"
                >
                  Registered Email Address
                </label>
                <input
                  id="reset-seller-email"
                  type="email"
                  value={resetEmail}
                  onChange={(e) => {
                    setResetEmail(e.target.value);
                    if (resetError) setResetError('');
                    if (resetSuccess) setResetSuccess('');
                  }}
                  placeholder="seller@company.com"
                  autoComplete="email"
                  autoFocus
                  className="w-full h-11 px-3.5 rounded-lg border border-[#DADCE0] bg-white text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                />
              </div>

              {resetError && (
                <div className="rounded-lg bg-[#FCE8E6] border border-[#FAD2CF] px-3.5 py-2.5 text-xs font-medium text-[#D93025]">
                  {resetError}
                </div>
              )}

              {resetSuccess && (
                <div className="rounded-lg bg-[#E6F4EA] border border-[#CEEAD6] px-3.5 py-2.5 flex items-start gap-2.5 text-xs font-medium text-[#137333]">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{resetSuccess}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setResetModalOpen(false)}
                  className="h-10 px-4 rounded-lg border border-[#DADCE0] text-sm font-medium text-[#202124] hover:bg-[#F8F9FA] cursor-pointer"
                >
                  {resetSuccess ? 'Back to Login' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={isSendingReset}
                  className="h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:opacity-65 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  {isSendingReset && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Send Password Reset Link</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
