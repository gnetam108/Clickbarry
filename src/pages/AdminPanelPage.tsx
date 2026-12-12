import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Users,
  Wallet,
  Headphones,
  X,
} from 'lucide-react';
import {
  collection,
  doc,
  getDocs,
  increment,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { ClickbarryLogo } from '../components/ClickbarryLogo';
import { buildFirestoreErrorInfo, db, OperationType } from '../lib/firebase';
import {
  SellerAccount,
  SupportTicketRecord,
  WithdrawalHistoryItem,
} from '../types/seller';
import { useSellerPlatform } from '../context/SellerPlatformContext';

const ADMIN_SESSION_KEY = 'clickbarry_admin_unlocked_v2';
const ADMIN_PASSCODE = 'NeTam49@$';

interface AdminSellerRecord extends SellerAccount {
  approvedAt?: string;
}

interface AdminWithdrawalRecord extends WithdrawalHistoryItem {
  sellerId: string;
  sellerName: string;
  sellerEmail: string;
  hasTopLevelDoc: boolean;
  hasSubcollectionDoc: boolean;
}

type AdminTab = 'sellers' | 'withdrawals' | 'tickets';
type SellerFilter = 'all' | 'pending' | 'approved' | 'banned' | 'refunded';
type WithdrawalFilter = 'all' | 'Processing' | 'Paid' | 'Rejected';
type TicketFilter = 'all' | 'open' | 'resolved';

function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

function normalizeTimestamp(val: unknown): string | null {
  if (typeof val === 'string' && val.trim()) return val.trim();
  if (
    val &&
    typeof val === 'object' &&
    'toDate' in val &&
    typeof (val as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return null;
    }
  }
  return null;
}

function logAdminFirestoreError(err: unknown, op: OperationType, path: string): void {
  const info = buildFirestoreErrorInfo(err, op, path);
  console.error('Firestore Error: ', JSON.stringify(info));
}

export const AdminPanelPage: React.FC = () => {
  const navigate = useNavigate();
  const { showNotice } = useSellerPlatform();

  const [isUnlocked, setIsUnlocked] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(ADMIN_SESSION_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState('');

  const [activeTab, setActiveTab] = useState<AdminTab>('sellers');
  const [sellers, setSellers] = useState<AdminSellerRecord[]>([]);
  const [withdrawals, setWithdrawals] = useState<AdminWithdrawalRecord[]>([]);
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [firestoreError, setFirestoreError] = useState<string | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [sellerFilter, setSellerFilter] = useState<SellerFilter>('all');
  const [withdrawalFilter, setWithdrawalFilter] = useState<WithdrawalFilter>('all');
  const [ticketFilter, setTicketFilter] = useState<TicketFilter>('all');

  const [banTarget, setBanTarget] = useState<AdminSellerRecord | null>(null);
  const [refundTarget, setRefundTarget] = useState<AdminSellerRecord | null>(null);

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setFirestoreError(null);

    try {
      const sellersSnap = await getDocs(query(collection(db, 'sellers'), limit(100)));
      const loadedSellers: AdminSellerRecord[] = sellersSnap.docs.map((docSnap) => {
        const data = docSnap.data() as Partial<AdminSellerRecord> & Record<string, unknown>;
        const sales = Number(data.salesCount ?? data.guaranteeSalesCompleted ?? 0);
        const walletVal = Number(data.walletBalance ?? data.referralBalance ?? 0);
        const isBanned = Boolean(data.isBanned || data.status === 'banned' || data.approvalStatus === 'banned');
        const isRefunded = Boolean(data.isRefunded || data.status === 'refunded' || data.approvalStatus === 'refunded');
        const isApproved =
          !isBanned &&
          !isRefunded &&
          (data.status === 'approved' ||
            (!data.status && Boolean(data.adminApproved || data.approvalStatus === 'approved')));
        const normalizedActivatedAt = normalizeTimestamp(data.activatedAt);
        const normalizedApprovalDate =
          normalizeTimestamp(data.approvedAt) || normalizeTimestamp(data.approvalDate);

        return {
          id: docSnap.id,
          firstName: data.firstName || 'Seller',
          surname: data.surname || '',
          email: data.email || '',
          password: '',
          countryCode: data.countryCode || '+91',
          mobileNumber: data.mobileNumber || '',
          businessType: data.businessType || 'Individual Creator',
          primaryCategory: data.primaryCategory || 'Tech & Electronics',
          businessDescription: data.businessDescription || '',
          isActivated: Boolean(data.isActivated),
          status: isBanned
            ? 'banned'
            : isRefunded
            ? 'refunded'
            : isApproved
            ? 'approved'
            : 'under_review',
          adminApproved: isApproved,
          approvalStatus:
            isBanned
              ? 'banned'
              : isRefunded
              ? 'refunded'
              : isApproved
              ? 'approved'
              : 'pending',
          isBanned,
          isRefunded,
          bannedAt: normalizeTimestamp(data.bannedAt),
          activatedAt: normalizedActivatedAt,
          approvalDate: normalizedApprovalDate,
          approvedAt: normalizedApprovalDate || undefined,
          guaranteePeriodDays: data.guaranteePeriodDays ?? 30,
          guaranteeTargetMin: data.guaranteeTargetMin ?? 5,
          guaranteeTargetMax: data.guaranteeTargetMax ?? 10,
          guaranteeSalesCompleted: sales,
          salesCount: sales,
          referralCode: data.referralCode || '',
          referredBy: typeof data.referredBy === 'string' ? data.referredBy : null,
          referralBalance: walletVal,
          walletBalance: walletVal,
          profilePhoto: data.profilePhoto || null,
          socialLinks: data.socialLinks || {
            instagram: '',
            youtube: '',
            twitter: '',
            website: '',
          },
          payoutSettings: data.payoutSettings || {
            upiId: '',
            accountHolderName: '',
            accountNumber: '',
            ifscCode: '',
          },
          affiliateLinks: [],
          referralHistory: [],
          withdrawalHistory: [],
        };
      });

      loadedSellers.sort((a, b) =>
        (b.activatedAt || '').localeCompare(a.activatedAt || '')
      );
      setSellers(loadedSellers);

      const sellerById = new Map<string, AdminSellerRecord>();
      loadedSellers.forEach((s) => sellerById.set(s.id, s));

      const mergedWithdrawals = new Map<string, AdminWithdrawalRecord>();

      // 1. Query top-level `withdrawals` collection
      try {
        const topWithdrawalsSnap = await getDocs(
          query(collection(db, 'withdrawals'), limit(100))
        );
        topWithdrawalsSnap.docs.forEach((wdDoc) => {
          const data = wdDoc.data() as Partial<WithdrawalHistoryItem> & {
            sellerId?: string;
            sellerName?: string;
            sellerEmail?: string;
          };
          const sellerId = data.sellerId || '';
          const matchedSeller = sellerId ? sellerById.get(sellerId) : undefined;
          const resolvedName =
            data.sellerName ||
            (matchedSeller
              ? `${matchedSeller.firstName} ${matchedSeller.surname}`.trim()
              : 'Unknown Seller');
          const resolvedEmail = data.sellerEmail || matchedSeller?.email || '';

          mergedWithdrawals.set(wdDoc.id, {
            id: wdDoc.id,
            amount: Number(data.amount || 0),
            destination: data.destination || 'Payout Destination',
            status: (data.status as WithdrawalHistoryItem['status']) || 'Processing',
            createdAt: data.createdAt || new Date().toISOString(),
            processedAt: data.processedAt,
            sellerId,
            sellerName: resolvedName,
            sellerEmail: resolvedEmail,
            hasTopLevelDoc: true,
            hasSubcollectionDoc: false,
          });
        });
      } catch (err) {
        logAdminFirestoreError(err, OperationType.LIST, 'withdrawals');
      }

      // 2. Query each seller's `sellers/{uid}/withdrawals` subcollection
      await Promise.all(
        loadedSellers.map(async (seller) => {
          try {
            const subSnap = await getDocs(
              query(collection(db, 'sellers', seller.id, 'withdrawals'), limit(50))
            );
            subSnap.docs.forEach((wdDoc) => {
              const data = wdDoc.data() as Partial<WithdrawalHistoryItem>;
              const existing = mergedWithdrawals.get(wdDoc.id);
              const sellerFullName = `${seller.firstName} ${seller.surname}`.trim();

              mergedWithdrawals.set(wdDoc.id, {
                id: wdDoc.id,
                amount: Number(data.amount ?? existing?.amount ?? 0),
                destination: data.destination || existing?.destination || 'Payout Destination',
                status:
                  (data.status as WithdrawalHistoryItem['status']) ||
                  existing?.status ||
                  'Processing',
                createdAt: data.createdAt || existing?.createdAt || new Date().toISOString(),
                processedAt: data.processedAt || existing?.processedAt,
                sellerId: seller.id,
                sellerName: sellerFullName || existing?.sellerName || 'Seller',
                sellerEmail: seller.email || existing?.sellerEmail || '',
                hasTopLevelDoc: existing?.hasTopLevelDoc ?? false,
                hasSubcollectionDoc: true,
              });
            });
          } catch (err) {
            logAdminFirestoreError(
              err,
              OperationType.LIST,
              `sellers/${seller.id}/withdrawals`
            );
          }
        })
      );

      const sortedWithdrawals = Array.from(mergedWithdrawals.values()).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      );
      setWithdrawals(sortedWithdrawals);

      // 3. Query `support_tickets` collection
      try {
        const ticketsSnap = await getDocs(
          query(collection(db, 'support_tickets'), limit(100))
        );
        const loadedTickets: SupportTicketRecord[] = ticketsSnap.docs.map((ticketDoc) => {
          const data = ticketDoc.data() as Record<string, unknown>;
          const sellerId = String(data.sellerId || '');
          const matchedSeller = sellerId ? sellerById.get(sellerId) : undefined;
          const resolvedName =
            String(data.sellerName || '') ||
            (matchedSeller
              ? `${matchedSeller.firstName} ${matchedSeller.surname}`.trim()
              : 'Seller');
          const resolvedEmail = String(data.sellerEmail || '') || matchedSeller?.email || '';
          return {
            id: ticketDoc.id,
            sellerId,
            sellerName: resolvedName,
            sellerEmail: resolvedEmail,
            category: String(data.category || 'Other'),
            message: String(data.message || ''),
            status: data.status === 'resolved' ? 'resolved' : 'open',
            createdAt: normalizeTimestamp(data.createdAt) || new Date().toISOString(),
            resolvedAt: normalizeTimestamp(data.resolvedAt),
          };
        });
        loadedTickets.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setTickets(loadedTickets);
      } catch (err) {
        logAdminFirestoreError(err, OperationType.LIST, 'support_tickets');
      }
    } catch (err) {
      logAdminFirestoreError(err, OperationType.LIST, 'sellers');
      const msg = getErrorMessage(err);
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
        setFirestoreError(
          'Firestore denied read access to the `sellers` collection. Check your Firestore Security Rules in Firebase Console to allow listing and updating `sellers` and `withdrawals`.'
        );
      } else {
        setFirestoreError(`Could not load Firestore data: ${msg}`);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isUnlocked) {
      void loadAdminData();
    }
  }, [isUnlocked, loadAdminData]);

  const handleUnlockSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (passwordInput !== ADMIN_PASSCODE) {
      setAuthError('Incorrect admin password. Please verify and try again.');
      return;
    }
    try {
      sessionStorage.setItem(ADMIN_SESSION_KEY, 'true');
    } catch {}
    setPasswordInput('');
    setIsUnlocked(true);
    showNotice('Admin Portal unlocked.', 'success');
  };

  const handleLockAdmin = () => {
    try {
      sessionStorage.removeItem(ADMIN_SESSION_KEY);
    } catch {}
    setIsUnlocked(false);
    setPasswordInput('');
    setAuthError('');
  };

  const handleApproveSeller = async (seller: AdminSellerRecord) => {
    const actionKey = `approve_${seller.id}`;
    setBusyActionId(actionKey);
    const now = new Date().toISOString();

    try {
      await updateDoc(doc(db, 'sellers', seller.id), {
        status: 'approved',
        approvedAt: serverTimestamp(),
        approvalStatus: 'approved',
        approvalDate: serverTimestamp(),
        isActivated: true,
        adminApproved: true,
        isBanned: false,
        isRefunded: false,
        bannedAt: null,
        activatedAt: seller.activatedAt || now,
      });

      setSellers((prev) =>
        prev.map((item) =>
          item.id === seller.id
            ? {
                ...item,
                status: 'approved',
                approvalStatus: 'approved',
                isActivated: true,
                adminApproved: true,
                isBanned: false,
                isRefunded: false,
                bannedAt: null,
                activatedAt: item.activatedAt || now,
                approvalDate: now,
                approvedAt: now,
              }
            : item
        )
      );
      showNotice(`Approved seller ${seller.firstName} ${seller.surname}.`, 'success');
    } catch (err) {
      logAdminFirestoreError(err, OperationType.UPDATE, `sellers/${seller.id}`);
      showNotice(`Failed to approve seller: ${getErrorMessage(err)}`, 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleIncrementSale = async (seller: AdminSellerRecord) => {
    const actionKey = `sale_${seller.id}`;
    setBusyActionId(actionKey);

    try {
      await updateDoc(doc(db, 'sellers', seller.id), {
        salesCount: increment(1),
        guaranteeSalesCompleted: increment(1),
      });

      const nextSales = (seller.salesCount ?? seller.guaranteeSalesCompleted) + 1;
      setSellers((prev) =>
        prev.map((item) =>
          item.id === seller.id
            ? {
                ...item,
                salesCount: nextSales,
                guaranteeSalesCompleted: nextSales,
              }
            : item
        )
      );
      showNotice(
        `Added +1 verified sale for ${seller.firstName} ${seller.surname} (${nextSales} total).`,
        'success'
      );
    } catch (err) {
      logAdminFirestoreError(err, OperationType.UPDATE, `sellers/${seller.id}`);
      showNotice(`Failed to increment sale: ${getErrorMessage(err)}`, 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleConfirmBanToggle = async () => {
    if (!banTarget) return;
    const seller = banTarget;
    const nextBannedState = !seller.isBanned;
    const actionKey = `ban_${seller.id}`;
    setBusyActionId(actionKey);
    const now = new Date().toISOString();

    try {
      await updateDoc(doc(db, 'sellers', seller.id), {
        isBanned: nextBannedState,
        isActivated: nextBannedState ? false : true,
        status: nextBannedState ? 'banned' : seller.adminApproved ? 'approved' : 'under_review',
        approvalStatus: nextBannedState ? 'banned' : seller.adminApproved ? 'approved' : 'pending',
        bannedAt: nextBannedState ? now : null,
      });

      setSellers((prev) =>
        prev.map((item) =>
          item.id === seller.id
            ? {
                ...item,
                isBanned: nextBannedState,
                isActivated: nextBannedState ? false : true,
                status: nextBannedState
                  ? 'banned'
                  : item.adminApproved
                  ? 'approved'
                  : 'under_review',
                approvalStatus: nextBannedState
                  ? 'banned'
                  : item.adminApproved
                  ? 'approved'
                  : 'pending',
                bannedAt: nextBannedState ? now : null,
              }
            : item
        )
      );
      setBanTarget(null);
      showNotice(
        nextBannedState
          ? `Account banned: ${seller.firstName} ${seller.surname}.`
          : `Account unbanned: ${seller.firstName} ${seller.surname}.`,
        nextBannedState ? 'info' : 'success'
      );
    } catch (err) {
      logAdminFirestoreError(err, OperationType.UPDATE, `sellers/${seller.id}`);
      showNotice(`Failed to update ban status: ${getErrorMessage(err)}`, 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleConfirmRefund = async () => {
    if (!refundTarget) return;
    const seller = refundTarget;
    const actionKey = `refund_${seller.id}`;
    setBusyActionId(actionKey);

    try {
      await updateDoc(doc(db, 'sellers', seller.id), {
        isRefunded: true,
        refundStatus: 'refunded',
        refundedAt: serverTimestamp(),
        status: 'refunded',
        approvalStatus: 'refunded',
        isActivated: false,
      });

      setSellers((prev) =>
        prev.map((item) =>
          item.id === seller.id
            ? {
                ...item,
                isRefunded: true,
                status: 'refunded',
                approvalStatus: 'refunded',
                isActivated: false,
              }
            : item
        )
      );
      setRefundTarget(null);
      showNotice(
        `Marked ₹999 guarantee refund completed for ${seller.firstName} ${seller.surname}.`,
        'success'
      );
    } catch (err) {
      logAdminFirestoreError(err, OperationType.UPDATE, `sellers/${seller.id}`);
      showNotice(`Failed to mark refunded: ${getErrorMessage(err)}`, 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleUpdateWithdrawalStatus = async (
    wd: AdminWithdrawalRecord,
    nextStatus: 'Paid' | 'Rejected'
  ) => {
    const actionKey = `wd_${wd.id}`;
    setBusyActionId(actionKey);
    const now = new Date().toISOString();

    try {
      const updates: Array<Promise<unknown>> = [];

      if (wd.hasSubcollectionDoc && wd.sellerId) {
        updates.push(
          updateDoc(doc(db, 'sellers', wd.sellerId, 'withdrawals', wd.id), {
            status: nextStatus,
            processedAt: now,
            ...(nextStatus === 'Paid' ? { paidAt: serverTimestamp() } : {}),
          })
        );
      }

      if (wd.hasTopLevelDoc) {
        updates.push(
          updateDoc(doc(db, 'withdrawals', wd.id), {
            status: nextStatus,
            processedAt: now,
            ...(nextStatus === 'Paid' ? { paidAt: serverTimestamp() } : {}),
          })
        );
      } else if (wd.sellerId && nextStatus === 'Paid') {
        updates.push(
          setDoc(
            doc(db, 'withdrawals', wd.id),
            {
              id: wd.id,
              amount: wd.amount,
              destination: wd.destination,
              status: nextStatus,
              createdAt: wd.createdAt,
              processedAt: now,
              paidAt: serverTimestamp(),
              sellerId: wd.sellerId,
              sellerName: wd.sellerName,
              sellerEmail: wd.sellerEmail,
            },
            { merge: true }
          ).catch(() => {})
        );
      }

      if (nextStatus === 'Rejected' && wd.status === 'Processing' && wd.sellerId) {
        updates.push(
          updateDoc(doc(db, 'sellers', wd.sellerId), {
            referralBalance: increment(wd.amount),
            walletBalance: increment(wd.amount),
          })
        );
      }

      await Promise.all(updates);

      setWithdrawals((prev) =>
        prev.map((item) =>
          item.id === wd.id ? { ...item, status: nextStatus, processedAt: now } : item
        )
      );

      if (nextStatus === 'Rejected' && wd.status === 'Processing' && wd.sellerId) {
        setSellers((prev) =>
          prev.map((s) =>
            s.id === wd.sellerId
              ? {
                  ...s,
                  referralBalance: (s.walletBalance ?? s.referralBalance) + wd.amount,
                  walletBalance: (s.walletBalance ?? s.referralBalance) + wd.amount,
                }
              : s
          )
        );
      }

      showNotice(
        nextStatus === 'Paid'
          ? `Marked ₹${wd.amount} withdrawal to ${wd.sellerName} as Paid.`
          : `Rejected ₹${wd.amount} withdrawal and refunded balance to ${wd.sellerName}.`,
        'success'
      );
    } catch (err) {
      logAdminFirestoreError(
        err,
        OperationType.UPDATE,
        wd.sellerId ? `sellers/${wd.sellerId}/withdrawals/${wd.id}` : `withdrawals/${wd.id}`
      );
      showNotice(`Failed to update withdrawal: ${getErrorMessage(err)}`, 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleResolveTicket = async (ticket: SupportTicketRecord) => {
    const actionKey = `ticket_${ticket.id}`;
    setBusyActionId(actionKey);
    const now = new Date().toISOString();

    try {
      await updateDoc(doc(db, 'support_tickets', ticket.id), {
        status: 'resolved',
        resolvedAt: serverTimestamp(),
      });

      setTickets((prev) =>
        prev.map((item) =>
          item.id === ticket.id
            ? { ...item, status: 'resolved', resolvedAt: now }
            : item
        )
      );
      showNotice(`Marked support ticket from ${ticket.sellerName} as Resolved.`, 'success');
    } catch (err) {
      logAdminFirestoreError(err, OperationType.UPDATE, `support_tickets/${ticket.id}`);
      showNotice(`Failed to resolve ticket: ${getErrorMessage(err)}`, 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const filteredSellers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sellers.filter((s) => {
      if (sellerFilter === 'banned' && !s.isBanned) return false;
      if (sellerFilter === 'refunded' && !s.isRefunded) return false;
      if (
        sellerFilter === 'approved' &&
        (s.status !== 'approved' || s.isBanned || s.isRefunded)
      ) {
        return false;
      }
      if (
        sellerFilter === 'pending' &&
        (s.status === 'approved' || s.isBanned || s.isRefunded)
      ) {
        return false;
      }
      if (!q) return true;
      const fullName = `${s.firstName} ${s.surname}`.toLowerCase();
      return (
        fullName.includes(q) ||
        s.email.toLowerCase().includes(q) ||
        s.primaryCategory.toLowerCase().includes(q) ||
        s.referralCode.toLowerCase().includes(q) ||
        s.mobileNumber.toLowerCase().includes(q)
      );
    });
  }, [sellers, sellerFilter, searchQuery]);

  const filteredWithdrawals = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return withdrawals.filter((wd) => {
      if (withdrawalFilter !== 'all') {
        if (withdrawalFilter === 'Paid') {
          if (wd.status !== 'Paid' && wd.status !== 'Completed') return false;
        } else if (wd.status !== withdrawalFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        wd.sellerName.toLowerCase().includes(q) ||
        wd.sellerEmail.toLowerCase().includes(q) ||
        wd.destination.toLowerCase().includes(q)
      );
    });
  }, [withdrawals, withdrawalFilter, searchQuery]);

  const filteredTickets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tickets.filter((t) => {
      if (ticketFilter !== 'all' && t.status !== ticketFilter) {
        return false;
      }
      if (!q) return true;
      return (
        t.sellerName.toLowerCase().includes(q) ||
        t.sellerEmail.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        t.message.toLowerCase().includes(q)
      );
    });
  }, [tickets, ticketFilter, searchQuery]);

  const stats = useMemo(() => {
    const totalSellers = sellers.length;
    const approvedCount = sellers.filter(
      (s) => s.status === 'approved' && !s.isBanned && !s.isRefunded
    ).length;
    const bannedCount = sellers.filter((s) => s.isBanned).length;
    const totalSalesTracked = sellers.reduce(
      (sum, s) => sum + (s.salesCount ?? s.guaranteeSalesCompleted ?? 0),
      0
    );
    const pendingWithdrawals = withdrawals.filter((w) => w.status === 'Processing');
    const pendingWithdrawalAmount = pendingWithdrawals.reduce((sum, w) => sum + w.amount, 0);

    return {
      totalSellers,
      approvedCount,
      bannedCount,
      totalSalesTracked,
      pendingWithdrawalCount: pendingWithdrawals.length,
      pendingWithdrawalAmount,
    };
  }, [sellers, withdrawals]);

  if (!isUnlocked) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] text-[#202124] flex flex-col">
        <header className="h-16 bg-white border-b border-[#E8EAED] px-4 sm:px-6 flex items-center justify-between">
          <ClickbarryLogo onClick={() => navigate('/')} />
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5F6368] hover:text-[#202124] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Home</span>
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-[440px] bg-white rounded-2xl border border-[#DADCE0] p-7 sm:p-8 space-y-6">
            <div className="space-y-2 text-center">
              <div className="w-11 h-11 rounded-xl bg-[#E8F0FE] text-[#1A73E8] flex items-center justify-center mx-auto border border-[#D2E3FC]">
                <Lock className="w-5 h-5" />
              </div>
              <h1 className="font-display text-2xl font-bold text-[#202124] tracking-tight">
                Clickbarry Admin Portal
              </h1>
              <p className="text-sm text-[#5F6368]">
                Enter the administrator password to manage sellers, sales guarantees, and payout withdrawals.
              </p>
            </div>

            <form onSubmit={handleUnlockSubmit} className="space-y-4" noValidate>
              <div>
                <label
                  htmlFor="admin-passcode"
                  className="block text-xs font-semibold text-[#202124] mb-1.5"
                >
                  Admin Password
                </label>
                <div className="relative">
                  <input
                    id="admin-passcode"
                    type={showPassword ? 'text' : 'password'}
                    value={passwordInput}
                    onChange={(e) => {
                      setPasswordInput(e.target.value);
                      if (authError) setAuthError('');
                    }}
                    placeholder="Enter admin password"
                    autoComplete="current-password"
                    autoFocus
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
              </div>

              {authError && (
                <div className="rounded-lg bg-[#FCE8E6] border border-[#FAD2CF] px-3.5 py-2.5 text-xs font-medium text-[#D93025]">
                  {authError}
                </div>
              )}

              <button
                type="submit"
                className="w-full h-11 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Unlock Admin Panel</span>
              </button>
            </form>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#202124] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 h-16 bg-white border-b border-[#DADCE0] px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <ClickbarryLogo size="sm" onClick={() => navigate('/')} />
          <span className="text-[#DADCE0]" aria-hidden="true">
            /
          </span>
          <span className="text-sm font-semibold text-[#202124] truncate">
            Admin Portal
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadAdminData()}
            disabled={loading}
            className="h-9 px-3 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#F8F9FA] disabled:opacity-60 text-xs font-medium text-[#202124] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#1A73E8] ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleLockAdmin}
            className="h-9 px-3 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#FCE8E6] hover:border-[#FAD2CF] text-xs font-medium text-[#5F6368] hover:text-[#D93025] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Lock</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 space-y-6">
        {/* 4 Summary KPI Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl bg-white border border-[#DADCE0] p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-[#5F6368]">
              <span>Firestore Sellers</span>
              <Users className="w-4 h-4 text-[#1A73E8]" />
            </div>
            <p className="font-mono-tabular text-2xl font-bold text-[#202124]">
              {stats.totalSellers}
            </p>
            <p className="text-xs text-[#5F6368]">
              {stats.approvedCount} approved · {stats.bannedCount} banned
            </p>
          </div>

          <div className="rounded-xl bg-white border border-[#DADCE0] p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-[#5F6368]">
              <span>Approved Sellers</span>
              <ShieldCheck className="w-4 h-4 text-[#1E8E3E]" />
            </div>
            <p className="font-mono-tabular text-2xl font-bold text-[#137333]">
              {stats.approvedCount}
            </p>
            <p className="text-xs text-[#5F6368]">Verified ₹999 lifetime accounts</p>
          </div>

          <div className="rounded-xl bg-white border border-[#DADCE0] p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-[#5F6368]">
              <span>Guarantee Sales Logged</span>
              <CheckCircle2 className="w-4 h-4 text-[#1A73E8]" />
            </div>
            <p className="font-mono-tabular text-2xl font-bold text-[#202124]">
              {stats.totalSalesTracked}
            </p>
            <p className="text-xs text-[#5F6368]">Tracked across all seller accounts</p>
          </div>

          <div className="rounded-xl bg-white border border-[#DADCE0] p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-[#5F6368]">
              <span>Pending Withdrawals</span>
              <Wallet className="w-4 h-4 text-[#B06000]" />
            </div>
            <p className="font-mono-tabular text-2xl font-bold text-[#202124]">
              ₹{stats.pendingWithdrawalAmount.toLocaleString('en-IN')}
            </p>
            <p className="text-xs text-[#5F6368]">
              {stats.pendingWithdrawalCount} requests awaiting payout
            </p>
          </div>
        </section>

        {firestoreError && (
          <div className="rounded-xl bg-[#FCE8E6] border border-[#FAD2CF] p-4 flex items-start gap-3 text-sm text-[#D93025]">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">Firestore Access Notice</p>
              <p className="text-xs text-[#202124] leading-relaxed">{firestoreError}</p>
            </div>
          </div>
        )}

        {/* Workspace Controls Bar */}
        <section className="rounded-xl bg-white border border-[#DADCE0] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E8EAED] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            {/* Primary Section Segmented Tabs */}
            <div className="flex items-center gap-1 p-1 bg-[#F1F3F4] rounded-lg w-fit">
              <button
                type="button"
                onClick={() => setActiveTab('sellers')}
                className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'sellers'
                    ? 'bg-white text-[#202124] shadow-sm'
                    : 'text-[#5F6368] hover:text-[#202124]'
                }`}
              >
                Sellers ({sellers.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('withdrawals')}
                className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'withdrawals'
                    ? 'bg-white text-[#202124] shadow-sm'
                    : 'text-[#5F6368] hover:text-[#202124]'
                }`}
              >
                Withdrawals ({withdrawals.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('tickets')}
                className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                  activeTab === 'tickets'
                    ? 'bg-white text-[#202124] shadow-sm'
                    : 'text-[#5F6368] hover:text-[#202124]'
                }`}
              >
                <Headphones className="w-3.5 h-3.5" />
                <span>Support Tickets ({tickets.length})</span>
              </button>
            </div>

            {/* Search + Status Filter */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 flex-1 lg:max-w-2xl justify-end">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-[#5F6368] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={
                    activeTab === 'sellers'
                      ? 'Search seller name, email, category...'
                      : activeTab === 'withdrawals'
                      ? 'Search seller, email, UPI or bank...'
                      : 'Search seller, email, category or message...'
                  }
                  className="w-full h-9 pl-9 pr-3 rounded-lg border border-[#DADCE0] bg-white text-xs text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                />
              </div>

              {activeTab === 'sellers' ? (
                <div className="flex items-center gap-1 p-1 bg-[#F1F3F4] rounded-lg overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'pending', label: 'Pending' },
                      { id: 'approved', label: 'Approved' },
                      { id: 'banned', label: 'Banned' },
                      { id: 'refunded', label: 'Refunded' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSellerFilter(opt.id)}
                      className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        sellerFilter === opt.id
                          ? 'bg-white text-[#202124] shadow-sm'
                          : 'text-[#5F6368] hover:text-[#202124]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              ) : activeTab === 'withdrawals' ? (
                <div className="flex items-center gap-1 p-1 bg-[#F1F3F4] rounded-lg overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'Processing', label: 'Processing' },
                      { id: 'Paid', label: 'Paid' },
                      { id: 'Rejected', label: 'Rejected' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setWithdrawalFilter(opt.id)}
                      className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        withdrawalFilter === opt.id
                          ? 'bg-white text-[#202124] shadow-sm'
                          : 'text-[#5F6368] hover:text-[#202124]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-1 p-1 bg-[#F1F3F4] rounded-lg overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'open', label: 'Open' },
                      { id: 'resolved', label: 'Resolved' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTicketFilter(opt.id)}
                      className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        ticketFilter === opt.id
                          ? 'bg-white text-[#202124] shadow-sm'
                          : 'text-[#5F6368] hover:text-[#202124]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Data Grid Viewport */}
          {loading ? (
            <div className="py-16 px-6 flex flex-col items-center justify-center gap-3 text-[#5F6368]">
              <Loader2 className="w-6 h-6 text-[#1A73E8] animate-spin" />
              <p className="text-xs font-medium">Loading Firestore records...</p>
            </div>
          ) : activeTab === 'sellers' ? (
            filteredSellers.length === 0 ? (
              <div className="py-16 px-6 text-center space-y-2">
                <p className="text-sm font-semibold text-[#202124]">
                  {sellers.length === 0
                    ? 'No seller documents found in Firestore `sellers`'
                    : 'No sellers match your current filter'}
                </p>
                <p className="text-xs text-[#5F6368] max-w-md mx-auto">
                  {sellers.length === 0
                    ? 'Registered sellers saved to Firestore will appear here automatically for approval, sales tracking, and moderation.'
                    : 'Clear your search query or select All to view every seller record.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F8F9FA] border-b border-[#E8EAED] text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                      <th className="py-3 px-5">Seller</th>
                      <th className="py-3 px-4">Business &amp; Category</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Sales Count</th>
                      <th className="py-3 px-4 text-right">Wallet Balance</th>
                      <th className="py-3 px-5 text-right">Admin Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E8EAED] text-sm">
                    {filteredSellers.map((seller) => {
                      const isApproving = busyActionId === `approve_${seller.id}`;
                      const isIncrementing = busyActionId === `sale_${seller.id}`;
                      const isBanning = busyActionId === `ban_${seller.id}`;
                      const isRefunding = busyActionId === `refund_${seller.id}`;
                      const isApproved = seller.status === 'approved';
                      const salesValue = seller.salesCount ?? seller.guaranteeSalesCompleted ?? 0;

                      const statusText = seller.isBanned
                        ? 'Banned'
                        : seller.isRefunded
                        ? 'Refunded'
                        : isApproved
                        ? 'Approved'
                        : seller.isActivated
                        ? 'Under Review'
                        : 'Pending Activation';

                      const statusColorClass = seller.isBanned
                        ? 'text-[#D93025]'
                        : seller.isRefunded
                        ? 'text-[#5F6368]'
                        : isApproved
                        ? 'text-[#137333]'
                        : 'text-[#B06000]';

                      return (
                        <tr key={seller.id} className="hover:bg-[#F8F9FA]/80 transition-colors">
                          <td className="py-3.5 px-5 max-w-[240px]">
                            <p className="font-semibold text-[#202124] truncate">
                              {seller.firstName} {seller.surname}
                            </p>
                            <p className="text-xs text-[#5F6368] truncate">
                              {seller.email} · {seller.countryCode} {seller.mobileNumber}
                            </p>
                          </td>
                          <td className="py-3.5 px-4 max-w-[220px]">
                            <p className="text-xs font-medium text-[#202124] truncate">
                              {seller.primaryCategory}
                            </p>
                            <p className="text-xs text-[#5F6368] truncate">
                              {seller.businessType} · {seller.referralCode || 'No ref code'}
                            </p>
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className={`text-xs font-semibold ${statusColorClass}`}>
                              {statusText}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono-tabular whitespace-nowrap">
                            <span className="font-semibold text-[#202124]">{salesValue}</span>
                            <span className="text-xs text-[#5F6368]">
                              {' '}
                              / {seller.guaranteeTargetMin || 5}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono-tabular font-semibold text-[#202124] whitespace-nowrap">
                            ₹{(seller.walletBalance ?? seller.referralBalance ?? 0).toLocaleString('en-IN')}
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-2">
                              <button
                                type="button"
                                disabled={
                                  isApproving ||
                                  (isApproved && !seller.isBanned && !seller.isRefunded)
                                }
                                onClick={() => void handleApproveSeller(seller)}
                                className="h-8 px-3 rounded-lg border border-[#CEEAD6] bg-[#E6F4EA] hover:bg-[#CEEAD6]/60 disabled:opacity-55 text-xs font-semibold text-[#137333] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-default"
                              >
                                {isApproving ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                )}
                                <span>
                                  {isApproved && !seller.isBanned && !seller.isRefunded
                                    ? 'Approved'
                                    : 'Approve Seller'}
                                </span>
                              </button>

                              <button
                                type="button"
                                disabled={isIncrementing || Boolean(seller.isBanned)}
                                onClick={() => void handleIncrementSale(seller)}
                                className="h-8 px-3 rounded-lg border border-[#D2E3FC] bg-[#E8F0FE] hover:bg-[#D2E3FC]/70 disabled:opacity-50 text-xs font-semibold text-[#1A73E8] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                {isIncrementing ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Plus className="w-3.5 h-3.5" />
                                )}
                                <span>+1 Sale</span>
                              </button>

                              <button
                                type="button"
                                disabled={isRefunding || Boolean(seller.isRefunded)}
                                onClick={() => setRefundTarget(seller)}
                                className="h-8 px-3 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#F8F9FA] disabled:opacity-55 text-xs font-semibold text-[#3C4043] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-default"
                              >
                                <RotateCcw className="w-3.5 h-3.5 text-[#5F6368]" />
                                <span>{seller.isRefunded ? 'Refunded' : 'Mark Refunded'}</span>
                              </button>

                              <button
                                type="button"
                                disabled={isBanning}
                                onClick={() => setBanTarget(seller)}
                                className={`h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                                  seller.isBanned
                                    ? 'border-[#DADCE0] bg-white hover:bg-[#F8F9FA] text-[#202124]'
                                    : 'border-[#FAD2CF] bg-[#FCE8E6] hover:bg-[#FAD2CF]/70 text-[#D93025]'
                                }`}
                              >
                                <Ban className="w-3.5 h-3.5" />
                                <span>{seller.isBanned ? 'Unban Account' : 'Ban Account'}</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : activeTab === 'withdrawals' ? (
            filteredWithdrawals.length === 0 ? (
              <div className="py-16 px-6 text-center space-y-2">
                <p className="text-sm font-semibold text-[#202124]">
                  {withdrawals.length === 0
                    ? 'No withdrawal requests recorded in Firestore'
                    : 'No withdrawals match your filter'}
                </p>
                <p className="text-xs text-[#5F6368] max-w-md mx-auto">
                  Seller referral payout requests from Firestore `withdrawals` will appear here once submitted.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F8F9FA] border-b border-[#E8EAED] text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                      <th className="py-3 px-5">Seller</th>
                      <th className="py-3 px-4">Destination</th>
                      <th className="py-3 px-4">Requested On</th>
                      <th className="py-3 px-4 text-right">Amount</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-5 text-right">Payout Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E8EAED] text-sm">
                    {filteredWithdrawals.map((wd) => {
                      const isBusy = busyActionId === `wd_${wd.id}`;
                      const isPaid = wd.status === 'Paid' || wd.status === 'Completed';
                      const statusClass = isPaid
                        ? 'text-[#137333]'
                        : wd.status === 'Rejected'
                        ? 'text-[#D93025]'
                        : 'text-[#B06000]';

                      return (
                        <tr key={wd.id} className="hover:bg-[#F8F9FA]/80 transition-colors">
                          <td className="py-3.5 px-5 max-w-[240px]">
                            <p className="font-semibold text-[#202124] truncate">{wd.sellerName}</p>
                            <p className="text-xs text-[#5F6368] truncate">{wd.sellerEmail || wd.sellerId}</p>
                          </td>
                          <td className="py-3.5 px-4 max-w-[260px]">
                            <p className="font-mono-tabular text-xs font-medium text-[#202124] truncate">
                              {wd.destination}
                            </p>
                          </td>
                          <td className="py-3.5 px-4 font-mono-tabular text-xs text-[#5F6368] whitespace-nowrap">
                            {new Date(wd.createdAt).toLocaleDateString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono-tabular font-bold text-[#202124] whitespace-nowrap">
                            ₹{wd.amount.toLocaleString('en-IN')}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className={`text-xs font-semibold ${statusClass}`}>
                              {isPaid ? 'Paid' : wd.status}
                            </span>
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            {wd.status === 'Processing' ? (
                              <div className="inline-flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleUpdateWithdrawalStatus(wd, 'Paid')}
                                  className="h-8 px-3 rounded-lg bg-[#1E8E3E] hover:bg-[#137333] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  {isBusy ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                  )}
                                  <span>Mark Paid</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleUpdateWithdrawalStatus(wd, 'Rejected')}
                                  className="h-8 px-3 rounded-lg border border-[#FAD2CF] bg-[#FCE8E6] hover:bg-[#FAD2CF]/70 disabled:opacity-60 text-xs font-semibold text-[#D93025] whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  Reject &amp; Refund
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-[#5F6368]">
                                {wd.processedAt
                                  ? `Updated ${new Date(wd.processedAt).toLocaleDateString('en-IN')}`
                                  : 'Finalized'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : activeTab === 'tickets' ? (
            filteredTickets.length === 0 ? (
              <div className="py-16 px-6 text-center space-y-2">
                <p className="text-sm font-semibold text-[#202124]">
                  {tickets.length === 0
                    ? 'No support tickets recorded in Firestore'
                    : 'No support tickets match your filter'}
                </p>
                <p className="text-xs text-[#5F6368] max-w-md mx-auto">
                  Seller inquiries submitted from the Customer Support tab (`support_tickets`) will appear here.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F8F9FA] border-b border-[#E8EAED] text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                      <th className="py-3 px-5">Seller</th>
                      <th className="py-3 px-4">Category</th>
                      <th className="py-3 px-4">Message</th>
                      <th className="py-3 px-4">Submitted</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E8EAED] text-sm">
                    {filteredTickets.map((ticket) => {
                      const isBusy = busyActionId === `ticket_${ticket.id}`;
                      const isResolved = ticket.status === 'resolved';
                      return (
                        <tr key={ticket.id} className="hover:bg-[#F8F9FA]/80 transition-colors">
                          <td className="py-3.5 px-5 max-w-[220px]">
                            <p className="font-semibold text-[#202124] truncate">
                              {ticket.sellerName}
                            </p>
                            <p className="text-xs text-[#5F6368] truncate">
                              {ticket.sellerEmail || ticket.sellerId}
                            </p>
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[#F1F3F4] text-xs font-medium text-[#3C4043]">
                              {ticket.category}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 max-w-[360px]">
                            <p className="text-xs text-[#202124] leading-relaxed whitespace-pre-wrap break-words">
                              {ticket.message}
                            </p>
                          </td>
                          <td className="py-3.5 px-4 font-mono-tabular text-xs text-[#5F6368] whitespace-nowrap">
                            {new Date(ticket.createdAt).toLocaleDateString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-md border text-xs font-semibold ${
                                isResolved
                                  ? 'bg-[#E6F4EA] border-[#CEEAD6] text-[#137333]'
                                  : 'bg-[#FEF7E0] border-[#FDE293] text-[#B06000]'
                              }`}
                            >
                              {isResolved ? 'Resolved' : 'Open'}
                            </span>
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            {isResolved ? (
                              <span className="text-xs text-[#5F6368]">
                                {ticket.resolvedAt
                                  ? `Resolved ${new Date(ticket.resolvedAt).toLocaleDateString('en-IN')}`
                                  : 'Resolved'}
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleResolveTicket(ticket)}
                                className="h-8 px-3 rounded-lg bg-[#1E8E3E] hover:bg-[#137333] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                {isBusy ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                )}
                                <span>Mark Resolved</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
        </section>
      </main>

      {/* In-Page Ban / Unban Confirmation Modal */}
      {banTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#202124]/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#DADCE0] shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                    banTarget.isBanned
                      ? 'bg-[#E6F4EA] text-[#1E8E3E]'
                      : 'bg-[#FCE8E6] text-[#D93025]'
                  }`}
                >
                  <Ban className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-bold text-[#202124]">
                    {banTarget.isBanned ? 'Restore Seller Account?' : 'Ban Seller Account?'}
                  </h2>
                  <p className="text-xs text-[#5F6368]">
                    {banTarget.firstName} {banTarget.surname} · {banTarget.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setBanTarget(null)}
                aria-label="Close confirmation"
                className="p-1 rounded-lg text-[#5F6368] hover:bg-[#F1F3F4] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-sm text-[#5F6368] leading-relaxed">
              {banTarget.isBanned
                ? 'Restoring this account will re-enable seller dashboard access and affiliate link management.'
                : 'Banning this seller sets isBanned: true in Firestore and blocks dashboard access immediately.'}
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setBanTarget(null)}
                className="h-10 px-4 rounded-lg border border-[#DADCE0] text-sm font-medium text-[#202124] hover:bg-[#F8F9FA] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyActionId === `ban_${banTarget.id}`}
                onClick={() => void handleConfirmBanToggle()}
                className={`h-10 px-5 rounded-lg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer ${
                  banTarget.isBanned
                    ? 'bg-[#1A73E8] hover:bg-[#1557B0]'
                    : 'bg-[#D93025] hover:bg-[#B3261E]'
                }`}
              >
                {busyActionId === `ban_${banTarget.id}` && (
                  <Loader2 className="w-4 h-4 animate-spin" />
                )}
                <span>{banTarget.isBanned ? 'Confirm Unban' : 'Confirm Ban Account'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In-Page Mark Refunded Confirmation Modal */}
      {refundTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#202124]/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#DADCE0] shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-[#FEF7E0] text-[#B06000] flex items-center justify-center shrink-0">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-bold text-[#202124]">
                    Mark ₹999 Refunded?
                  </h2>
                  <p className="text-xs text-[#5F6368]">
                    {refundTarget.firstName} {refundTarget.surname} · {refundTarget.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                aria-label="Close confirmation"
                className="p-1 rounded-lg text-[#5F6368] hover:bg-[#F1F3F4] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-sm text-[#5F6368] leading-relaxed">
              Confirm that the ₹999 1st-Month Sales Guarantee refund has been processed for this seller. Their account status will be updated to Refunded in Firestore.
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="h-10 px-4 rounded-lg border border-[#DADCE0] text-sm font-medium text-[#202124] hover:bg-[#F8F9FA] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyActionId === `refund_${refundTarget.id}`}
                onClick={() => void handleConfirmRefund()}
                className="h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                {busyActionId === `refund_${refundTarget.id}` && (
                  <Loader2 className="w-4 h-4 animate-spin" />
                )}
                <span>Confirm Mark Refunded</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
