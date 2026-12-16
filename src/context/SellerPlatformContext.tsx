import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updateProfile as updateFirebaseAuthProfile,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import {
  auth,
  buildFirestoreErrorInfo,
  db,
  OperationType,
  storage,
  trackFirebaseEvent,
} from '../lib/firebase';
import {
  AffiliateLinkItem,
  BusinessType,
  PayoutSettings,
  ReferralActivityItem,
  RegistrationDraft,
  SellerAccount,
  SellerCategory,
  SocialLinks,
  WithdrawalHistoryItem,
} from '../types/seller';
import { checkAffiliateContentPolicy, validateAffiliateUrl } from '../utils/contentPolicy';

const STORAGE_ACCOUNTS_KEY = 'clickbarry_seller_accounts_v1';
const STORAGE_ACTIVE_ID_KEY = 'clickbarry_active_seller_id_v1';
const STORAGE_DRAFT_KEY = 'clickbarry_registration_draft_v1';
const STORAGE_REF_KEY = 'clickbarry_ref';

function readSavedReferralCode(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (localStorage.getItem(STORAGE_REF_KEY) || '').trim();
  } catch {
    return '';
  }
}

function captureReferralFromLocation(): string {
  if (typeof window === 'undefined') return '';
  try {
    const params = new URLSearchParams(window.location.search);
    const refParam = params.get('ref')?.trim() || '';
    if (refParam) {
      localStorage.setItem(STORAGE_REF_KEY, refParam);
      return refParam;
    }
  } catch {}
  return readSavedReferralCode();
}

function normalizeTimestampToIso(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return null;
    }
  }
  return null;
}

const DEFAULT_DRAFT: RegistrationDraft = {
  step: 1,
  firstName: '',
  surname: '',
  email: '',
  password: '',
  countryCode: '+91',
  mobileNumber: '',
  businessType: 'Individual Creator',
  primaryCategory: 'Tech & Electronics',
  businessDescription: '',
  referredByCode: '',
};

function generateReferralCode(firstName: string): string {
  const clean = (firstName || 'SELLER')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 5)
    .padEnd(3, 'X');
  const suffix = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `CB-${clean}-${suffix}`;
}

function getFirebaseErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code: unknown }).code || '');
  }
  return '';
}

function isFirebaseServiceUnconfiguredError(error: unknown): boolean {
  const code = getFirebaseErrorCode(error);
  return (
    code === 'auth/operation-not-allowed' ||
    code === 'auth/configuration-not-found' ||
    code === 'auth/project-not-found'
  );
}

function isHttpsImageUrl(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

function logFirestoreIssue(error: unknown, operationType: OperationType, path: string): void {
  const info = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(info));
}

function toFirestoreSellerProfile(account: SellerAccount) {
  const walletValue = Number(account.walletBalance ?? account.referralBalance ?? 0);
  return {
    id: account.id,
    firstName: account.firstName,
    surname: account.surname,
    email: account.email,
    countryCode: account.countryCode,
    mobileNumber: account.mobileNumber,
    businessType: account.businessType,
    primaryCategory: account.primaryCategory,
    businessDescription: account.businessDescription,
    isActivated: account.isActivated,
    status: account.status ?? 'under_review',
    adminApproved: account.adminApproved ?? false,
    approvalStatus: account.approvalStatus ?? 'pending',
    approvalDate: account.approvalDate ?? null,
    approvedAt: account.approvedAt ?? null,
    isBanned: account.isBanned ?? false,
    isRefunded: account.isRefunded ?? false,
    bannedAt: account.bannedAt ?? null,
    activatedAt: account.activatedAt,
    guaranteePeriodDays: account.guaranteePeriodDays,
    guaranteeTargetMin: account.guaranteeTargetMin,
    guaranteeTargetMax: account.guaranteeTargetMax,
    guaranteeSalesCompleted: account.guaranteeSalesCompleted,
    salesCount: account.salesCount ?? account.guaranteeSalesCompleted ?? 0,
    referralCode: account.referralCode,
    referredBy: account.referredBy ?? null,
    referralBalance: walletValue,
    walletBalance: walletValue,
    profilePhoto: isHttpsImageUrl(account.profilePhoto) ? account.profilePhoto : null,
    socialLinks: account.socialLinks,
    payoutSettings: account.payoutSettings,
    paymentId: account.paymentId ?? account.razorpayPaymentId ?? null,
    paymentStatus: account.paymentStatus ?? 'paid',
    amountPaid: account.amountPaid ?? 999,
    razorpayOrderId: account.razorpayOrderId ?? null,
    razorpayPaymentId: account.razorpayPaymentId ?? account.paymentId ?? null,
  };
}

function buildFallbackSellerFromFirebaseUser(
  user: User,
  cached?: SellerAccount | null
): SellerAccount {
  const displayParts = (user.displayName || '').trim().split(/\s+/).filter(Boolean);
  const firstName = cached?.firstName || displayParts[0] || 'Seller';
  const surname = cached?.surname || displayParts.slice(1).join(' ') || 'Account';
  const walletVal = Number(cached?.walletBalance ?? cached?.referralBalance ?? 0);

  return {
    id: user.uid,
    firstName,
    surname,
    email: (user.email || cached?.email || '').toLowerCase(),
    password: '',
    countryCode: cached?.countryCode || '+91',
    mobileNumber: cached?.mobileNumber || '',
    businessType: cached?.businessType || 'Individual Creator',
    primaryCategory: cached?.primaryCategory || 'Tech & Electronics',
    businessDescription: cached?.businessDescription || '',
    isActivated: cached?.isActivated ?? true,
    status: cached?.status ?? 'under_review',
    adminApproved: cached?.adminApproved ?? false,
    approvalStatus: cached?.approvalStatus ?? 'pending',
    approvalDate: cached?.approvalDate ?? null,
    approvedAt: cached?.approvedAt ?? null,
    isBanned: cached?.isBanned ?? false,
    isRefunded: cached?.isRefunded ?? false,
    bannedAt: cached?.bannedAt ?? null,
    activatedAt: cached?.activatedAt || new Date().toISOString(),
    guaranteePeriodDays: cached?.guaranteePeriodDays ?? 30,
    guaranteeTargetMin: cached?.guaranteeTargetMin ?? 5,
    guaranteeTargetMax: cached?.guaranteeTargetMax ?? 10,
    guaranteeSalesCompleted: cached?.salesCount ?? cached?.guaranteeSalesCompleted ?? 0,
    salesCount: cached?.salesCount ?? cached?.guaranteeSalesCompleted ?? 0,
    referralCode: cached?.referralCode || generateReferralCode(firstName),
    referredBy: cached?.referredBy ?? null,
    referralBalance: walletVal,
    walletBalance: walletVal,
    profilePhoto: cached?.profilePhoto || (isHttpsImageUrl(user.photoURL) ? user.photoURL : null),
    socialLinks: cached?.socialLinks || {
      instagram: '',
      youtube: '',
      twitter: '',
      website: '',
    },
    payoutSettings: cached?.payoutSettings || {
      upiId: '',
      accountHolderName: `${firstName} ${surname}`.trim(),
      accountNumber: '',
      ifscCode: '',
    },
    affiliateLinks: cached?.affiliateLinks || [],
    referralHistory: cached?.referralHistory || [],
    withdrawalHistory: cached?.withdrawalHistory || [],
  };
}

function mergeFirestoreSellerData(
  uid: string,
  rawData: Record<string, unknown>,
  base: SellerAccount
): SellerAccount {
  const data = rawData as Partial<SellerAccount> & Record<string, unknown>;
  const syncedSales = Number(data.salesCount ?? data.guaranteeSalesCompleted ?? base.salesCount ?? 0);
  const syncedBalance = Number(data.walletBalance ?? data.referralBalance ?? base.walletBalance ?? base.referralBalance ?? 0);
  const isBanned = Boolean(data.isBanned || data.status === 'banned' || data.approvalStatus === 'banned');
  const isRefunded = Boolean(data.isRefunded || data.status === 'refunded' || data.approvalStatus === 'refunded');
  const isApproved =
    !isBanned &&
    !isRefunded &&
    (data.status === 'approved' ||
      (!data.status && Boolean(data.adminApproved || data.approvalStatus === 'approved')));
  const resolvedStatus: SellerAccount['status'] = isBanned
    ? 'banned'
    : isRefunded
    ? 'refunded'
    : isApproved
    ? 'approved'
    : 'under_review';
  const resolvedApprovalDate =
    normalizeTimestampToIso(data.approvedAt) ||
    normalizeTimestampToIso(data.approvalDate) ||
    base.approvedAt ||
    base.approvalDate ||
    null;
  const resolvedApprovedAt =
    normalizeTimestampToIso(data.approvedAt) ||
    normalizeTimestampToIso(data.approvalDate) ||
    base.approvedAt ||
    null;

  return {
    ...base,
    ...data,
    id: uid,
    password: '',
    email: (String(data.email || '') || base.email || '').toLowerCase(),
    activatedAt: normalizeTimestampToIso(data.activatedAt) || base.activatedAt,
    status: resolvedStatus,
    approvalDate: resolvedApprovalDate,
    approvedAt: resolvedApprovedAt,
    guaranteeSalesCompleted: syncedSales,
    salesCount: syncedSales,
    referralBalance: syncedBalance,
    walletBalance: syncedBalance,
    referredBy:
      typeof data.referredBy === 'string' && data.referredBy.trim()
        ? data.referredBy.trim()
        : base.referredBy ?? null,
    isBanned,
    isRefunded,
    adminApproved: isApproved,
    approvalStatus:
      resolvedStatus === 'banned'
        ? 'banned'
        : resolvedStatus === 'refunded'
        ? 'refunded'
        : resolvedStatus === 'approved'
        ? 'approved'
        : 'pending',
    socialLinks: {
      instagram: data.socialLinks?.instagram || '',
      youtube: data.socialLinks?.youtube || '',
      twitter: data.socialLinks?.twitter || '',
      website: data.socialLinks?.website || '',
    },
    payoutSettings: {
      upiId: data.payoutSettings?.upiId || '',
      accountHolderName:
        data.payoutSettings?.accountHolderName ||
        `${data.firstName || base.firstName || 'Seller'} ${data.surname || base.surname || ''}`.trim(),
      accountNumber: data.payoutSettings?.accountNumber || '',
      ifscCode: data.payoutSettings?.ifscCode || '',
    },
  };
}

async function fetchReferredSellersFromFirestore(referralCode: string): Promise<ReferralActivityItem[]> {
  if (!referralCode.trim()) return [];
  const snap = await getDocs(
    query(collection(db, 'sellers'), where('referredBy', '==', referralCode.trim()), limit(50))
  );
  const items: ReferralActivityItem[] = snap.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    const fullName = `${String(data.firstName || 'Seller')} ${String(data.surname || '')}`.trim();
    const joinedAt =
      normalizeTimestampToIso(data.activatedAt) ||
      normalizeTimestampToIso(data.createdAt) ||
      new Date().toISOString();
    return {
      id: d.id,
      referredSellerName: fullName || 'Verified Seller',
      amount: 100,
      status: 'Credited',
      createdAt: joinedAt,
    };
  });
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function fetchSellerFromFirestore(
  user: User,
  cached?: SellerAccount | null
): Promise<SellerAccount> {
  const sellerPath = `sellers/${user.uid}`;
  const sellerDocRef = doc(db, 'sellers', user.uid);
  const sellerSnap = await getDoc(sellerDocRef);

  const linksPath = `${sellerPath}/affiliateLinks`;
  const withdrawalsPath = `${sellerPath}/withdrawals`;

  const [linksSnap, withdrawalsSnap] = await Promise.all([
    getDocs(query(collection(db, 'sellers', user.uid, 'affiliateLinks'), limit(50))).catch(
      (err) => {
        logFirestoreIssue(err, OperationType.LIST, linksPath);
        return null;
      }
    ),
    getDocs(query(collection(db, 'sellers', user.uid, 'withdrawals'), limit(50))).catch((err) => {
      logFirestoreIssue(err, OperationType.LIST, withdrawalsPath);
      return null;
    }),
  ]);

  const sortByCreatedDesc = <T extends { createdAt: string }>(items: T[]): T[] =>
    [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const affiliateLinks = linksSnap
    ? sortByCreatedDesc(
        linksSnap.docs.map((d) => ({
          ...(d.data() as Omit<AffiliateLinkItem, 'id'>),
          id: d.id,
        }))
      )
    : cached?.affiliateLinks || [];

  const withdrawalHistory = withdrawalsSnap
    ? sortByCreatedDesc(
        withdrawalsSnap.docs.map((d) => ({
          ...(d.data() as Omit<WithdrawalHistoryItem, 'id'>),
          id: d.id,
        }))
      )
    : cached?.withdrawalHistory || [];

  const base = buildFallbackSellerFromFirebaseUser(user, cached);
  const resolvedSeller = sellerSnap.exists()
    ? mergeFirestoreSellerData(user.uid, sellerSnap.data() as Record<string, unknown>, base)
    : base;

  const referralHistory = resolvedSeller.referralCode
    ? await fetchReferredSellersFromFirestore(resolvedSeller.referralCode).catch((err) => {
        logFirestoreIssue(err, OperationType.LIST, 'sellers');
        return cached?.referralHistory || [];
      })
    : [];

  return {
    ...resolvedSeller,
    affiliateLinks,
    referralHistory,
    withdrawalHistory,
  };
}

export interface SnackbarNotice {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
}

interface SellerPlatformContextValue {
  currentSeller: SellerAccount | null;
  isAuthLoading: boolean;
  draft: RegistrationDraft;
  notice: SnackbarNotice | null;
  dismissNotice: () => void;
  showNotice: (message: string, type?: 'success' | 'error' | 'info') => void;
  updateDraft: (patch: Partial<RegistrationDraft>) => void;
  resetDraft: () => void;
  isEmailRegistered: (email: string) => boolean;
  loginSeller: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  activateAndRegisterSeller: (paymentProof?: {
    razorpayOrderId?: string;
    razorpayPaymentId: string;
    razorpaySignature?: string;
  }) => Promise<{
    success: boolean;
    error?: string;
    account?: SellerAccount;
  }>;
  logoutSeller: () => Promise<void>;
  addAffiliateLink: (input: {
    title: string;
    url: string;
    category: SellerCategory;
  }) => { success: boolean; error?: string; link?: AffiliateLinkItem };
  deleteAffiliateLink: (linkId: string) => void;
  recordLinkClick: (linkId: string) => void;
  withdrawReferralFunds: () => { success: boolean; error?: string; amount?: number };
  uploadSellerPhoto: (file: File) => Promise<string | null>;
  updateProfile: (payload: {
    firstName: string;
    surname: string;
    profilePhoto: string | null;
    socialLinks: SocialLinks;
  }) => void;
  updatePayoutSettings: (payoutSettings: PayoutSettings) => void;
  getRemainingGuaranteeDays: () => number;
}

const SellerPlatformContext = createContext<SellerPlatformContextValue | null>(null);

export const SellerPlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [accounts, setAccounts] = useState<SellerAccount[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_ACCOUNTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((a: SellerAccount) => a.id !== 'seller_demo_001');
        }
      }
    } catch {}
    return [];
  });

  const [activeSellerId, setActiveSellerId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_ACTIVE_ID_KEY);
    } catch {
      return null;
    }
  });

  const [isAuthLoading, setIsAuthLoading] = useState<boolean>(true);

  const [draft, setDraft] = useState<RegistrationDraft>(() => {
    const capturedRef = captureReferralFromLocation();
    try {
      const raw = localStorage.getItem(STORAGE_DRAFT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RegistrationDraft>;
        return {
          ...DEFAULT_DRAFT,
          ...parsed,
          referredByCode: capturedRef || parsed.referredByCode || '',
        };
      }
    } catch {}
    return {
      ...DEFAULT_DRAFT,
      referredByCode: capturedRef,
    };
  });

  const [notice, setNotice] = useState<SnackbarNotice | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ACCOUNTS_KEY, JSON.stringify(accounts));
    } catch {}
  }, [accounts]);

  useEffect(() => {
    try {
      if (activeSellerId) {
        localStorage.setItem(STORAGE_ACTIVE_ID_KEY, activeSellerId);
      } else {
        localStorage.removeItem(STORAGE_ACTIVE_ID_KEY);
      }
    } catch {}
  }, [activeSellerId]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_DRAFT_KEY, JSON.stringify(draft));
    } catch {}
  }, [draft]);

  // Capture ?ref=CODE immediately into localStorage ('clickbarry_ref') & registration draft
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncRefFromUrl = () => {
      const refCode = captureReferralFromLocation();
      if (refCode) {
        setDraft((prev) =>
          prev.referredByCode === refCode ? prev : { ...prev, referredByCode: refCode }
        );
      }
    };
    syncRefFromUrl();
    window.addEventListener('popstate', syncRefFromUrl);
    return () => window.removeEventListener('popstate', syncRefFromUrl);
  }, []);

  // Subscribe to Firebase Auth state changes and hydrate Firestore seller workspace
  useEffect(() => {
    let mounted = true;

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!mounted) return;

      if (!firebaseUser) {
        setIsAuthLoading(false);
        return;
      }

      try {
        const emailLower = (firebaseUser.email || '').toLowerCase();
        const cachedMatch =
          accounts.find(
            (a) => a.id === firebaseUser.uid || (emailLower && a.email.toLowerCase() === emailLower)
          ) || null;

        const hydrated = await fetchSellerFromFirestore(firebaseUser, cachedMatch);
        if (!mounted) return;

        setAccounts((prev) => {
          const filtered = prev.filter(
            (a) => a.id !== hydrated.id && (!emailLower || a.email.toLowerCase() !== emailLower)
          );
          return [hydrated, ...filtered];
        });
        setActiveSellerId(hydrated.id);
      } catch (err) {
        logFirestoreIssue(err, OperationType.GET, `sellers/${firebaseUser.uid}`);
        const emailLower = (firebaseUser.email || '').toLowerCase();
        const cachedMatch =
          accounts.find(
            (a) => a.id === firebaseUser.uid || (emailLower && a.email.toLowerCase() === emailLower)
          ) || null;
        const fallbackAccount = buildFallbackSellerFromFirebaseUser(firebaseUser, cachedMatch);
        if (!mounted) return;

        setAccounts((prev) => {
          const filtered = prev.filter(
            (a) =>
              a.id !== fallbackAccount.id && (!emailLower || a.email.toLowerCase() !== emailLower)
          );
          return [fallbackAccount, ...filtered];
        });
        setActiveSellerId(fallbackAccount.id);
      } finally {
        if (mounted) {
          setIsAuthLoading(false);
        }
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
    // Intentionally subscribe once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  const showNotice = useCallback(
    (message: string, type: 'success' | 'error' | 'info' = 'info') => {
      const id = `${Date.now()}_${Math.random()}`;
      setNotice({ id, message, type });
    },
    []
  );

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => {
      setNotice((curr) => (curr?.id === notice.id ? null : curr));
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const currentSeller = accounts.find((a) => a.id === activeSellerId) || null;
  const activeReferralCode = currentSeller?.referralCode || '';

  // Real-time Firestore listener on seller document (live Admin approval unlock & wallet updates)
  useEffect(() => {
    if (!activeSellerId || !auth.currentUser || auth.currentUser.uid !== activeSellerId) {
      return;
    }
    const sellerRef = doc(db, 'sellers', activeSellerId);
    const unsubscribeSeller = onSnapshot(
      sellerRef,
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, unknown>;
        setAccounts((prevList) =>
          prevList.map((acc) =>
            acc.id === activeSellerId
              ? mergeFirestoreSellerData(activeSellerId, data, acc)
              : acc
          )
        );
      },
      (err) => {
        logFirestoreIssue(err, OperationType.GET, `sellers/${activeSellerId}`);
      }
    );

    return () => {
      unsubscribeSeller();
    };
  }, [activeSellerId]);

  // Real-time Firestore listener for sellers referred by the current seller
  useEffect(() => {
    if (
      !activeSellerId ||
      !activeReferralCode ||
      !auth.currentUser ||
      auth.currentUser.uid !== activeSellerId
    ) {
      return;
    }

    const referredQuery = query(
      collection(db, 'sellers'),
      where('referredBy', '==', activeReferralCode),
      limit(50)
    );

    const unsubscribeReferrals = onSnapshot(
      referredQuery,
      (snap) => {
        const items: ReferralActivityItem[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          const fullName = `${String(data.firstName || 'Seller')} ${String(data.surname || '')}`.trim();
          const joinedAt =
            normalizeTimestampToIso(data.activatedAt) ||
            normalizeTimestampToIso(data.createdAt) ||
            new Date().toISOString();
          return {
            id: d.id,
            referredSellerName: fullName || 'Verified Seller',
            amount: 100,
            status: 'Credited',
            createdAt: joinedAt,
          };
        });
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

        setAccounts((prevList) =>
          prevList.map((acc) =>
            acc.id === activeSellerId ? { ...acc, referralHistory: items } : acc
          )
        );
      },
      (err) => {
        logFirestoreIssue(err, OperationType.LIST, 'sellers');
      }
    );

    return () => {
      unsubscribeReferrals();
    };
  }, [activeSellerId, activeReferralCode]);

  const updateCurrentSeller = useCallback(
    (updater: (prev: SellerAccount) => SellerAccount) => {
      if (!activeSellerId) return;
      setAccounts((prevList) =>
        prevList.map((acc) => (acc.id === activeSellerId ? updater(acc) : acc))
      );
    },
    [activeSellerId]
  );

  const updateDraft = useCallback((patch: Partial<RegistrationDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const resetDraft = useCallback(() => {
    setDraft({
      ...DEFAULT_DRAFT,
      referredByCode: readSavedReferralCode(),
    });
  }, []);

  const isEmailRegistered = useCallback(
    (email: string) => {
      const normalized = email.trim().toLowerCase();
      return accounts.some((a) => a.email.trim().toLowerCase() === normalized);
    },
    [accounts]
  );

  const loginSeller = useCallback(
    async (
      email: string,
      password: string
    ): Promise<{ success: boolean; error?: string }> => {
      const normalized = email.trim().toLowerCase();

      try {
        const credential = await signInWithEmailAndPassword(auth, normalized, password);
        const cachedMatch =
          accounts.find(
            (a) =>
              a.id === credential.user.uid || a.email.trim().toLowerCase() === normalized
          ) || null;

        let sellerProfile: SellerAccount;
        try {
          sellerProfile = await fetchSellerFromFirestore(credential.user, cachedMatch);
        } catch (firestoreErr) {
          logFirestoreIssue(firestoreErr, OperationType.GET, `sellers/${credential.user.uid}`);
          sellerProfile = buildFallbackSellerFromFirebaseUser(credential.user, cachedMatch);
        }

        setAccounts((prev) => {
          const filtered = prev.filter(
            (a) =>
              a.id !== sellerProfile.id && a.email.trim().toLowerCase() !== normalized
          );
          return [sellerProfile, ...filtered];
        });
        setActiveSellerId(sellerProfile.id);
        trackFirebaseEvent('login', { method: 'email' });
        showNotice(
          `Welcome back, ${sellerProfile.firstName} ${sellerProfile.surname}.`,
          'success'
        );
        return { success: true };
      } catch (err) {
        const code = getFirebaseErrorCode(err);

        // Fall back to local cache only if Firebase Auth provider isn't enabled yet in Console
        if (isFirebaseServiceUnconfiguredError(err)) {
          const matched = accounts.find(
            (a) => a.email.trim().toLowerCase() === normalized
          );
          if (matched && matched.password === password) {
            setActiveSellerId(matched.id);
            showNotice(`Welcome back, ${matched.firstName} ${matched.surname}.`, 'success');
            return { success: true };
          }
        }

        if (code === 'auth/too-many-requests') {
          return {
            success: false,
            error: 'Too many failed sign-in attempts. Please wait a moment and try again.',
          };
        }
        if (code === 'auth/user-disabled') {
          return {
            success: false,
            error: 'This seller account has been disabled.',
          };
        }
        if (
          code === 'auth/invalid-credential' ||
          code === 'auth/wrong-password' ||
          code === 'auth/user-not-found' ||
          code === 'auth/invalid-email'
        ) {
          return {
            success: false,
            error:
              'Invalid email or password. Please verify your credentials or register a new seller account.',
          };
        }

        return {
          success: false,
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Unable to sign in right now. Please try again.',
        };
      }
    },
    [accounts, showNotice]
  );

  const activateAndRegisterSeller = useCallback(
    async (paymentProof?: {
      razorpayOrderId?: string;
      razorpayPaymentId: string;
      razorpaySignature?: string;
    }): Promise<{
      success: boolean;
      error?: string;
      account?: SellerAccount;
    }> => {
    const cleanFirst = draft.firstName.trim() || 'Seller';
    const cleanSurname = draft.surname.trim() || 'Account';
    const normalizedEmail = draft.email.trim().toLowerCase();

    let uid = `seller_${Date.now()}`;
    let storedPassword = draft.password;

    try {
      const credential = await createUserWithEmailAndPassword(
        auth,
        normalizedEmail,
        draft.password
      );
      uid = credential.user.uid;
      storedPassword = '';

      updateFirebaseAuthProfile(credential.user, {
        displayName: `${cleanFirst} ${cleanSurname}`.trim(),
      }).catch(() => {});
    } catch (err) {
      const code = getFirebaseErrorCode(err);

      if (!isFirebaseServiceUnconfiguredError(err)) {
        if (code === 'auth/email-already-in-use') {
          return {
            success: false,
            error:
              'An account with this email is already registered. Please sign in from the Login page.',
          };
        }
        if (code === 'auth/weak-password') {
          return {
            success: false,
            error: 'Password must be at least 6 characters long.',
          };
        }
        if (code === 'auth/invalid-email') {
          return {
            success: false,
            error: 'Please provide a valid email address.',
          };
        }
        return {
          success: false,
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Registration failed. Please check your details and try again.',
        };
      }
    }

    const savedRefCode = (readSavedReferralCode() || draft.referredByCode || '').trim();
    const generatedCode = generateReferralCode(cleanFirst);
    const effectiveReferredBy =
      savedRefCode && savedRefCode !== generatedCode ? savedRefCode : null;

    const newAccount: SellerAccount = {
      id: uid,
      firstName: cleanFirst,
      surname: cleanSurname,
      email: normalizedEmail,
      password: storedPassword,
      countryCode: draft.countryCode || '+91',
      mobileNumber: draft.mobileNumber.trim(),
      businessType: draft.businessType as BusinessType,
      primaryCategory: draft.primaryCategory as SellerCategory,
      businessDescription: draft.businessDescription.trim(),
      isActivated: true,
      status: 'under_review',
      adminApproved: false,
      approvalStatus: 'pending',
      approvalDate: null,
      approvedAt: null,
      isBanned: false,
      isRefunded: false,
      bannedAt: null,
      activatedAt: new Date().toISOString(),
      guaranteePeriodDays: 30,
      guaranteeTargetMin: 5,
      guaranteeTargetMax: 10,
      guaranteeSalesCompleted: 0,
      salesCount: 0,
      referralCode: generatedCode,
      referredBy: effectiveReferredBy,
      referralBalance: 0,
      walletBalance: 0,
      profilePhoto: null,
      socialLinks: {
        instagram: '',
        youtube: '',
        twitter: '',
        website: '',
      },
      payoutSettings: {
        upiId: '',
        accountHolderName: `${cleanFirst} ${cleanSurname}`,
        accountNumber: '',
        ifscCode: '',
      },
      affiliateLinks: [],
      referralHistory: [],
      withdrawalHistory: [],
      paymentId: paymentProof?.razorpayPaymentId ?? null,
      paymentStatus: 'paid',
      amountPaid: 999,
      razorpayOrderId: paymentProof?.razorpayOrderId ?? null,
      razorpayPaymentId: paymentProof?.razorpayPaymentId ?? null,
    };

    if (auth.currentUser && auth.currentUser.uid === uid) {
      const sellerPath = `sellers/${uid}`;
      try {
        await setDoc(doc(db, 'sellers', uid), toFirestoreSellerProfile(newAccount));
      } catch (err) {
        logFirestoreIssue(err, OperationType.CREATE, sellerPath);
      }

      if (effectiveReferredBy) {
        try {
          const referrerQuery = query(
            collection(db, 'sellers'),
            where('referralCode', '==', effectiveReferredBy),
            limit(1)
          );
          const referrerSnap = await getDocs(referrerQuery);
          if (!referrerSnap.empty) {
            const referrerDoc = referrerSnap.docs[0];
            if (referrerDoc.id !== uid) {
              await updateDoc(referrerDoc.ref, {
                walletBalance: increment(100),
                referralBalance: increment(100),
              });
            }
          }
        } catch (err) {
          logFirestoreIssue(err, OperationType.UPDATE, 'sellers');
        }
      }
    }

    try {
      localStorage.removeItem(STORAGE_REF_KEY);
    } catch {}

    setAccounts((prev) => {
      const filtered = prev
        .filter((a) => a.id !== uid && a.email.toLowerCase() !== normalizedEmail)
        .map((a) => {
          if (
            effectiveReferredBy &&
            a.referralCode === effectiveReferredBy &&
            !(auth.currentUser && auth.currentUser.uid === uid)
          ) {
            const nextBal = Number(a.walletBalance ?? a.referralBalance ?? 0) + 100;
            return {
              ...a,
              walletBalance: nextBal,
              referralBalance: nextBal,
            };
          }
          return a;
        });
      return [newAccount, ...filtered];
    });
    setActiveSellerId(uid);
    setDraft(DEFAULT_DRAFT);
    trackFirebaseEvent('seller_activation_complete', {
      currency: 'INR',
      value: 999,
    });
    showNotice(
      '₹999 Lifetime Seller Access activated! Your account is now under compliance review (7–14 days).',
      'success'
    );
    return { success: true, account: newAccount };
  }, [draft, showNotice]);

  const logoutSeller = useCallback(async () => {
    setActiveSellerId(null);
    try {
      await signOut(auth);
    } catch {
      // Clear local session even if Firebase signOut throws
    }
    showNotice('You have been logged out securely.', 'info');
  }, [showNotice]);

  const addAffiliateLink = useCallback(
    (input: {
      title: string;
      url: string;
      category: SellerCategory;
    }): { success: boolean; error?: string; link?: AffiliateLinkItem } => {
      const isApproved = currentSeller?.status === 'approved';
      if (!currentSeller || !isApproved) {
        return {
          success: false,
          error:
            'Your seller account is currently under review. You cannot list affiliate links until your account is approved by the Admin.',
        };
      }
      if (currentSeller.isBanned) {
        return {
          success: false,
          error: 'This seller account is suspended and cannot publish links.',
        };
      }

      const title = input.title.trim();
      if (title.length < 3) {
        return {
          success: false,
          error: 'Please enter a descriptive product title (at least 3 characters).',
        };
      }

      const urlCheck = validateAffiliateUrl(input.url);
      if (!urlCheck.valid) {
        return { success: false, error: urlCheck.error };
      }

      const policyCheck = checkAffiliateContentPolicy(title, urlCheck.normalizedUrl);
      if (!policyCheck.allowed) {
        return { success: false, error: policyCheck.reason };
      }

      const newLink: AffiliateLinkItem = {
        id: `link_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title,
        url: urlCheck.normalizedUrl,
        category: input.category,
        clicks: 0,
        sales: 0,
        status: 'Active',
        createdAt: new Date().toISOString(),
      };

      updateCurrentSeller((prev) => ({
        ...prev,
        affiliateLinks: [newLink, ...prev.affiliateLinks],
      }));

      if (auth.currentUser && activeSellerId === auth.currentUser.uid) {
        const path = `sellers/${auth.currentUser.uid}/affiliateLinks/${newLink.id}`;
        setDoc(
          doc(db, 'sellers', auth.currentUser.uid, 'affiliateLinks', newLink.id),
          newLink
        ).catch((err) => logFirestoreIssue(err, OperationType.CREATE, path));
      }

      trackFirebaseEvent('publish_affiliate_link', { category: input.category });
      showNotice(`Published "${title}" to your active affiliate links.`, 'success');
      return { success: true, link: newLink };
    },
    [activeSellerId, currentSeller, updateCurrentSeller, showNotice]
  );

  const deleteAffiliateLink = useCallback(
    (linkId: string) => {
      updateCurrentSeller((prev) => ({
        ...prev,
        affiliateLinks: prev.affiliateLinks.filter((item) => item.id !== linkId),
      }));

      if (auth.currentUser && activeSellerId === auth.currentUser.uid) {
        const path = `sellers/${auth.currentUser.uid}/affiliateLinks/${linkId}`;
        deleteDoc(doc(db, 'sellers', auth.currentUser.uid, 'affiliateLinks', linkId)).catch(
          (err) => logFirestoreIssue(err, OperationType.DELETE, path)
        );
      }

      showNotice('Affiliate link removed.', 'info');
    },
    [activeSellerId, updateCurrentSeller, showNotice]
  );

  const recordLinkClick = useCallback(
    (linkId: string) => {
      updateCurrentSeller((prev) => ({
        ...prev,
        affiliateLinks: prev.affiliateLinks.map((item) =>
          item.id === linkId ? { ...item, clicks: item.clicks + 1 } : item
        ),
      }));

      if (auth.currentUser && activeSellerId === auth.currentUser.uid) {
        const path = `sellers/${auth.currentUser.uid}/affiliateLinks/${linkId}`;
        updateDoc(doc(db, 'sellers', auth.currentUser.uid, 'affiliateLinks', linkId), {
          clicks: increment(1),
        }).catch((err) => logFirestoreIssue(err, OperationType.UPDATE, path));
      }
    },
    [activeSellerId, updateCurrentSeller]
  );

  const withdrawReferralFunds = useCallback((): {
    success: boolean;
    error?: string;
    amount?: number;
  } => {
    if (!currentSeller) {
      return { success: false, error: 'Not authenticated.' };
    }
    const currentWalletBalance = Number(
      currentSeller.walletBalance ?? currentSeller.referralBalance ?? 0
    );
    if (currentWalletBalance < 500) {
      return {
        success: false,
        error:
          'Minimum withdrawal threshold is ₹500. Refer more verified sellers to unlock payout.',
      };
    }

    const { upiId, accountNumber, ifscCode } = currentSeller.payoutSettings;
    const hasUpi = upiId.trim().length > 0;
    const hasBank = accountNumber.trim().length >= 6 && ifscCode.trim().length >= 8;

    if (!hasUpi && !hasBank) {
      return {
        success: false,
        error:
          'Please save a UPI ID or Bank Account in Profile & Payouts before withdrawing funds.',
      };
    }

    const amountToWithdraw = currentWalletBalance;
    const destination = hasUpi
      ? `UPI • ${upiId.trim()}`
      : `Bank • ****${accountNumber.trim().slice(-4)} (${ifscCode.trim().toUpperCase()})`;

    const withdrawalRecord: WithdrawalHistoryItem = {
      id: `wd_${Date.now()}`,
      amount: amountToWithdraw,
      destination,
      status: 'Processing',
      createdAt: new Date().toISOString(),
    };

    updateCurrentSeller((prev) => ({
      ...prev,
      referralBalance: 0,
      walletBalance: 0,
      withdrawalHistory: [withdrawalRecord, ...prev.withdrawalHistory],
    }));

    if (auth.currentUser && activeSellerId === auth.currentUser.uid) {
      const uid = auth.currentUser.uid;
      setDoc(doc(db, 'sellers', uid, 'withdrawals', withdrawalRecord.id), withdrawalRecord).catch(
        (err) =>
          logFirestoreIssue(
            err,
            OperationType.CREATE,
            `sellers/${uid}/withdrawals/${withdrawalRecord.id}`
          )
      );
      setDoc(doc(db, 'withdrawals', withdrawalRecord.id), {
        ...withdrawalRecord,
        sellerId: uid,
        sellerName: `${currentSeller.firstName} ${currentSeller.surname}`.trim(),
        sellerEmail: currentSeller.email,
      }).catch((err) =>
        logFirestoreIssue(err, OperationType.CREATE, `withdrawals/${withdrawalRecord.id}`)
      );
      updateDoc(doc(db, 'sellers', uid), {
        referralBalance: 0,
        walletBalance: 0,
      }).catch((err) => logFirestoreIssue(err, OperationType.UPDATE, `sellers/${uid}`));
    }

    trackFirebaseEvent('withdrawal_requested', { amount: amountToWithdraw });
    showNotice(`Withdrawal of ₹${amountToWithdraw} submitted to ${destination}.`, 'success');
    return { success: true, amount: amountToWithdraw };
  }, [activeSellerId, currentSeller, updateCurrentSeller, showNotice]);

  const uploadSellerPhoto = useCallback(
    async (file: File): Promise<string | null> => {
      const readLocalDataUrl = (): Promise<string | null> =>
        new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => {
            resolve(typeof reader.result === 'string' ? reader.result : null);
          };
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(file);
        });

      if (auth.currentUser && activeSellerId === auth.currentUser.uid) {
        try {
          const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
          const storageRef = ref(
            storage,
            `sellers/${auth.currentUser.uid}/profile/${Date.now()}_${safeName}`
          );
          await uploadBytes(storageRef, file, {
            contentType: file.type || 'image/jpeg',
          });
          const downloadUrl = await getDownloadURL(storageRef);
          showNotice('Profile photo uploaded to Firebase Storage.', 'success');
          return downloadUrl;
        } catch {
          // Storage rules might not be enabled yet in Firebase Console; fall back locally
          const localUrl = await readLocalDataUrl();
          if (localUrl) {
            showNotice('Photo loaded locally. Click Save Profile to apply.', 'info');
          }
          return localUrl;
        }
      }

      return readLocalDataUrl();
    },
    [activeSellerId, showNotice]
  );

  const updateProfile = useCallback(
    (payload: {
      firstName: string;
      surname: string;
      profilePhoto: string | null;
      socialLinks: SocialLinks;
    }) => {
      const cleanFirst = payload.firstName.trim() || currentSeller?.firstName || 'Seller';
      const cleanSurname = payload.surname.trim() || currentSeller?.surname || 'Account';

      updateCurrentSeller((prev) => ({
        ...prev,
        firstName: cleanFirst,
        surname: cleanSurname,
        profilePhoto: payload.profilePhoto,
        socialLinks: payload.socialLinks,
      }));

      if (auth.currentUser && activeSellerId === auth.currentUser.uid) {
        const uid = auth.currentUser.uid;
        const safePhotoUrl = isHttpsImageUrl(payload.profilePhoto) ? payload.profilePhoto : null;

        updateDoc(doc(db, 'sellers', uid), {
          firstName: cleanFirst,
          surname: cleanSurname,
          profilePhoto: safePhotoUrl,
          socialLinks: payload.socialLinks,
        }).catch((err) => logFirestoreIssue(err, OperationType.UPDATE, `sellers/${uid}`));

        updateFirebaseAuthProfile(auth.currentUser, {
          displayName: `${cleanFirst} ${cleanSurname}`.trim(),
          photoURL: safePhotoUrl || undefined,
        }).catch(() => {});
      }

      showNotice('Seller profile updated successfully.', 'success');
    },
    [activeSellerId, currentSeller?.firstName, currentSeller?.surname, updateCurrentSeller, showNotice]
  );

  const updatePayoutSettings = useCallback(
    (payoutSettings: PayoutSettings) => {
      updateCurrentSeller((prev) => ({
        ...prev,
        payoutSettings,
      }));

      if (auth.currentUser && activeSellerId === auth.currentUser.uid) {
        const uid = auth.currentUser.uid;
        updateDoc(doc(db, 'sellers', uid), {
          payoutSettings,
        }).catch((err) => logFirestoreIssue(err, OperationType.UPDATE, `sellers/${uid}`));
      }

      showNotice('Payout settings saved.', 'success');
    },
    [activeSellerId, updateCurrentSeller, showNotice]
  );

  const getRemainingGuaranteeDays = useCallback((): number => {
    if (!currentSeller || currentSeller.status !== 'approved') return 30;
    const startDate =
      currentSeller.approvedAt || currentSeller.approvalDate || currentSeller.activatedAt;
    if (!startDate) return 30;
    const elapsedMs = Date.now() - new Date(startDate).getTime();
    const elapsedDays = Math.floor(elapsedMs / (1000 * 60 * 60 * 24));
    return Math.max(0, 30 - Math.max(0, elapsedDays));
  }, [currentSeller]);

  return (
    <SellerPlatformContext.Provider
      value={{
        currentSeller,
        isAuthLoading,
        draft,
        notice,
        dismissNotice,
        showNotice,
        updateDraft,
        resetDraft,
        isEmailRegistered,
        loginSeller,
        activateAndRegisterSeller,
        logoutSeller,
        addAffiliateLink,
        deleteAffiliateLink,
        recordLinkClick,
        withdrawReferralFunds,
        uploadSellerPhoto,
        updateProfile,
        updatePayoutSettings,
        getRemainingGuaranteeDays,
      }}
    >
      {children}
    </SellerPlatformContext.Provider>
  );
};

export function useSellerPlatform(): SellerPlatformContextValue {
  const ctx = useContext(SellerPlatformContext);
  if (!ctx) {
    throw new Error('useSellerPlatform must be used within SellerPlatformProvider');
  }
  return ctx;
}
