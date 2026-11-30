import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import {
  AffiliateWallet,
  WithdrawalRequest,
  WalletLedgerEntry,
  PayoutSettings,
  WalletNotification
} from '../types';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';
import { calculateWithdrawalBreakdown, computeFallbackWalletSummary } from '../lib/fees';

export interface SubmitWithdrawalInput {
  amount: number;
  paymentMethod: 'upi' | 'bank_transfer';
  upiId?: string;
  accountHolderName?: string;
  bankAccountNumber?: string;
  ifscCode?: string;
  bankName?: string;
}

export interface AdminUpdatePayoutInput {
  requestId: string;
  status: 'approved' | 'processing' | 'paid' | 'rejected';
  adminRemarks?: string;
  rejectionReason?: string;
  transactionReference?: string;
  paymentProofUrl?: string;
}

interface WalletContextType {
  wallet: AffiliateWallet;
  myWithdrawals: WithdrawalRequest[];
  ledgerEntries: WalletLedgerEntry[];
  notifications: WalletNotification[];
  unreadNotificationCount: number;
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;
  submitWithdrawalRequest: (input: SubmitWithdrawalInput) => Promise<{ success: boolean; request?: WithdrawalRequest; error?: string }>;
  settings: PayoutSettings;
  updateSettings: (newSettings: Partial<PayoutSettings>) => Promise<{ success: boolean; error?: string }>;
  allWithdrawals: WithdrawalRequest[];
  adminUpdatePayout: (input: AdminUpdatePayoutInput) => Promise<{ success: boolean; error?: string }>;
  creditApprovedCommission: (affiliateId: string, amount: number, orderRef: string) => Promise<{ success: boolean; error?: string }>;
  isLoading: boolean;
  refreshWalletData: () => Promise<void>;
}

const DEFAULT_SETTINGS: PayoutSettings = {
  minWithdrawalAmount: 500,
  maxWithdrawalAmount: 100000,
  withdrawalFeePercentage: 5,
  allowedPaymentMethods: ['upi', 'bank_transfer'],
  processingInfo: 'Withdrawals carry a 5% ClickBarry platform fee and are processed manually by Admin via UPI or NEFT/IMPS within 24-48 business hours.',
  isWithdrawalsEnabled: true
};

const mapDbWithdrawalRow = (r: any, fallbackFeePct: number): WithdrawalRequest => {
  const amt = Number(r.amount);
  const feePct = Number(r.platform_fee_pct ?? fallbackFeePct ?? 5);
  const calc = calculateWithdrawalBreakdown(amt, feePct);
  return {
    id: r.id,
    requestNumber: r.request_number,
    affiliateId: r.affiliate_id,
    amount: amt,
    platformFeePct: feePct,
    platformFeeAmount:
      r.platform_fee_amount !== undefined && r.platform_fee_amount !== null
        ? Number(r.platform_fee_amount)
        : calc.feeAmount,
    netPayableAmount:
      r.net_payable_amount !== undefined &&
      r.net_payable_amount !== null &&
      Number(r.net_payable_amount) > 0
        ? Number(r.net_payable_amount)
        : calc.netPayable,
    paymentMethod: r.payment_method,
    upiId: r.upi_id,
    accountHolderName: r.account_holder_name,
    bankAccountNumber: r.bank_account_number,
    ifscCode: r.ifsc_code,
    bankName: r.bank_name,
    status: r.status,
    adminRemarks: r.admin_remarks,
    rejectionReason: r.rejection_reason,
    transactionReference: r.transaction_reference,
    paymentProofUrl: r.payment_proof_url,
    processedBy: r.processed_by,
    processedAt: r.processed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
};

const mapDbLedgerRow = (r: any): WalletLedgerEntry => ({
  id: r.id,
  affiliateId: r.affiliate_id,
  entryType: r.entry_type,
  amount: Number(r.amount),
  balanceAfter: Number(r.balance_after ?? 0),
  referenceType: r.reference_type,
  referenceId: r.reference_id,
  description: r.description,
  createdAt: r.created_at
});

const mapDbWalletRow = (w: any, affiliateId: string): AffiliateWallet => {
  const totalApprovedEarnings = Number(w.total_approved_earnings ?? 0);
  const pendingCommission = Number(w.pending_commission ?? 0);
  const reservedBalance = Number(w.reserved_balance ?? 0);
  const clawbackDeficitBalance = Number(w.clawback_deficit_balance ?? 0);
  const totalReversedAmount = Number(w.total_reversed_amount ?? 0);
  const totalPaid = Number(w.total_paid ?? 0);
  const computedSpendable = Math.max(
    0,
    Math.round((totalApprovedEarnings - reservedBalance - clawbackDeficitBalance) * 100) / 100
  );
  // Always take the stricter lower bound in case DB column wasn't migrated yet
  const rawDbAvailable =
    w.available_balance !== undefined && w.available_balance !== null
      ? Math.max(0, Number(w.available_balance))
      : computedSpendable;

  return {
    affiliateId: w.affiliate_id || affiliateId,
    totalApprovedEarnings,
    pendingCommission,
    reservedBalance,
    availableBalance: Math.min(rawDbAvailable, computedSpendable),
    totalWithdrawn: totalPaid,
    totalPaid,
    clawbackDeficitBalance,
    totalReversedAmount,
    lastUpdatedAt: w.updated_at || new Date().toISOString()
  };
};

const WalletContext = createContext<WalletContextType | undefined>(undefined);

export const WalletProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAdmin } = useAuth();

  const [settings, setSettings] = useState<PayoutSettings>(DEFAULT_SETTINGS);
  const [dbWalletRow, setDbWalletRow] = useState<AffiliateWallet | null>(null);
  const [allWithdrawals, setAllWithdrawals] = useState<WithdrawalRequest[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<WalletLedgerEntry[]>([]);
  const [notifications, setNotifications] = useState<WalletNotification[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  // Reset wallet state when user signs out
  useEffect(() => {
    if (!user) {
      setDbWalletRow(null);
      setAllWithdrawals([]);
      setLedgerEntries([]);
      setNotifications([]);
    }
  }, [user]);

  const wallet: AffiliateWallet = useMemo(() => {
    if (!user) {
      return {
        affiliateId: '',
        totalApprovedEarnings: 0,
        pendingCommission: 0,
        reservedBalance: 0,
        availableBalance: 0,
        totalWithdrawn: 0,
        totalPaid: 0,
        clawbackDeficitBalance: 0,
        totalReversedAmount: 0,
        lastUpdatedAt: new Date().toISOString()
      };
    }

    if (dbWalletRow && dbWalletRow.affiliateId === user.id) {
      return dbWalletRow;
    }

    return computeFallbackWalletSummary({
      affiliateId: user.id,
      ledgerEntries,
      withdrawals: allWithdrawals
    });
  }, [user, dbWalletRow, ledgerEntries, allWithdrawals]);

  const myWithdrawals = useMemo(() => {
    if (!user) return [];
    return allWithdrawals.filter((w) => w.affiliateId === user.id);
  }, [user, allWithdrawals]);

  const refreshWalletData = useCallback(async () => {
    if (!supabase || !user) return;
    setIsLoading(true);

    try {
      const [{ data: setRes }, { data: webSetRes }] = await Promise.all([
        supabase.from('payout_settings').select('*').limit(1).maybeSingle(),
        supabase.from('website_settings').select('withdrawal_fee_percentage').eq('id', 'clickbarry_main').maybeSingle()
      ]);

      const resolvedFeePct = Number(
        (webSetRes as any)?.withdrawal_fee_percentage ?? (setRes as any)?.withdrawal_fee_percentage ?? 5
      );

      if (setRes) {
        setSettings({
          minWithdrawalAmount: Number(setRes.min_withdrawal_amount) || 500,
          maxWithdrawalAmount: Number(setRes.max_withdrawal_amount) || 100000,
          withdrawalFeePercentage: resolvedFeePct,
          allowedPaymentMethods: setRes.allowed_payment_methods || ['upi', 'bank_transfer'],
          processingInfo: setRes.processing_info || DEFAULT_SETTINGS.processingInfo,
          isWithdrawalsEnabled: Boolean(setRes.is_withdrawals_enabled)
        });
      }

      const wdrQuery = isAdmin
        ? supabase.from('withdrawal_requests').select('*').order('created_at', { ascending: false })
        : supabase
            .from('withdrawal_requests')
            .select('*')
            .eq('affiliate_id', user.id)
            .order('created_at', { ascending: false });

      const ledQuery = isAdmin
        ? supabase.from('wallet_ledger').select('*').order('created_at', { ascending: false })
        : supabase
            .from('wallet_ledger')
            .select('*')
            .eq('affiliate_id', user.id)
            .order('created_at', { ascending: false });

      const walletQuery = supabase
        .from('affiliate_wallets')
        .select('*')
        .eq('affiliate_id', user.id)
        .maybeSingle();

      const [wdrRes, ledRes, walletRes] = await Promise.all([wdrQuery, ledQuery, walletQuery]);

      if (walletRes.data && !walletRes.error) {
        setDbWalletRow(mapDbWalletRow(walletRes.data, user.id));
      } else {
        setDbWalletRow(null);
      }

      if (wdrRes.data && !wdrRes.error) {
        setAllWithdrawals(wdrRes.data.map((r: any) => mapDbWithdrawalRow(r, resolvedFeePct)));
      }

      if (ledRes.data && !ledRes.error) {
        setLedgerEntries(ledRes.data.map(mapDbLedgerRow));
      }
    } catch (err) {
      console.warn('Wallet data sync note:', err);
    } finally {
      setIsLoading(false);
    }
  }, [user, isAdmin]);

  useEffect(() => {
    if (user) {
      refreshWalletData();
    }
  }, [user, refreshWalletData]);

  const creditApprovedCommission = async (
    affiliateId: string,
    amount: number,
    orderRef: string
  ): Promise<{ success: boolean; error?: string }> => {
    if (!isAdmin) return { success: false, error: 'Only Admin can credit approved commissions.' };
    if (amount <= 0) return { success: false, error: 'Amount must be positive' };
    if (!supabase) return { success: false, error: 'Database unavailable' };

    try {
      const { data, error } = await supabase.rpc('admin_credit_affiliate_commission', {
        p_affiliate_id: affiliateId,
        p_amount: amount,
        p_order_ref: orderRef
      });

      if (error) return { success: false, error: error.message };

      if (data?.ledger_entry) {
        const mappedEntry = mapDbLedgerRow(data.ledger_entry);
        setLedgerEntries((prev) => [mappedEntry, ...prev.filter((e) => e.id !== mappedEntry.id)]);
      }
      if (data?.wallet && affiliateId === user?.id) {
        setDbWalletRow(mapDbWalletRow(data.wallet, affiliateId));
      }

      await refreshWalletData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to credit commission' };
    }
  };

  const submitWithdrawalRequest = async (
    input: SubmitWithdrawalInput
  ): Promise<{ success: boolean; request?: WithdrawalRequest; error?: string }> => {
    if (!user) {
      return { success: false, error: 'User must be authenticated to request withdrawal' };
    }

    if (!settings.isWithdrawalsEnabled) {
      return { success: false, error: 'Withdrawals are currently paused by Admin.' };
    }

    const amt = Number(input.amount);
    if (isNaN(amt) || amt <= 0) {
      return { success: false, error: 'Please enter a valid withdrawal amount.' };
    }

    if (amt < settings.minWithdrawalAmount) {
      return { success: false, error: `Minimum withdrawal amount is ₹${settings.minWithdrawalAmount}.` };
    }

    if (amt > settings.maxWithdrawalAmount) {
      return { success: false, error: `Maximum withdrawal limit is ₹${settings.maxWithdrawalAmount} per transaction.` };
    }

    if (amt > wallet.availableBalance) {
      return {
        success: false,
        error: `Insufficient available balance. You have ₹${wallet.availableBalance} available.`
      };
    }

    if (input.paymentMethod === 'upi') {
      const upi = input.upiId?.trim();
      if (!upi || !upi.includes('@')) {
        return { success: false, error: 'Please enter a valid UPI ID (e.g., name@okhdfcbank).' };
      }
    } else if (input.paymentMethod === 'bank_transfer') {
      if (!input.accountHolderName?.trim()) return { success: false, error: 'Please enter Account Holder Name.' };
      if (!input.bankAccountNumber?.trim() || input.bankAccountNumber.trim().length < 8) {
        return { success: false, error: 'Please enter a valid Bank Account Number.' };
      }
      if (!input.ifscCode?.trim() || input.ifscCode.trim().length < 9) {
        return { success: false, error: 'Please enter a valid IFSC Code.' };
      }
    }

    if (!supabase) return { success: false, error: 'Database unavailable' };

    try {
      const { data, error } = await supabase.rpc('submit_withdrawal_request', {
        p_amount: amt,
        p_payment_method: input.paymentMethod,
        p_upi_id: input.paymentMethod === 'upi' ? input.upiId?.trim() || null : null,
        p_account_holder_name: input.paymentMethod === 'bank_transfer' ? input.accountHolderName?.trim() || null : null,
        p_bank_account_number: input.paymentMethod === 'bank_transfer' ? input.bankAccountNumber?.trim() || null : null,
        p_ifsc_code: input.paymentMethod === 'bank_transfer' ? input.ifscCode?.trim().toUpperCase() || null : null,
        p_bank_name: input.bankName?.trim() || null
      });

      if (error || !data?.request) {
        return { success: false, error: error?.message || 'Failed to submit withdrawal request' };
      }

      const mappedRequest = mapDbWithdrawalRow(data.request, settings.withdrawalFeePercentage ?? 5);
      setAllWithdrawals((prev) => [mappedRequest, ...prev.filter((w) => w.id !== mappedRequest.id)]);

      if (data.ledger_entry) {
        const mappedLedger = mapDbLedgerRow(data.ledger_entry);
        setLedgerEntries((prev) => [mappedLedger, ...prev.filter((e) => e.id !== mappedLedger.id)]);
      }

      if (data.wallet) {
        setDbWalletRow(mapDbWalletRow(data.wallet, user.id));
      }

      return { success: true, request: mappedRequest };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to submit withdrawal request' };
    }
  };

  const adminUpdatePayout = async (
    input: AdminUpdatePayoutInput
  ): Promise<{ success: boolean; error?: string }> => {
    if (!isAdmin) return { success: false, error: 'Unauthorized: Admin privileges required.' };
    if (!supabase) return { success: false, error: 'Database unavailable' };

    const target = allWithdrawals.find((w) => w.id === input.requestId);
    if (!target) return { success: false, error: 'Withdrawal request not found.' };

    if (target.status === 'paid' || target.status === 'rejected' || target.status === 'cancelled') {
      return { success: false, error: `This request is already in terminal status (${target.status}).` };
    }

    if (input.status === 'paid' && !input.transactionReference?.trim()) {
      return { success: false, error: 'Transaction Reference (UPI Ref ID or Bank UTR) is required.' };
    }

    if (input.status === 'rejected' && !input.rejectionReason?.trim()) {
      return { success: false, error: 'Rejection reason is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_process_withdrawal_request', {
        p_request_id: input.requestId,
        p_new_status: input.status,
        p_transaction_reference: input.transactionReference?.trim() || null,
        p_admin_remarks: input.adminRemarks?.trim() || null,
        p_rejection_reason: input.rejectionReason?.trim() || null,
        p_payment_proof_url: input.paymentProofUrl?.trim() || null
      });

      if (error || !data?.request) {
        return { success: false, error: error?.message || 'Failed to update payout' };
      }

      const mappedRequest = mapDbWithdrawalRow(data.request, settings.withdrawalFeePercentage ?? 5);
      setAllWithdrawals((prev) => prev.map((w) => (w.id === mappedRequest.id ? mappedRequest : w)));

      if (data.ledger_entry) {
        const mappedLedger = mapDbLedgerRow(data.ledger_entry);
        setLedgerEntries((prev) => [mappedLedger, ...prev.filter((e) => e.id !== mappedLedger.id)]);
      }

      if (data.wallet && target.affiliateId === user?.id) {
        setDbWalletRow(mapDbWalletRow(data.wallet, target.affiliateId));
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to update payout' };
    }
  };

  const updateSettings = async (
    newSettings: Partial<PayoutSettings>
  ): Promise<{ success: boolean; error?: string }> => {
    if (!isAdmin) return { success: false, error: 'Unauthorized: Admin only.' };
    const merged: PayoutSettings = { ...settings, ...newSettings };

    if (supabase) {
      try {
        const { error } = await supabase.from('payout_settings').upsert({
          id: 'default',
          min_withdrawal_amount: merged.minWithdrawalAmount,
          max_withdrawal_amount: merged.maxWithdrawalAmount,
          withdrawal_fee_percentage: merged.withdrawalFeePercentage ?? 5,
          allowed_payment_methods: merged.allowedPaymentMethods,
          processing_info: merged.processingInfo,
          is_withdrawals_enabled: merged.isWithdrawalsEnabled,
          updated_at: new Date().toISOString()
        });
        if (error) return { success: false, error: error.message };
      } catch (err: any) {
        return { success: false, error: err?.message || 'Failed to save payout settings' };
      }
    }

    setSettings(merged);
    return { success: true };
  };

  const markNotificationRead = (id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
  };

  const markAllNotificationsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  const unreadNotificationCount = useMemo(() => {
    if (!user) return 0;
    return notifications.filter((n) => n.affiliateId === user.id && !n.read).length;
  }, [user, notifications]);

  return (
    <WalletContext.Provider
      value={{
        wallet,
        myWithdrawals,
        ledgerEntries,
        notifications,
        unreadNotificationCount,
        markNotificationRead,
        markAllNotificationsRead,
        submitWithdrawalRequest,
        settings,
        updateSettings,
        allWithdrawals,
        adminUpdatePayout,
        creditApprovedCommission,
        isLoading,
        refreshWalletData
      }}
    >
      {children}
    </WalletContext.Provider>
  );
};

export const useWallet = () => {
  const context = useContext(WalletContext);
  if (!context) {
    throw new Error('useWallet must be used within a WalletProvider');
  }
  return context;
};
