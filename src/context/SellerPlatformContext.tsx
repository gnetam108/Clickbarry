import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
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

export const DEMO_SELLER_EMAIL = 'demo.seller@clickbarry.com';
export const DEMO_SELLER_PASSWORD = 'Seller@123';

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

function createSeedDemoSeller(): SellerAccount {
  const now = new Date();
  const activatedDate = new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000).toISOString();
  return {
    id: 'seller_demo_001',
    firstName: 'Aarav',
    surname: 'Mehta',
    email: DEMO_SELLER_EMAIL,
    password: DEMO_SELLER_PASSWORD,
    countryCode: '+91',
    mobileNumber: '9876543210',
    businessType: 'Digital Marketer',
    primaryCategory: 'Software/SaaS',
    businessDescription:
      'Curating verified SaaS tools, cloud productivity suites, and creator hardware deals for Indian startups and freelancers.',
    isActivated: true,
    activatedAt: activatedDate,
    guaranteePeriodDays: 30,
    guaranteeTargetMin: 5,
    guaranteeTargetMax: 10,
    guaranteeSalesCompleted: 2,
    referralCode: 'CB-AARAV-9042',
    referralBalance: 300,
    profilePhoto: null,
    socialLinks: {
      instagram: 'https://instagram.com/aarav.techdeals',
      youtube: 'https://youtube.com/@aaravreviews',
      twitter: 'https://x.com/aaravmehta',
      website: 'https://aaravdigital.in',
    },
    payoutSettings: {
      upiId: 'aarav.mehta@okicici',
      accountHolderName: 'Aarav Mehta',
      accountNumber: '50100482910421',
      ifscCode: 'HDFC0001234',
    },
    affiliateLinks: [
      {
        id: 'link_demo_1',
        title: 'CloudFlow Pro Annual Workspace Plan',
        url: 'https://partner.cloudflow.example.com/offer?ref=aarav',
        category: 'Software/SaaS',
        clicks: 148,
        sales: 2,
        status: 'Active',
        createdAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(),
      },
      {
        id: 'link_demo_2',
        title: 'Keychron K2 Wireless Mechanical Keyboard',
        url: 'https://store.keycraft.example.com/k2-pro?aff=clickbarry',
        category: 'Tech & Electronics',
        clicks: 94,
        sales: 0,
        status: 'Active',
        createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
    ],
    referralHistory: [
      {
        id: 'ref_demo_1',
        referredSellerName: 'Priya Nair',
        amount: 100,
        status: 'Credited',
        createdAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(),
      },
      {
        id: 'ref_demo_2',
        referredSellerName: 'Rohan Kulkarni',
        amount: 100,
        status: 'Credited',
        createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
      {
        id: 'ref_demo_3',
        referredSellerName: 'Sneha Verma',
        amount: 100,
        status: 'Credited',
        createdAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000).toISOString(),
      },
    ],
    withdrawalHistory: [],
  };
}

export interface SnackbarNotice {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
}

interface SellerPlatformContextValue {
  currentSeller: SellerAccount | null;
  draft: RegistrationDraft;
  notice: SnackbarNotice | null;
  dismissNotice: () => void;
  showNotice: (message: string, type?: 'success' | 'error' | 'info') => void;
  updateDraft: (patch: Partial<RegistrationDraft>) => void;
  resetDraft: () => void;
  isEmailRegistered: (email: string) => boolean;
  loginSeller: (email: string, password: string) => { success: boolean; error?: string };
  loginDemoSeller: () => SellerAccount;
  activateAndRegisterSeller: () => SellerAccount;
  logoutSeller: () => void;
  addAffiliateLink: (input: {
    title: string;
    url: string;
    category: SellerCategory;
  }) => { success: boolean; error?: string; link?: AffiliateLinkItem };
  deleteAffiliateLink: (linkId: string) => void;
  recordLinkClick: (linkId: string) => void;
  simulateReferralBonus: () => void;
  withdrawReferralFunds: () => { success: boolean; error?: string; amount?: number };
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

const SIMULATED_REFERRED_SELLERS = [
  'Vikram Sharma',
  'Ananya Iyer',
  'Kabir Malhotra',
  'Neha Gupta',
  'Devansh Patel',
  'Meera Krishnan',
  'Siddharth Joshi',
  'Pooja Deshmukh',
];

export const SellerPlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [accounts, setAccounts] = useState<SellerAccount[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_ACCOUNTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {}
    return [createSeedDemoSeller()];
  });

  const [activeSellerId, setActiveSellerId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_ACTIVE_ID_KEY);
    } catch {
      return null;
    }
  });

  const [draft, setDraft] = useState<RegistrationDraft>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_DRAFT_KEY);
      if (raw) {
        return { ...DEFAULT_DRAFT, ...JSON.parse(raw) };
      }
    } catch {}
    return DEFAULT_DRAFT;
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

  // Capture ?ref=CODE into registration draft if present in URL
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const ref = params.get('ref')?.trim();
    if (ref) {
      setDraft((prev) => ({ ...prev, referredByCode: ref }));
    }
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
    setDraft(DEFAULT_DRAFT);
  }, []);

  const isEmailRegistered = useCallback(
    (email: string) => {
      const normalized = email.trim().toLowerCase();
      return accounts.some((a) => a.email.trim().toLowerCase() === normalized);
    },
    [accounts]
  );

  const loginSeller = useCallback(
    (email: string, password: string): { success: boolean; error?: string } => {
      const normalized = email.trim().toLowerCase();
      const matched = accounts.find((a) => a.email.trim().toLowerCase() === normalized);
      if (!matched) {
        return {
          success: false,
          error: 'No seller account found for this email address. Please register first.',
        };
      }
      if (matched.password !== password) {
        return {
          success: false,
          error: 'Incorrect password. Please double-check your password and try again.',
        };
      }
      setActiveSellerId(matched.id);
      showNotice(`Welcome back, ${matched.firstName} ${matched.surname}.`, 'success');
      return { success: true };
    },
    [accounts, showNotice]
  );

  const loginDemoSeller = useCallback((): SellerAccount => {
    let demo = accounts.find((a) => a.email.toLowerCase() === DEMO_SELLER_EMAIL);
    if (!demo) {
      demo = createSeedDemoSeller();
      setAccounts((prev) => [demo!, ...prev]);
    }
    setActiveSellerId(demo.id);
    showNotice(`Signed in as demo verified seller (${demo.firstName} ${demo.surname}).`, 'success');
    return demo;
  }, [accounts, showNotice]);

  const activateAndRegisterSeller = useCallback((): SellerAccount => {
    const newId = `seller_${Date.now()}`;
    const cleanFirst = draft.firstName.trim() || 'Seller';
    const cleanSurname = draft.surname.trim() || 'Account';
    const normalizedEmail = draft.email.trim().toLowerCase();

    const newAccount: SellerAccount = {
      id: newId,
      firstName: cleanFirst,
      surname: cleanSurname,
      email: normalizedEmail,
      password: draft.password,
      countryCode: draft.countryCode || '+91',
      mobileNumber: draft.mobileNumber.trim(),
      businessType: draft.businessType as BusinessType,
      primaryCategory: draft.primaryCategory as SellerCategory,
      businessDescription: draft.businessDescription.trim(),
      isActivated: true,
      activatedAt: new Date().toISOString(),
      guaranteePeriodDays: 30,
      guaranteeTargetMin: 5,
      guaranteeTargetMax: 10,
      guaranteeSalesCompleted: 0,
      referralCode: generateReferralCode(cleanFirst),
      referralBalance: 0,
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
    };

    setAccounts((prev) => {
      const filtered = prev.filter((a) => a.email.toLowerCase() !== normalizedEmail);
      return [newAccount, ...filtered];
    });
    setActiveSellerId(newId);
    setDraft(DEFAULT_DRAFT);
    showNotice('₹999 Lifetime Seller Access activated! Welcome to your Clickbarry workspace.', 'success');
    return newAccount;
  }, [draft, showNotice]);

  const logoutSeller = useCallback(() => {
    setActiveSellerId(null);
    showNotice('You have been logged out securely.', 'info');
  }, [showNotice]);

  const addAffiliateLink = useCallback(
    (input: {
      title: string;
      url: string;
      category: SellerCategory;
    }): { success: boolean; error?: string; link?: AffiliateLinkItem } => {
      const title = input.title.trim();
      if (title.length < 3) {
        return { success: false, error: 'Please enter a descriptive product title (at least 3 characters).' };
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

      showNotice(`Published "${title}" to your active affiliate links.`, 'success');
      return { success: true, link: newLink };
    },
    [updateCurrentSeller, showNotice]
  );

  const deleteAffiliateLink = useCallback(
    (linkId: string) => {
      updateCurrentSeller((prev) => ({
        ...prev,
        affiliateLinks: prev.affiliateLinks.filter((item) => item.id !== linkId),
      }));
      showNotice('Affiliate link removed.', 'info');
    },
    [updateCurrentSeller, showNotice]
  );

  const recordLinkClick = useCallback(
    (linkId: string) => {
      updateCurrentSeller((prev) => ({
        ...prev,
        affiliateLinks: prev.affiliateLinks.map((item) =>
          item.id === linkId ? { ...item, clicks: item.clicks + 1 } : item
        ),
      }));
    },
    [updateCurrentSeller]
  );

  const simulateReferralBonus = useCallback(() => {
    updateCurrentSeller((prev) => {
      const index = prev.referralHistory.length % SIMULATED_REFERRED_SELLERS.length;
      const newEntry: ReferralActivityItem = {
        id: `ref_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        referredSellerName: SIMULATED_REFERRED_SELLERS[index],
        amount: 100,
        status: 'Credited',
        createdAt: new Date().toISOString(),
      };
      return {
        ...prev,
        referralBalance: prev.referralBalance + 100,
        referralHistory: [newEntry, ...prev.referralHistory],
      };
    });
    showNotice('₹100 instant referral commission credited to your wallet!', 'success');
  }, [updateCurrentSeller, showNotice]);

  const withdrawReferralFunds = useCallback((): {
    success: boolean;
    error?: string;
    amount?: number;
  } => {
    if (!currentSeller) {
      return { success: false, error: 'Not authenticated.' };
    }
    if (currentSeller.referralBalance < 500) {
      return {
        success: false,
        error: 'Minimum withdrawal threshold is ₹500. Refer more verified sellers to unlock payout.',
      };
    }

    const { upiId, accountNumber, ifscCode } = currentSeller.payoutSettings;
    const hasUpi = upiId.trim().length > 0;
    const hasBank = accountNumber.trim().length >= 6 && ifscCode.trim().length >= 8;

    if (!hasUpi && !hasBank) {
      return {
        success: false,
        error: 'Please save a UPI ID or Bank Account in Profile & Payouts before withdrawing funds.',
      };
    }

    const amountToWithdraw = currentSeller.referralBalance;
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
      withdrawalHistory: [withdrawalRecord, ...prev.withdrawalHistory],
    }));

    showNotice(`Withdrawal of ₹${amountToWithdraw} submitted to ${destination}.`, 'success');
    return { success: true, amount: amountToWithdraw };
  }, [currentSeller, updateCurrentSeller, showNotice]);

  const updateProfile = useCallback(
    (payload: {
      firstName: string;
      surname: string;
      profilePhoto: string | null;
      socialLinks: SocialLinks;
    }) => {
      updateCurrentSeller((prev) => ({
        ...prev,
        firstName: payload.firstName.trim() || prev.firstName,
        surname: payload.surname.trim() || prev.surname,
        profilePhoto: payload.profilePhoto,
        socialLinks: payload.socialLinks,
      }));
      showNotice('Seller profile updated successfully.', 'success');
    },
    [updateCurrentSeller, showNotice]
  );

  const updatePayoutSettings = useCallback(
    (payoutSettings: PayoutSettings) => {
      updateCurrentSeller((prev) => ({
        ...prev,
        payoutSettings,
      }));
      showNotice('Payout settings saved.', 'success');
    },
    [updateCurrentSeller, showNotice]
  );

  const getRemainingGuaranteeDays = useCallback((): number => {
    if (!currentSeller?.activatedAt) return 30;
    const elapsedMs = Date.now() - new Date(currentSeller.activatedAt).getTime();
    const elapsedDays = Math.floor(elapsedMs / (1000 * 60 * 60 * 24));
    return Math.max(0, 30 - Math.max(0, elapsedDays));
  }, [currentSeller]);

  return (
    <SellerPlatformContext.Provider
      value={{
        currentSeller,
        draft,
        notice,
        dismissNotice,
        showNotice,
        updateDraft,
        resetDraft,
        isEmailRegistered,
        loginSeller,
        loginDemoSeller,
        activateAndRegisterSeller,
        logoutSeller,
        addAffiliateLink,
        deleteAffiliateLink,
        recordLinkClick,
        simulateReferralBonus,
        withdrawReferralFunds,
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
