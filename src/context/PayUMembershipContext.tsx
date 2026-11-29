import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { MembershipStatus, SellerMembershipPayment } from '../types';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';
import { useProducts } from './ProductContext';
import { useReferrals } from './ReferralContext';

export interface RazorpayOrderData {
  keyId: string;
  orderId: string;
  amount: number;
  amountPaise: number;
  currency: string;
  sellerId: string;
  reusedOrder?: boolean;
}

export interface RazorpayVerifyPayload {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

// Keep legacy exported aliases so existing imports never break
export type PayUInitiateParams = {
  firstname?: string;
  email?: string;
  phone?: string;
  productinfo?: string;
};
export type PayUCheckoutData = RazorpayOrderData;

interface PayUMembershipContextType {
  isLifetimeSeller: boolean;
  membershipStatus: MembershipStatus;
  membershipStatusLabel: 'Payment Pending' | 'Active' | 'Failed' | 'Refunded';
  isPaymentGatewayEnabled: boolean;
  membershipPayment: SellerMembershipPayment | null;
  isLoading: boolean;

  isCheckoutOpen: boolean;
  openCheckout: () => void;
  closeCheckout: () => void;

  initiatePayment: (params?: PayUInitiateParams) => Promise<{
    success: boolean;
    checkoutData?: RazorpayOrderData;
    alreadyPaid?: boolean;
    error?: string;
  }>;
  verifyAndActivatePayment: (payload: RazorpayVerifyPayload) => Promise<{
    success: boolean;
    message: string;
    payment?: SellerMembershipPayment;
    error?: string;
  }>;

  allMembershipPayments: SellerMembershipPayment[];
  refreshPayments: () => Promise<void>;
  syncMembershipState: () => Promise<void>;
}

const PAYMENT_GATEWAY_ENABLED = true;

const PayUMembershipContext = createContext<PayUMembershipContextType | undefined>(undefined);

async function extractEdgeError(error: any, fallback: string): Promise<{ message: string; payload?: any }> {
  try {
    if (error?.context && typeof error.context.json === 'function') {
      const parsed = await error.context.json();
      if (parsed?.error) {
        return { message: String(parsed.error), payload: parsed };
      }
      return { message: fallback, payload: parsed };
    }
  } catch {}
  return { message: error?.message || fallback };
}

export const PayUMembershipProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, profile, role, refreshProfile } = useAuth();
  const { showToast } = useProducts();
  const { refreshReferrals } = useReferrals();

  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [payments, setPayments] = useState<SellerMembershipPayment[]>([]);

  // Fetch only real payment records from Supabase (zero seed/fake records)
  const loadPayments = useCallback(async () => {
    setIsLoading(true);
    if (!supabase || !user) {
      setPayments([]);
      setIsLoading(false);
      return;
    }

    try {
      const query =
        role === 'admin'
          ? supabase.from('seller_membership_payments').select('*').order('created_at', { ascending: false })
          : supabase
              .from('seller_membership_payments')
              .select('*')
              .eq('seller_id', user.id)
              .order('created_at', { ascending: false });

      const { data, error } = await query;

      if (data && !error) {
        const mapped: SellerMembershipPayment[] = data.map((d: any) => {
          const verifiedFlag = Boolean(d.signature_verified ?? d.hash_verified);
          const orderId = d.razorpay_order_id || d.gateway_order_id || d.txnid || undefined;
          const paymentId = d.razorpay_payment_id || d.gateway_payment_id || d.payu_id || undefined;
          const method = d.gateway_method || d.payment_mode || undefined;
          const rrn = d.bank_rrn || d.bank_ref_num || undefined;
          const amountNum = Number(d.amount ?? 999);
          const amountPaiseNum =
            d.amount_paise !== undefined && d.amount_paise !== null
              ? Number(d.amount_paise)
              : Math.round(amountNum * 100);

          return {
            id: d.id,
            sellerId: d.seller_id,
            sellerEmail: d.seller_email,
            sellerName: d.seller_name,
            paymentGateway: d.payment_gateway || 'razorpay',
            txnid: d.txnid || orderId,
            payuId: d.payu_id || paymentId,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            gatewayOrderId: d.gateway_order_id || orderId,
            gatewayPaymentId: d.gateway_payment_id || paymentId,
            amount: amountNum,
            amountPaise: amountPaiseNum,
            currency: (d.currency || 'INR').toUpperCase(),
            status: d.status,
            paymentMode: method,
            gatewayMethod: method,
            bankRefNum: rrn,
            bankRrn: rrn,
            hashVerified: verifiedFlag,
            signatureVerified: verifiedFlag,
            verificationSource: d.verification_source || undefined,
            failureReason: d.failure_reason || undefined,
            refundId: d.refund_id || undefined,
            verifiedAt: d.verified_at || undefined,
            membershipActivatedAt: d.membership_activated_at || undefined,
            refundedAt: d.refunded_at || undefined,
            createdAt: d.created_at,
            updatedAt: d.updated_at
          };
        });
        setPayments(mapped);
      } else {
        setPayments([]);
      }
    } catch {
      setPayments([]);
    } finally {
      setIsLoading(false);
    }
  }, [user, role]);

  useEffect(() => {
    loadPayments();
  }, [loadPayments]);

  const syncMembershipState = useCallback(async () => {
    await Promise.all([loadPayments(), refreshProfile(), refreshReferrals()]);
  }, [loadPayments, refreshProfile, refreshReferrals]);

  // Check if current user has a genuinely server-verified Lifetime Seller Membership
  const currentMembership = useMemo(() => {
    if (!user) {
      return {
        isLifetimeSeller: false,
        membershipStatus: 'none' as MembershipStatus,
        membershipStatusLabel: 'Payment Pending' as const,
        payment: null as SellerMembershipPayment | null
      };
    }

    const userPayments = payments.filter(
      (p) => p.sellerId === user.id || p.sellerEmail?.toLowerCase() === user.email?.toLowerCase()
    );
    const latestPayment = userPayments[0] || null;

    const verifiedPayment = userPayments.find(
      (p) =>
        (p.status === 'captured' || p.status === 'success') &&
        p.signatureVerified &&
        p.amount === 999 &&
        (p.amountPaise === undefined || p.amountPaise === 99900)
    );

    if (profile?.subscription_status === 'refunded' || (latestPayment?.status === 'refunded' && !verifiedPayment)) {
      return {
        isLifetimeSeller: false,
        membershipStatus: 'refunded' as MembershipStatus,
        membershipStatusLabel: 'Refunded' as const,
        payment: latestPayment
      };
    }

    if (profile?.subscription_status === 'active' && (profile?.seller_verified || verifiedPayment)) {
      return {
        isLifetimeSeller: true,
        membershipStatus: 'active' as MembershipStatus,
        membershipStatusLabel: 'Active' as const,
        payment: verifiedPayment || latestPayment
      };
    }

    if (verifiedPayment) {
      return {
        isLifetimeSeller: true,
        membershipStatus: 'active' as MembershipStatus,
        membershipStatusLabel: 'Active' as const,
        payment: verifiedPayment
      };
    }

    if (
      profile?.subscription_status === 'failed' ||
      latestPayment?.status === 'failed' ||
      latestPayment?.status === 'cancelled'
    ) {
      return {
        isLifetimeSeller: false,
        membershipStatus: 'failed' as MembershipStatus,
        membershipStatusLabel: 'Failed' as const,
        payment: latestPayment
      };
    }

    const pendingStatus: MembershipStatus =
      profile?.subscription_status === 'pending' ||
      latestPayment?.status === 'created' ||
      latestPayment?.status === 'pending' ||
      latestPayment?.status === 'authorized'
        ? 'pending'
        : 'none';

    return {
      isLifetimeSeller: false,
      membershipStatus: pendingStatus,
      membershipStatusLabel: 'Payment Pending' as const,
      payment: latestPayment
    };
  }, [user, profile, payments]);

  // Step 1: Create server-authoritative ₹999 (99900 paise INR) Razorpay order via Edge Function
  const initiatePayment = async (): Promise<{
    success: boolean;
    checkoutData?: RazorpayOrderData;
    alreadyPaid?: boolean;
    error?: string;
  }> => {
    if (!supabase || !user) {
      const msg = 'Please sign in as a Seller to complete the ₹999 Lifetime Pass payment.';
      showToast(msg, 'error');
      return { success: false, error: msg };
    }

    if (role !== 'seller') {
      const msg = 'Only Seller accounts require the ₹999 Lifetime Pass. Affiliate accounts are 100% free.';
      showToast(msg, 'info');
      return { success: false, error: msg };
    }

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken) {
        const msg = 'Your login session expired. Please sign in again.';
        showToast(msg, 'error');
        return { success: false, error: msg };
      }

      const { data, error } = await supabase.functions.invoke('razorpay-create-order', {
        body: {},
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      });

      if (error) {
        const { message, payload } = await extractEdgeError(error, 'Could not create Razorpay order.');
        if (payload?.already_paid) {
          await syncMembershipState();
          return { success: false, alreadyPaid: true, error: message };
        }
        showToast(message, 'error');
        return { success: false, error: message };
      }

      if (!data?.success || !data?.order_id || !data?.key_id || Number(data?.amount_paise) !== 99900) {
        const msg = data?.error || 'Invalid order response from payment server.';
        showToast(msg, 'error');
        return { success: false, error: msg };
      }

      loadPayments().catch(() => {});

      return {
        success: true,
        checkoutData: {
          keyId: String(data.key_id),
          orderId: String(data.order_id),
          amount: Number(data.amount || 999),
          amountPaise: Number(data.amount_paise),
          currency: String(data.currency || 'INR'),
          sellerId: String(data.seller_id || user.id),
          reusedOrder: Boolean(data.reused_order)
        }
      };
    } catch (err: any) {
      const msg = err?.message || 'Unable to reach Razorpay order server.';
      showToast(msg, 'error');
      return { success: false, error: msg };
    }
  };

  // Step 2: Verify HMAC-SHA256 signature & live Razorpay API payment status strictly on server
  const verifyAndActivatePayment = async (
    payload: RazorpayVerifyPayload
  ): Promise<{
    success: boolean;
    message: string;
    payment?: SellerMembershipPayment;
    error?: string;
  }> => {
    if (!supabase || !user) {
      const msg = 'Authentication session required for server payment verification.';
      showToast(msg, 'error');
      return { success: false, message: msg, error: msg };
    }

    if (!payload?.razorpay_order_id || !payload?.razorpay_payment_id || !payload?.razorpay_signature) {
      const msg = 'Incomplete Razorpay payment response.';
      showToast(msg, 'error');
      return { success: false, message: msg, error: msg };
    }

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken) {
        const msg = 'Your session expired before verification completed. Please refresh status after signing in.';
        showToast(msg, 'error');
        return { success: false, message: msg, error: msg };
      }

      const { data, error } = await supabase.functions.invoke('razorpay-verify-payment', {
        body: {
          razorpay_order_id: payload.razorpay_order_id,
          razorpay_payment_id: payload.razorpay_payment_id,
          razorpay_signature: payload.razorpay_signature
        },
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      });

      if (error) {
        const { message } = await extractEdgeError(error, 'Server payment verification failed.');
        showToast(message, 'error');
        await loadPayments();
        return { success: false, message, error: message };
      }

      if (!data?.success) {
        const msg = data?.error || 'Payment could not be verified by the server.';
        showToast(msg, 'error');
        await loadPayments();
        return { success: false, message: msg, error: msg };
      }

      // Only AFTER server confirmation: reload profile, payment records, and referral status
      await syncMembershipState();

      const successMsg =
        '₹999 payment verified! Your Seller Lifetime Membership is now ACTIVE.';
      showToast(successMsg, 'success');

      return {
        success: true,
        message: successMsg
      };
    } catch (err: any) {
      const msg = err?.message || 'Unexpected error during payment verification.';
      showToast(msg, 'error');
      return { success: false, message: msg, error: msg };
    }
  };

  return (
    <PayUMembershipContext.Provider
      value={{
        isLifetimeSeller: currentMembership.isLifetimeSeller,
        membershipStatus: currentMembership.membershipStatus,
        membershipStatusLabel: currentMembership.membershipStatusLabel,
        isPaymentGatewayEnabled: PAYMENT_GATEWAY_ENABLED,
        membershipPayment: currentMembership.payment,
        isLoading,
        isCheckoutOpen,
        openCheckout: () => {
          if (role === 'affiliate') {
            showToast(
              'Affiliate accounts are 100% FREE — Seller Membership is never required for Affiliates.',
              'info'
            );
            return;
          }
          setIsCheckoutOpen(true);
        },
        closeCheckout: () => setIsCheckoutOpen(false),
        initiatePayment,
        verifyAndActivatePayment,
        allMembershipPayments: payments,
        refreshPayments: loadPayments,
        syncMembershipState
      }}
    >
      {children}
    </PayUMembershipContext.Provider>
  );
};

export const usePayUMembership = () => {
  const context = useContext(PayUMembershipContext);
  if (!context) {
    throw new Error('usePayUMembership must be used within a PayUMembershipProvider');
  }
  return context;
};

export const useRazorpayMembership = usePayUMembership;
