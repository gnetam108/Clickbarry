import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Link2,
  Gift,
  UserCog,
  LogOut,
  Search,
  BadgeCheck,
  MousePointerClick,
  ShieldCheck,
  Wallet,
  AlertTriangle,
  Copy,
  Check,
  Trash2,
  Plus,
  Clock,
  Lock,
  Upload,
  Menu,
  X,
  ArrowUpRight,
  Building2,
  Smartphone,
  CheckCircle2,
  Loader2,
  Headphones,
  Mail,
  Send,
  HelpCircle,
} from 'lucide-react';
import {
  addDoc,
  collection,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { auth, buildFirestoreErrorInfo, db, OperationType } from '../lib/firebase';
import { ClickbarryLogo } from '../components/ClickbarryLogo';
import { useSellerPlatform } from '../context/SellerPlatformContext';
import {
  DashboardSection,
  SELLER_CATEGORIES,
  SellerCategory,
  SUPPORT_TICKET_CATEGORIES,
  SupportTicketCategory,
  SupportTicketRecord,
} from '../types/seller';
import { validateIfscCode, validateUpiId } from '../utils/contentPolicy';

const SIDEBAR_ITEMS: Array<{
  id: DashboardSection;
  label: string;
  headerTitle: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    headerTitle: 'Dashboard',
    icon: LayoutDashboard,
  },
  {
    id: 'links',
    label: 'Affiliate Links',
    headerTitle: 'Affiliate Links',
    icon: Link2,
  },
  {
    id: 'referrals',
    label: 'Referral Program (₹100/ref)',
    headerTitle: 'Referral Program',
    icon: Gift,
  },
  {
    id: 'profile',
    label: 'Profile & Payouts',
    headerTitle: 'Profile & Payouts',
    icon: UserCog,
  },
  {
    id: 'support',
    label: 'Customer Support',
    headerTitle: 'Customer Support',
    icon: Headphones,
  },
];

export const SellerWorkspacePage: React.FC = () => {
  const navigate = useNavigate();
  const {
    currentSeller,
    logoutSeller,
    addAffiliateLink,
    deleteAffiliateLink,
    recordLinkClick,
    withdrawReferralFunds,
    uploadSellerPhoto,
    updateProfile,
    updatePayoutSettings,
    getRemainingGuaranteeDays,
    showNotice,
  } = useSellerPlatform();

  const [activeSection, setActiveSection] = useState<DashboardSection>('dashboard');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'All' | SellerCategory>('All');

  // Add New Affiliate Link card state
  const [newTitle, setNewTitle] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newCategory, setNewCategory] = useState<SellerCategory>(
    currentSeller?.primaryCategory || 'Tech & Electronics'
  );
  const [linkFormError, setLinkFormError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Referral Program state
  const [copiedRefLink, setCopiedRefLink] = useState(false);
  const [withdrawError, setWithdrawError] = useState('');
  const [withdrawConfirmOpen, setWithdrawConfirmOpen] = useState(false);

  // Profile & Payouts form state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [firstName, setFirstName] = useState(currentSeller?.firstName || '');
  const [surname, setSurname] = useState(currentSeller?.surname || '');
  const [profilePhoto, setProfilePhoto] = useState<string | null>(
    currentSeller?.profilePhoto || null
  );
  const [socialInstagram, setSocialInstagram] = useState(
    currentSeller?.socialLinks.instagram || ''
  );
  const [socialYoutube, setSocialYoutube] = useState(
    currentSeller?.socialLinks.youtube || ''
  );
  const [socialTwitter, setSocialTwitter] = useState(
    currentSeller?.socialLinks.twitter || ''
  );
  const [socialWebsite, setSocialWebsite] = useState(
    currentSeller?.socialLinks.website || ''
  );
  const [profileSavedFlag, setProfileSavedFlag] = useState(false);

  const [upiId, setUpiId] = useState(currentSeller?.payoutSettings.upiId || '');
  const [accountHolderName, setAccountHolderName] = useState(
    currentSeller?.payoutSettings.accountHolderName || ''
  );
  const [accountNumber, setAccountNumber] = useState(
    currentSeller?.payoutSettings.accountNumber || ''
  );
  const [ifscCode, setIfscCode] = useState(currentSeller?.payoutSettings.ifscCode || '');
  const [payoutError, setPayoutError] = useState('');
  const [payoutSavedFlag, setPayoutSavedFlag] = useState(false);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);

  // Customer Support state
  const [copiedSupportEmail, setCopiedSupportEmail] = useState(false);
  const [ticketCategory, setTicketCategory] = useState<SupportTicketCategory>(
    'Account Approval (7-14 Days)'
  );
  const [ticketMessage, setTicketMessage] = useState('');
  const [ticketError, setTicketError] = useState('');
  const [ticketSuccess, setTicketSuccess] = useState('');
  const [isSubmittingTicket, setIsSubmittingTicket] = useState(false);
  const [myTickets, setMyTickets] = useState<SupportTicketRecord[]>([]);

  useEffect(() => {
    if (!currentSeller) return;
    setNewCategory(currentSeller.primaryCategory || 'Tech & Electronics');
    setFirstName(currentSeller.firstName || '');
    setSurname(currentSeller.surname || '');
    setProfilePhoto(currentSeller.profilePhoto || null);
    setSocialInstagram(currentSeller.socialLinks.instagram || '');
    setSocialYoutube(currentSeller.socialLinks.youtube || '');
    setSocialTwitter(currentSeller.socialLinks.twitter || '');
    setSocialWebsite(currentSeller.socialLinks.website || '');
    setUpiId(currentSeller.payoutSettings.upiId || '');
    setAccountHolderName(currentSeller.payoutSettings.accountHolderName || '');
    setAccountNumber(currentSeller.payoutSettings.accountNumber || '');
    setIfscCode(currentSeller.payoutSettings.ifscCode || '');
    // Sync form controls whenever authenticated seller switches or hydrates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSeller?.id]);

  // Subscribe in real time to this seller's submitted support tickets
  useEffect(() => {
    if (!currentSeller?.id || !auth.currentUser || auth.currentUser.uid !== currentSeller.id) {
      return;
    }
    const q = query(
      collection(db, 'support_tickets'),
      where('sellerId', '==', currentSeller.id),
      limit(25)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: SupportTicketRecord[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          const rawCreated = data.createdAt;
          let createdIso = new Date().toISOString();
          if (typeof rawCreated === 'string' && rawCreated.trim()) {
            createdIso = rawCreated;
          } else if (
            rawCreated &&
            typeof rawCreated === 'object' &&
            'toDate' in rawCreated &&
            typeof (rawCreated as { toDate?: unknown }).toDate === 'function'
          ) {
            try {
              createdIso = (rawCreated as { toDate: () => Date }).toDate().toISOString();
            } catch {}
          }
          return {
            id: d.id,
            sellerId: String(data.sellerId || currentSeller.id),
            sellerName: String(data.sellerName || ''),
            sellerEmail: String(data.sellerEmail || currentSeller.email),
            category: String(data.category || 'Other'),
            message: String(data.message || ''),
            status: data.status === 'resolved' ? 'resolved' : 'open',
            createdAt: createdIso,
          };
        });
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setMyTickets(list);
      },
      (err) => {
        const info = buildFirestoreErrorInfo(err, OperationType.LIST, 'support_tickets');
        console.error('Firestore Error: ', JSON.stringify(info));
      }
    );
    return () => unsub();
  }, [currentSeller?.id, currentSeller?.email]);

  const filteredLinks = useMemo(() => {
    if (!currentSeller) return [];
    const q = searchQuery.trim().toLowerCase();
    return currentSeller.affiliateLinks.filter((item) => {
      const matchesCategory = categoryFilter === 'All' || item.category === categoryFilter;
      if (!matchesCategory) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [currentSeller, searchQuery, categoryFilter]);

  if (!currentSeller) {
    return null;
  }

  if (currentSeller.isBanned) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-2xl border border-[#FAD2CF] p-7 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-[#FCE8E6] text-[#D93025] flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-xl font-bold text-[#202124]">
              Seller Account Suspended
            </h1>
            <p className="text-sm text-[#5F6368] leading-relaxed">
              Your Clickbarry Seller account ({currentSeller.email}) has been banned for violating platform or content policies. Access to affiliate links and payouts is disabled.
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              await logoutSeller();
              navigate('/', { replace: true });
            }}
            className="w-full h-11 rounded-lg bg-[#D93025] hover:bg-[#B3261E] text-white text-sm font-semibold cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  const isSellerApproved = currentSeller.status === 'approved';
  const totalClicks = currentSeller.affiliateLinks.reduce((sum, item) => sum + item.clicks, 0);
  const guaranteeCompleted =
    currentSeller.salesCount ?? currentSeller.guaranteeSalesCompleted ?? 0;
  const guaranteeTargetMin = currentSeller.guaranteeTargetMin || 5;
  const guaranteePct = Math.min(100, Math.round((guaranteeCompleted / guaranteeTargetMin) * 100));
  const remainingDays = getRemainingGuaranteeDays();

  const referralBalance = Number(
    currentSeller.walletBalance ?? currentSeller.referralBalance ?? 0
  );
  const minWithdraw = 500;
  const referralProgressPct = Math.min(100, Math.round((referralBalance / minWithdraw) * 100));

  const uniqueReferralUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/register?ref=${currentSeller.referralCode}`
      : `https://clickbarry.com/register?ref=${currentSeller.referralCode}`;

  const activeNavMeta =
    SIDEBAR_ITEMS.find((item) => item.id === activeSection) || SIDEBAR_ITEMS[0];

  const initials = `${currentSeller.firstName.charAt(0)}${currentSeller.surname.charAt(0)}`.toUpperCase();

  const handlePublishLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSellerApproved) {
      setLinkFormError(
        'Your account is currently Under Review. Once approved by the admin, you can publish affiliate links.'
      );
      return;
    }
    setLinkFormError('');
    const result = addAffiliateLink({
      title: newTitle,
      url: newUrl,
      category: newCategory,
    });
    if (!result.success) {
      setLinkFormError(result.error || 'Could not publish link.');
      return;
    }
    setNewTitle('');
    setNewUrl('');
  };

  const handleCopyText = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      showNotice('Affiliate link copied to clipboard.', 'success');
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 2000);
    } catch {
      showNotice('Copy failed — please copy the link manually.', 'error');
    }
  };

  const handleCopyReferralLink = async () => {
    try {
      await navigator.clipboard.writeText(uniqueReferralUrl);
      setCopiedRefLink(true);
      showNotice('Referral link copied!', 'success');
      window.setTimeout(() => setCopiedRefLink(false), 2000);
    } catch {
      showNotice('Copy failed — please copy your referral link manually.', 'error');
    }
  };

  const handleRequestWithdrawClick = () => {
    setWithdrawError('');
    if (referralBalance < minWithdraw) {
      setWithdrawError('Minimum withdrawal balance is ₹500.');
      return;
    }
    const hasUpi = currentSeller.payoutSettings.upiId.trim().length > 0;
    const hasBank =
      currentSeller.payoutSettings.accountNumber.trim().length >= 6 &&
      currentSeller.payoutSettings.ifscCode.trim().length >= 8;

    if (!hasUpi && !hasBank) {
      setWithdrawError(
        'Please save a UPI ID or Bank Account under Profile & Payouts before withdrawing funds.'
      );
      return;
    }
    setWithdrawConfirmOpen(true);
  };

  const handleConfirmWithdraw = () => {
    const res = withdrawReferralFunds();
    setWithdrawConfirmOpen(false);
    if (!res.success && res.error) {
      setWithdrawError(res.error);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showNotice('Please select an image smaller than 2 MB.', 'error');
      return;
    }
    setIsUploadingPhoto(true);
    try {
      const uploadedUrl = await uploadSellerPhoto(file);
      if (uploadedUrl) {
        setProfilePhoto(uploadedUrl);
      }
    } finally {
      setIsUploadingPhoto(false);
      e.target.value = '';
    }
  };

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (firstName.trim().length < 2 || surname.trim().length < 1) {
      showNotice('First Name and Surname are required.', 'error');
      return;
    }
    updateProfile({
      firstName,
      surname,
      profilePhoto,
      socialLinks: {
        instagram: socialInstagram.trim(),
        youtube: socialYoutube.trim(),
        twitter: socialTwitter.trim(),
        website: socialWebsite.trim(),
      },
    });
    setProfileSavedFlag(true);
    window.setTimeout(() => setProfileSavedFlag(false), 2500);
  };

  const handleSavePayouts = (e: React.FormEvent) => {
    e.preventDefault();
    setPayoutError('');

    const cleanUpi = upiId.trim();
    const cleanAccNo = accountNumber.trim();
    const cleanIfsc = ifscCode.trim().toUpperCase();
    const cleanHolder = accountHolderName.trim();

    if (!cleanUpi && !cleanAccNo) {
      setPayoutError('Please enter a UPI ID or your Bank Account details.');
      return;
    }
    if (cleanUpi && !validateUpiId(cleanUpi)) {
      setPayoutError('Enter a valid UPI ID (for example: name@okicici or mobile@ybl).');
      return;
    }
    if (cleanAccNo) {
      if (cleanHolder.length < 2) {
        setPayoutError('Enter the bank account holder name.');
        return;
      }
      if (!/^\d{6,20}$/.test(cleanAccNo)) {
        setPayoutError('Bank account number must contain 6 to 20 digits.');
        return;
      }
      if (!validateIfscCode(cleanIfsc) || !cleanIfsc) {
        setPayoutError('Enter a valid 11-character IFSC code (for example: HDFC0001234).');
        return;
      }
    }

    updatePayoutSettings({
      upiId: cleanUpi,
      accountHolderName: cleanHolder,
      accountNumber: cleanAccNo,
      ifscCode: cleanIfsc,
    });
    setPayoutSavedFlag(true);
    window.setTimeout(() => setPayoutSavedFlag(false), 2500);
  };

  const handleLogout = async () => {
    await logoutSeller();
    navigate('/', { replace: true });
  };

  const switchSection = (section: DashboardSection) => {
    setActiveSection(section);
    setMobileDrawerOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCopySupportEmail = async () => {
    try {
      await navigator.clipboard.writeText('support@clickbarry.com');
      setCopiedSupportEmail(true);
      showNotice('Support email copied to clipboard.', 'success');
      window.setTimeout(() => setCopiedSupportEmail(false), 2000);
    } catch {
      showNotice('Copy failed — please email support@clickbarry.com directly.', 'error');
    }
  };

  const handleSubmitSupportTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingTicket) return;
    setTicketError('');
    setTicketSuccess('');

    const cleanMessage = ticketMessage.trim();
    if (cleanMessage.length < 10) {
      setTicketError('Please describe your issue in at least 10 characters so our team can help.');
      return;
    }

    setIsSubmittingTicket(true);
    try {
      const sellerName = `${currentSeller.firstName} ${currentSeller.surname}`.trim();
      await addDoc(collection(db, 'support_tickets'), {
        sellerId: currentSeller.id,
        sellerName,
        sellerEmail: currentSeller.email,
        category: ticketCategory,
        message: cleanMessage,
        status: 'open',
        createdAt: serverTimestamp(),
      });
      setTicketMessage('');
      setTicketSuccess(
        'Support request submitted! Our compliance and support team will respond to your registered email shortly.'
      );
      showNotice('Support ticket submitted successfully.', 'success');
    } catch (err) {
      const info = buildFirestoreErrorInfo(err, OperationType.CREATE, 'support_tickets');
      console.error('Firestore Error: ', JSON.stringify(info));
      const msg = err instanceof Error && err.message ? err.message : 'Could not submit request.';
      setTicketError(`Unable to submit support ticket: ${msg}`);
    } finally {
      setIsSubmittingTicket(false);
    }
  };

  const renderAddLinkCard = () => (
    <section className="rounded-xl bg-white border border-[#DADCE0] p-5 sm:p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E8EAED]">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="font-display text-base sm:text-lg font-bold text-[#202124]">
              Add New Affiliate Link
            </h2>
            {!isSellerApproved && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-[#FEF7E0] border border-[#FDE293] text-[11px] font-semibold text-[#B06000]">
                <Lock className="w-3 h-3" />
                <span>Locked Until Admin Approval</span>
              </span>
            )}
          </div>
          <p className="text-xs text-[#5F6368] mt-0.5">
            {isSellerApproved
              ? 'Publish compliant affiliate products for your 1st-Month Sales Tracking window.'
              : 'Link publishing is disabled while our compliance team reviews your seller profile (7 to 14 days).'}
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FEF7E0] border border-[#F29900]/45 text-[#B06000] text-xs font-semibold shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>No adult/sexual products allowed</span>
        </div>
      </div>

      {!isSellerApproved && (
        <div className="rounded-xl bg-[#E8F0FE] border border-[#D2E3FC] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 rounded-lg bg-white border border-[#D2E3FC] text-[#1A73E8] flex items-center justify-center shrink-0 mt-0.5">
              <Gift className="w-4 h-4" />
            </div>
            <p className="text-xs font-medium text-[#202124] leading-relaxed">
              <span className="font-bold text-[#1A73E8]">Good News:</span> While your account is under review, you can still use the Referral Program tab to refer other sellers and earn ₹100 instant commission per successful referral!
            </p>
          </div>

          <button
            type="button"
            onClick={() => switchSection('referrals')}
            className="h-9 px-3.5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Gift className="w-3.5 h-3.5" />
            <span>Open Referral Program</span>
          </button>
        </div>
      )}

      <form onSubmit={handlePublishLink} className="space-y-4" noValidate>
        <fieldset disabled={!isSellerApproved} className={!isSellerApproved ? 'opacity-60' : ''}>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
            <div className="md:col-span-4">
              <label
                htmlFor="new-link-title"
                className="block text-xs font-semibold text-[#202124] mb-1.5"
              >
                Product Title
              </label>
              <input
                id="new-link-title"
                type="text"
                disabled={!isSellerApproved}
                value={newTitle}
                onChange={(e) => {
                  setNewTitle(e.target.value);
                  if (linkFormError) setLinkFormError('');
                }}
                placeholder={
                  isSellerApproved
                    ? 'e.g. Sony WH-1000XM5 Headphones'
                    : 'Unlocks after admin approval'
                }
                className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] bg-white disabled:bg-[#F8F9FA] disabled:cursor-not-allowed text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
              />
            </div>

            <div className="md:col-span-5">
              <label
                htmlFor="new-link-url"
                className="block text-xs font-semibold text-[#202124] mb-1.5"
              >
                Affiliate URL
              </label>
              <input
                id="new-link-url"
                type="url"
                disabled={!isSellerApproved}
                value={newUrl}
                onChange={(e) => {
                  setNewUrl(e.target.value);
                  if (linkFormError) setLinkFormError('');
                }}
                placeholder={
                  isSellerApproved
                    ? 'https://partner.example.com/product?tag=seller'
                    : 'Locked during compliance review'
                }
                className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] bg-white disabled:bg-[#F8F9FA] disabled:cursor-not-allowed text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
              />
            </div>

            <div className="md:col-span-3">
              <label
                htmlFor="new-link-category"
                className="block text-xs font-semibold text-[#202124] mb-1.5"
              >
                Category
              </label>
              <select
                id="new-link-category"
                disabled={!isSellerApproved}
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as SellerCategory)}
                className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] bg-white disabled:bg-[#F8F9FA] disabled:cursor-not-allowed text-sm text-[#202124] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 cursor-pointer"
              >
                {SELLER_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </fieldset>

        {linkFormError && (
          <div className="rounded-lg bg-[#FCE8E6] border border-[#FAD2CF] px-3.5 py-2.5 flex items-start gap-2.5 text-xs font-medium text-[#D93025]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{linkFormError}</span>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-[11px] text-[#5F6368]">
            {isSellerApproved
              ? "Automated content screening verifies every link against Clickbarry's Strict Content Policy before publishing."
              : 'You cannot publish affiliate links until an administrator approves your seller profile.'}
          </p>
          <button
            type="submit"
            disabled={!isSellerApproved}
            className="h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:bg-[#DADCE0] disabled:text-[#5F6368] disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors shrink-0 cursor-pointer"
          >
            {isSellerApproved ? (
              <Plus className="w-4 h-4" />
            ) : (
              <Lock className="w-4 h-4" />
            )}
            <span>+ Publish Link</span>
          </button>
        </div>
      </form>
    </section>
  );

  const renderActiveLinksTable = (showCategoryDropdown: boolean) => (
    <section className="rounded-xl bg-white border border-[#DADCE0] overflow-hidden">
      <div className="px-5 py-4 border-b border-[#E8EAED] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h2 className="font-display text-base sm:text-lg font-bold text-[#202124]">
            Active Affiliate Links
          </h2>
          <span className="font-mono-tabular text-xs font-semibold px-2 py-0.5 rounded-md bg-[#F1F3F4] text-[#5F6368]">
            {filteredLinks.length}
          </span>
        </div>

        {showCategoryDropdown && (
          <div className="flex items-center gap-2">
            <label htmlFor="filter-cat" className="text-xs font-medium text-[#5F6368]">
              Filter:
            </label>
            <select
              id="filter-cat"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'All' | SellerCategory)}
              className="h-9 px-3 rounded-lg border border-[#DADCE0] bg-white text-xs font-medium text-[#202124] focus:outline-none focus:border-[#1A73E8] cursor-pointer"
            >
              <option value="All">All Categories</option>
              {SELLER_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {filteredLinks.length === 0 ? (
        <div className="py-12 px-6 text-center space-y-2">
          <div className="w-11 h-11 rounded-full bg-[#F8F9FA] border border-[#DADCE0] flex items-center justify-center mx-auto text-[#5F6368]">
            <Link2 className="w-5 h-5" />
          </div>
          <p className="text-sm font-semibold text-[#202124]">
            {searchQuery.trim() || categoryFilter !== 'All'
              ? 'No matching affiliate links found'
              : 'No affiliate links published yet'}
          </p>
          <p className="text-xs text-[#5F6368] max-w-md mx-auto">
            {searchQuery.trim() || categoryFilter !== 'All'
              ? 'Try clearing your search filter or resetting categories.'
              : isSellerApproved
              ? 'Use the "Add New Affiliate Link" card above to publish your first compliant product link.'
              : 'Link publishing unlocks automatically once our compliance team approves your seller account (7–14 days).'}
          </p>
          {(searchQuery.trim() || categoryFilter !== 'All') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setCategoryFilter('All');
              }}
              className="mt-2 px-3.5 py-1.5 rounded-lg border border-[#DADCE0] text-xs font-medium text-[#1A73E8] hover:bg-[#F8F9FA] cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8F9FA] border-b border-[#E8EAED] text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                <th className="py-3 px-5">Product Name</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4 text-right">Clicks</th>
                <th className="py-3 px-4 text-right">Sales</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8EAED] text-sm">
              {filteredLinks.map((link) => (
                <tr key={link.id} className="hover:bg-[#F8F9FA]/75 transition-colors">
                  <td className="py-3.5 px-5 max-w-[280px]">
                    <p className="font-semibold text-[#202124] truncate">{link.title}</p>
                    <p className="text-xs text-[#5F6368] truncate mt-0.5">{link.url}</p>
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap">
                    <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[#F1F3F4] text-xs font-medium text-[#3C4043]">
                      {link.category}
                    </span>
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono-tabular font-semibold text-[#202124]">
                    {link.clicks.toLocaleString('en-IN')}
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono-tabular font-semibold text-[#202124]">
                    {link.sales.toLocaleString('en-IN')}
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#E6F4EA] border border-[#CEEAD6] text-xs font-semibold text-[#137333]">
                      {link.status}
                    </span>
                  </td>
                  <td className="py-3.5 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => recordLinkClick(link.id)}
                        title="Record test click"
                        className="h-8 px-2.5 rounded-md border border-[#DADCE0] bg-white hover:bg-[#F1F3F4] text-xs font-medium text-[#5F6368] hover:text-[#202124] inline-flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">+1 Click</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopyText(link.url, link.id)}
                        className="h-8 px-2.5 rounded-md border border-[#DADCE0] bg-white hover:bg-[#E8F0FE] hover:border-[#D2E3FC] text-xs font-medium text-[#1A73E8] inline-flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        {copiedId === link.id ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#1E8E3E]" />
                            <span className="text-[#1E8E3E]">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteAffiliateLink(link.id)}
                        aria-label={`Delete ${link.title}`}
                        className="h-8 w-8 rounded-md border border-[#DADCE0] bg-white hover:bg-[#FCE8E6] hover:border-[#FAD2CF] text-[#5F6368] hover:text-[#D93025] inline-flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#202124] flex">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-[264px] shrink-0 bg-white border-r border-[#DADCE0] sticky top-0 h-screen">
        <div className="h-16 px-5 flex items-center border-b border-[#E8EAED]">
          <ClickbarryLogo onClick={() => navigate('/')} />
        </div>

        <div className="p-3 flex-1 space-y-1 overflow-y-auto">
          <p className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
            Seller Workspace
          </p>
          {SIDEBAR_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchSection(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer ${
                  isActive
                    ? 'bg-[#E8F0FE] text-[#1A73E8] font-semibold'
                    : 'text-[#3C4043] hover:bg-[#F1F3F4]'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-[#1A73E8]' : 'text-[#5F6368]'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="p-3 border-t border-[#E8EAED]">
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium text-[#5F6368] hover:bg-[#FCE8E6] hover:text-[#D93025] transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#202124]/40"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-[268px] max-w-[85vw] bg-white h-full border-r border-[#DADCE0] flex flex-col">
            <div className="h-16 px-5 flex items-center justify-between border-b border-[#E8EAED]">
              <ClickbarryLogo onClick={() => navigate('/')} size="sm" />
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="Close sidebar"
                className="p-1.5 rounded-lg text-[#5F6368] hover:bg-[#F1F3F4] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-3 flex-1 space-y-1">
              {SIDEBAR_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => switchSection(item.id)}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium text-left cursor-pointer ${
                      isActive
                        ? 'bg-[#E8F0FE] text-[#1A73E8] font-semibold'
                        : 'text-[#3C4043] hover:bg-[#F1F3F4]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="p-3 border-t border-[#E8EAED]">
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium text-[#D93025] hover:bg-[#FCE8E6] cursor-pointer"
              >
                <LogOut className="w-4 h-4 shrink-0" />
                <span>Logout</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Workspace Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Header */}
        <header className="sticky top-0 z-30 h-16 bg-white border-b border-[#DADCE0] px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg text-[#5F6368] hover:bg-[#F1F3F4] cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-display text-lg sm:text-xl font-bold text-[#202124] truncate">
              {activeNavMeta.headerTitle}
            </h1>
          </div>

          {/* Search Bar */}
          <div className="hidden md:flex flex-1 max-w-md relative">
            <Search className="w-4 h-4 text-[#5F6368] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (
                  e.target.value.trim() &&
                  activeSection !== 'dashboard' &&
                  activeSection !== 'links'
                ) {
                  setActiveSection('links');
                }
              }}
              placeholder="Search active affiliate links..."
              aria-label="Search active affiliate links"
              className="w-full h-10 pl-10 pr-8 rounded-lg bg-[#F1F3F4] border border-transparent focus:bg-white focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/15 text-sm text-[#202124] placeholder:text-[#5F6368] focus:outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#5F6368] hover:text-[#202124] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Quick Support + Seller Verification Indicator + Profile */}
          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => switchSection('support')}
              className={`hidden xl:inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSection === 'support'
                  ? 'bg-[#E8F0FE] border-[#D2E3FC] text-[#1A73E8]'
                  : 'bg-white border-[#DADCE0] text-[#3C4043] hover:bg-[#F8F9FA] hover:text-[#1A73E8]'
              }`}
            >
              <Headphones className="w-3.5 h-3.5" />
              <span>Need Help? Contact Support</span>
            </button>

            {isSellerApproved ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#E6F4EA] border border-[#CEEAD6] text-xs font-semibold text-[#137333] whitespace-nowrap">
                <BadgeCheck className="w-3.5 h-3.5" />
                <span>Verified Seller</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#FEF7E0] border border-[#FDE293] text-xs font-semibold text-[#B06000] whitespace-nowrap">
                <Clock className="w-3.5 h-3.5" />
                <span>Under Review</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => switchSection('profile')}
              className="flex items-center gap-2.5 pl-1.5 pr-2 py-1 rounded-lg hover:bg-[#F1F3F4] transition-colors cursor-pointer"
            >
              {currentSeller.profilePhoto ? (
                <img
                  src={currentSeller.profilePhoto}
                  alt={`${currentSeller.firstName} ${currentSeller.surname}`}
                  className="w-8 h-8 rounded-full object-cover border border-[#DADCE0]"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-[#1A73E8] text-white text-xs font-bold flex items-center justify-center">
                  {initials}
                </div>
              )}
              <div className="hidden sm:block text-left leading-tight">
                <p className="text-xs font-semibold text-[#202124] whitespace-nowrap">
                  {currentSeller.firstName} {currentSeller.surname}
                </p>
                <p className="text-[11px] text-[#5F6368] truncate max-w-[140px]">
                  {currentSeller.primaryCategory}
                </p>
              </div>
            </button>
          </div>
        </header>

        {/* Mobile Search Bar */}
        <div className="md:hidden bg-white border-b border-[#E8EAED] px-4 py-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-[#5F6368] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search active affiliate links..."
              className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#F1F3F4] text-sm text-[#202124] placeholder:text-[#5F6368] focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#1A73E8]/20"
            />
          </div>
        </div>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-6xl w-full mx-auto space-y-6">
          {!isSellerApproved && (
            <div
              role="status"
              className="rounded-xl bg-[#FEF7E0] border border-[#F29900]/50 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start sm:items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-white/80 border border-[#FDE293] text-[#B06000] flex items-center justify-center shrink-0">
                  <Clock className="w-4 h-4" />
                </div>
                <p className="text-xs sm:text-sm font-medium text-[#202124] leading-snug">
                  Your account is currently Under Review. Once approved by the admin, you can publish affiliate links and your 30-day sales tracking period will begin.
                </p>
              </div>
              {activeSection !== 'referrals' && (
                <button
                  type="button"
                  onClick={() => switchSection('referrals')}
                  className="text-xs font-semibold text-[#1A73E8] hover:underline whitespace-nowrap shrink-0 self-end sm:self-center cursor-pointer"
                >
                  Earn via Referrals →
                </button>
              )}
            </div>
          )}

          {activeSection === 'dashboard' && (
            <>
              {/* 3 Top KPI Cards */}
              <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {/* KPI 1: Total Clicks */}
                <div className="rounded-xl bg-white border border-[#DADCE0] p-5 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#5F6368]">
                      Total Clicks
                    </p>
                    <div className="w-8 h-8 rounded-lg bg-[#E8F0FE] text-[#1A73E8] flex items-center justify-center">
                      <MousePointerClick className="w-4 h-4" />
                    </div>
                  </div>
                  <div>
                    <p className="font-mono-tabular text-3xl font-bold text-[#202124]">
                      {totalClicks.toLocaleString('en-IN')}
                    </p>
                    <p className="text-xs text-[#5F6368] mt-1">
                      Across{' '}
                      <span className="font-mono-tabular font-semibold text-[#202124]">
                        {currentSeller.affiliateLinks.length}
                      </span>{' '}
                      active affiliate links
                    </p>
                  </div>
                </div>

                {/* KPI 2: 1st-Month Sales Tracking */}
                <div className="rounded-xl bg-white border border-[#DADCE0] p-5 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#5F6368]">
                      1st-Month Sales Tracking
                    </p>
                    <div className="w-8 h-8 rounded-lg bg-[#E6F4EA] text-[#1E8E3E] flex items-center justify-center">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-mono-tabular text-lg font-bold text-[#202124]">
                        {guaranteeCompleted} / {guaranteeTargetMin} Sales Completed
                      </p>
                      {isSellerApproved ? (
                        <span className="font-mono-tabular text-xs font-semibold text-[#137333] bg-[#E6F4EA] px-2 py-0.5 rounded-md whitespace-nowrap">
                          {remainingDays} Days Left
                        </span>
                      ) : (
                        <span className="text-xs font-semibold text-[#B06000] bg-[#FEF7E0] px-2 py-0.5 rounded-md whitespace-nowrap">
                          Starts after approval
                        </span>
                      )}
                    </div>
                    <div className="w-full h-2 rounded-full bg-[#E8EAED] overflow-hidden">
                      <div
                        className="h-full bg-[#1E8E3E] rounded-full transition-all duration-300"
                        style={{ width: `${guaranteePct}%` }}
                      />
                    </div>
                    <p className="text-[11px] text-[#5F6368]">
                      Target: 5-10 sales in 30 days or ₹999 refund eligible
                    </p>
                  </div>
                </div>

                {/* KPI 3: Referral Wallet */}
                <div className="rounded-xl bg-white border border-[#DADCE0] p-5 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#5F6368]">
                      Referral Wallet
                    </p>
                    <div className="w-8 h-8 rounded-lg bg-[#E8F0FE] text-[#1A73E8] flex items-center justify-center">
                      <Wallet className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-mono-tabular text-lg font-bold text-[#202124]">
                        ₹{referralBalance.toLocaleString('en-IN')} / ₹500 Min Withdraw
                      </p>
                    </div>
                    <div className="w-full h-2 rounded-full bg-[#E8EAED] overflow-hidden">
                      <div
                        className="h-full bg-[#1A73E8] rounded-full transition-all duration-300"
                        style={{ width: `${referralProgressPct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[#5F6368]">₹100 instant per verified seller</span>
                      <button
                        type="button"
                        onClick={() => switchSection('referrals')}
                        className="font-semibold text-[#1A73E8] hover:underline cursor-pointer"
                      >
                        Open Referrals →
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              {/* Add New Affiliate Link Card */}
              {renderAddLinkCard()}

              {/* Active Affiliate Links Table */}
              {renderActiveLinksTable(false)}
            </>
          )}

          {activeSection === 'links' && (
            <>
              {renderAddLinkCard()}
              {renderActiveLinksTable(true)}
            </>
          )}

          {activeSection === 'referrals' && (
            <div className="space-y-6">
              {/* Top Referral Share & Commission Banner */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <section className="lg:col-span-7 rounded-xl bg-white border border-[#DADCE0] p-6 space-y-5">
                  <div className="space-y-1.5">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#E8F0FE] text-[#1A73E8] text-xs font-semibold">
                      <Gift className="w-3.5 h-3.5" />
                      <span>₹100 Instant Commission per Seller</span>
                    </span>
                    <h2 className="font-display text-xl font-bold text-[#202124]">
                      Share Your Unique Seller Referral Link
                    </h2>
                    <p className="text-sm text-[#5F6368] leading-relaxed">
                      Earn <span className="font-semibold text-[#202124]">₹100 instant commission</span> whenever another seller registers using your Clickbarry referral link and completes their ₹999 lifetime activation.
                    </p>
                  </div>

                  {/* Copy Link Box */}
                  <div className="space-y-2">
                    <label
                      htmlFor="seller-ref-link"
                      className="block text-xs font-semibold text-[#202124]"
                    >
                      Your Unique Clickbarry Referral Link
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2.5">
                      <input
                        id="seller-ref-link"
                        type="text"
                        readOnly
                        value={uniqueReferralUrl}
                        className="flex-1 h-11 px-3.5 rounded-lg border border-[#DADCE0] bg-[#F8F9FA] font-mono-tabular text-xs sm:text-sm text-[#202124] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleCopyReferralLink}
                        className="h-11 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors shrink-0 cursor-pointer"
                      >
                        {copiedRefLink ? (
                          <>
                            <Check className="w-4 h-4" />
                            <span>Copied Link</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-4 h-4" />
                            <span>Copy Link</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-4 flex items-start gap-3">
                    <ShieldCheck className="w-4 h-4 text-[#1E8E3E] shrink-0 mt-0.5" />
                    <p className="text-xs text-[#5F6368] leading-relaxed">
                      Every seller who opens your referral link is tracked automatically. As soon as they complete registration and ₹999 activation, <span className="font-semibold text-[#202124]">₹100 is credited</span> to your wallet in real time.
                    </p>
                  </div>
                </section>

                {/* Withdrawal Box */}
                <section className="lg:col-span-5 rounded-xl bg-white border border-[#DADCE0] p-6 flex flex-col justify-between gap-5">
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-lg font-bold text-[#202124]">
                        Withdrawal Box
                      </h2>
                      <Wallet className="w-5 h-5 text-[#1A73E8]" />
                    </div>

                    <div className="rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-4 space-y-2.5">
                      <div className="flex items-baseline justify-between">
                        <span className="text-xs font-medium text-[#5F6368]">
                          Current Wallet Balance
                        </span>
                        <span className="font-mono-tabular text-2xl font-bold text-[#202124]">
                          ₹{referralBalance.toLocaleString('en-IN')}
                        </span>
                      </div>

                      <div className="w-full h-2.5 rounded-full bg-[#E8EAED] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            referralBalance >= minWithdraw ? 'bg-[#1E8E3E]' : 'bg-[#1A73E8]'
                          }`}
                          style={{ width: `${referralProgressPct}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#5F6368]">Minimum withdrawal threshold</span>
                        <span className="font-mono-tabular font-semibold text-[#202124]">
                          ₹{referralBalance} / ₹500
                        </span>
                      </div>
                    </div>

                    {/* Saved Payout Destination Preview */}
                    <div className="text-xs rounded-lg border border-[#E8EAED] p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[#5F6368] block">Payout Method</span>
                        <span className="font-semibold text-[#202124] truncate block mt-0.5">
                          {currentSeller.payoutSettings.upiId
                            ? `UPI: ${currentSeller.payoutSettings.upiId}`
                            : currentSeller.payoutSettings.accountNumber
                            ? `Bank: ****${currentSeller.payoutSettings.accountNumber.slice(-4)} (${currentSeller.payoutSettings.ifscCode})`
                            : 'Not configured yet'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => switchSection('profile')}
                        className="text-[#1A73E8] font-semibold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Edit Payouts
                      </button>
                    </div>

                    {withdrawError && (
                      <div className="text-xs font-medium text-[#D93025] bg-[#FCE8E6] border border-[#FAD2CF] rounded-lg px-3 py-2.5 space-y-1.5">
                        <p>{withdrawError}</p>
                        {withdrawError.includes('Profile & Payouts') && (
                          <button
                            type="button"
                            onClick={() => switchSection('profile')}
                            className="font-semibold text-[#1A73E8] hover:underline cursor-pointer"
                          >
                            Go to Profile &amp; Payouts →
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={referralBalance < minWithdraw}
                      onClick={handleRequestWithdrawClick}
                      className="w-full h-11 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:bg-[#DADCE0] disabled:text-[#80868B] disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors cursor-pointer"
                    >
                      Withdraw Funds
                    </button>
                    {referralBalance < minWithdraw && (
                      <p className="text-[11px] text-center text-[#5F6368]">
                        Earn ₹{minWithdraw - referralBalance} more to unlock the ₹500 minimum withdrawal.
                      </p>
                    )}
                  </div>
                </section>
              </div>

              {/* Referral & Withdrawal History Tables */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <section className="rounded-xl bg-white border border-[#DADCE0] overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E8EAED] flex items-center justify-between">
                    <h3 className="font-display text-base font-bold text-[#202124]">
                      Referred Sellers ({currentSeller.referralHistory.length})
                    </h3>
                    <span className="text-xs text-[#5F6368]">₹100 / activation</span>
                  </div>
                  {currentSeller.referralHistory.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[#5F6368]">
                      No referrals recorded yet. Share your unique referral link above to start earning ₹100 per verified seller.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#E8EAED]">
                      {currentSeller.referralHistory.map((refItem) => (
                        <div
                          key={refItem.id}
                          className="px-5 py-3.5 flex items-center justify-between gap-3 text-sm"
                        >
                          <div>
                            <p className="font-semibold text-[#202124]">
                              {refItem.referredSellerName}
                            </p>
                            <p className="text-xs text-[#5F6368]">
                              Joined{' '}
                              {new Date(refItem.createdAt).toLocaleDateString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </p>
                          </div>
                          <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[#E6F4EA] border border-[#CEEAD6] font-mono-tabular text-xs font-bold text-[#137333]">
                            ₹{refItem.amount} {refItem.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="rounded-xl bg-white border border-[#DADCE0] overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E8EAED] flex items-center justify-between">
                    <h3 className="font-display text-base font-bold text-[#202124]">
                      Withdrawal History ({currentSeller.withdrawalHistory.length})
                    </h3>
                    <span className="text-xs text-[#5F6368]">UPI &amp; Bank</span>
                  </div>
                  {currentSeller.withdrawalHistory.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[#5F6368]">
                      No withdrawal requests submitted yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#E8EAED]">
                      {currentSeller.withdrawalHistory.map((wd) => (
                        <div
                          key={wd.id}
                          className="px-5 py-3.5 flex items-center justify-between gap-3 text-sm"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-[#202124] truncate">
                              {wd.destination}
                            </p>
                            <p className="text-xs text-[#5F6368]">
                              {new Date(wd.createdAt).toLocaleDateString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              })}{' '}
                              • {wd.status}
                            </p>
                          </div>
                          <span className="font-mono-tabular font-bold text-[#202124] shrink-0">
                            ₹{wd.amount}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}

          {activeSection === 'profile' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Profile Photo, Name & Social Links */}
              <section className="lg:col-span-6 rounded-xl bg-white border border-[#DADCE0] p-6">
                <form onSubmit={handleSaveProfile} className="space-y-5" noValidate>
                  <div className="border-b border-[#E8EAED] pb-4">
                    <h2 className="font-display text-lg font-bold text-[#202124]">
                      Seller Profile &amp; Social Media
                    </h2>
                    <p className="text-xs text-[#5F6368] mt-0.5">
                      Update your seller identity, profile photo, and social distribution links.
                    </p>
                  </div>

                  {/* Photo Upload & Preview */}
                  <div className="flex items-center gap-4">
                    {profilePhoto ? (
                      <img
                        src={profilePhoto}
                        alt="Profile preview"
                        className="w-16 h-16 rounded-full object-cover border border-[#DADCE0] shrink-0"
                      />
                    ) : (
                      <div className="w-16 h-16 rounded-full bg-[#1A73E8] text-white text-lg font-bold flex items-center justify-center shrink-0">
                        {initials}
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handlePhotoUpload}
                        className="hidden"
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isUploadingPhoto}
                          onClick={() => fileInputRef.current?.click()}
                          className="h-9 px-3.5 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#F8F9FA] disabled:opacity-60 text-xs font-semibold text-[#202124] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {isUploadingPhoto ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 text-[#1A73E8] animate-spin" />
                              <span>Uploading...</span>
                            </>
                          ) : (
                            <>
                              <Upload className="w-3.5 h-3.5 text-[#1A73E8]" />
                              <span>Upload Photo</span>
                            </>
                          )}
                        </button>
                        {profilePhoto && (
                          <button
                            type="button"
                            onClick={() => setProfilePhoto(null)}
                            className="h-9 px-3 rounded-lg text-xs font-medium text-[#D93025] hover:bg-[#FCE8E6] cursor-pointer"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <p className="text-[11px] text-[#5F6368]">JPG or PNG up to 2 MB</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="prof-first-name"
                        className="block text-xs font-semibold text-[#202124] mb-1.5"
                      >
                        First Name
                      </label>
                      <input
                        id="prof-first-name"
                        type="text"
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] text-sm text-[#202124] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="prof-surname"
                        className="block text-xs font-semibold text-[#202124] mb-1.5"
                      >
                        Surname
                      </label>
                      <input
                        id="prof-surname"
                        type="text"
                        value={surname}
                        onChange={(e) => setSurname(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] text-sm text-[#202124] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20"
                      />
                    </div>
                  </div>

                  {/* Read-only verified contact summary */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-3.5 text-xs">
                    <div>
                      <span className="text-[#5F6368] block">Verified Email</span>
                      <span className="font-semibold text-[#202124] break-all">
                        {currentSeller.email}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#5F6368] block">Mobile</span>
                      <span className="font-mono-tabular font-semibold text-[#202124]">
                        {currentSeller.countryCode} {currentSeller.mobileNumber}
                      </span>
                    </div>
                  </div>

                  {/* Social Media Links */}
                  <div className="space-y-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#5F6368]">
                      Social Media Links
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="social-instagram"
                          className="block text-xs font-medium text-[#202124] mb-1"
                        >
                          Instagram
                        </label>
                        <input
                          id="social-instagram"
                          type="url"
                          value={socialInstagram}
                          onChange={(e) => setSocialInstagram(e.target.value)}
                          placeholder="https://instagram.com/handle"
                          className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] text-xs text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="social-youtube"
                          className="block text-xs font-medium text-[#202124] mb-1"
                        >
                          YouTube
                        </label>
                        <input
                          id="social-youtube"
                          type="url"
                          value={socialYoutube}
                          onChange={(e) => setSocialYoutube(e.target.value)}
                          placeholder="https://youtube.com/@channel"
                          className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] text-xs text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="social-twitter"
                          className="block text-xs font-medium text-[#202124] mb-1"
                        >
                          X / Twitter
                        </label>
                        <input
                          id="social-twitter"
                          type="url"
                          value={socialTwitter}
                          onChange={(e) => setSocialTwitter(e.target.value)}
                          placeholder="https://x.com/handle"
                          className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] text-xs text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="social-website"
                          className="block text-xs font-medium text-[#202124] mb-1"
                        >
                          Website
                        </label>
                        <input
                          id="social-website"
                          type="url"
                          value={socialWebsite}
                          onChange={(e) => setSocialWebsite(e.target.value)}
                          placeholder="https://yourwebsite.com"
                          className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] text-xs text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="pt-1 flex items-center justify-between gap-3">
                    {profileSavedFlag ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1E8E3E]">
                        <CheckCircle2 className="w-4 h-4" />
                        Profile Saved
                      </span>
                    ) : (
                      <span />
                    )}
                    <button
                      type="submit"
                      className="h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold cursor-pointer"
                    >
                      Save Profile
                    </button>
                  </div>
                </form>
              </section>

              {/* Payout Settings Form */}
              <section className="lg:col-span-6 rounded-xl bg-white border border-[#DADCE0] p-6">
                <form onSubmit={handleSavePayouts} className="space-y-5" noValidate>
                  <div className="border-b border-[#E8EAED] pb-4">
                    <h2 className="font-display text-lg font-bold text-[#202124]">
                      Payout Settings
                    </h2>
                    <p className="text-xs text-[#5F6368] mt-0.5">
                      Save your UPI ID and/or Bank Account details for referral withdrawals (₹500 min) and eligible refunds.
                    </p>
                  </div>

                  {/* UPI Section */}
                  <div className="rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-4 space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#202124]">
                      <Smartphone className="w-4 h-4 text-[#1A73E8]" />
                      <span>Instant UPI Transfer</span>
                    </div>
                    <div>
                      <label
                        htmlFor="payout-upi"
                        className="block text-xs font-medium text-[#5F6368] mb-1"
                      >
                        UPI ID
                      </label>
                      <input
                        id="payout-upi"
                        type="text"
                        value={upiId}
                        onChange={(e) => {
                          setUpiId(e.target.value);
                          setPayoutError('');
                        }}
                        placeholder="rahul.sharma@okicici"
                        className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] bg-white font-mono-tabular text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                      />
                    </div>
                  </div>

                  {/* Bank Account Section */}
                  <div className="rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-4 space-y-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#202124]">
                      <Building2 className="w-4 h-4 text-[#1A73E8]" />
                      <span>Bank Account Details (NEFT / IMPS)</span>
                    </div>

                    <div>
                      <label
                        htmlFor="payout-holder"
                        className="block text-xs font-medium text-[#5F6368] mb-1"
                      >
                        Account Holder Name
                      </label>
                      <input
                        id="payout-holder"
                        type="text"
                        value={accountHolderName}
                        onChange={(e) => {
                          setAccountHolderName(e.target.value);
                          setPayoutError('');
                        }}
                        placeholder="Rahul Sharma"
                        className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] bg-white text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="payout-acc-no"
                          className="block text-xs font-medium text-[#5F6368] mb-1"
                        >
                          Account Number
                        </label>
                        <input
                          id="payout-acc-no"
                          type="text"
                          inputMode="numeric"
                          value={accountNumber}
                          onChange={(e) => {
                            setAccountNumber(e.target.value);
                            setPayoutError('');
                          }}
                          placeholder="50100482910421"
                          className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] bg-white font-mono-tabular text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="payout-ifsc"
                          className="block text-xs font-medium text-[#5F6368] mb-1"
                        >
                          IFSC Code
                        </label>
                        <input
                          id="payout-ifsc"
                          type="text"
                          value={ifscCode}
                          onChange={(e) => {
                            setIfscCode(e.target.value.toUpperCase());
                            setPayoutError('');
                          }}
                          placeholder="HDFC0001234"
                          className="w-full h-10 px-3 rounded-lg border border-[#DADCE0] bg-white font-mono-tabular text-sm uppercase text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8]"
                        />
                      </div>
                    </div>
                  </div>

                  {payoutError && (
                    <p className="text-xs font-medium text-[#D93025] bg-[#FCE8E6] border border-[#FAD2CF] rounded-lg px-3 py-2">
                      {payoutError}
                    </p>
                  )}

                  <div className="pt-1 flex items-center justify-between gap-3">
                    {payoutSavedFlag ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1E8E3E]">
                        <CheckCircle2 className="w-4 h-4" />
                        Payout Settings Saved
                      </span>
                    ) : (
                      <span />
                    )}
                    <button
                      type="submit"
                      className="h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold cursor-pointer"
                    >
                      Save Payout Settings
                    </button>
                  </div>
                </form>
              </section>
            </div>
          )}

          {activeSection === 'support' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Direct Support Ticket Form */}
                <section className="lg:col-span-7 rounded-xl bg-white border border-[#DADCE0] p-6">
                  <form onSubmit={handleSubmitSupportTicket} className="space-y-5" noValidate>
                    <div className="border-b border-[#E8EAED] pb-4 flex items-start justify-between gap-3">
                      <div>
                        <h2 className="font-display text-lg font-bold text-[#202124]">
                          Submit a Support Request
                        </h2>
                        <p className="text-xs text-[#5F6368] mt-0.5">
                          Send a direct ticket to Clickbarry Seller Support. Tickets are linked to your verified account ({currentSeller.email}).
                        </p>
                      </div>
                      <div className="w-9 h-9 rounded-lg bg-[#E8F0FE] text-[#1A73E8] flex items-center justify-center shrink-0">
                        <Headphones className="w-4 h-4" />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="support-category"
                        className="block text-xs font-semibold text-[#202124] mb-1.5"
                      >
                        Issue Category
                      </label>
                      <select
                        id="support-category"
                        value={ticketCategory}
                        onChange={(e) => {
                          setTicketCategory(e.target.value as SupportTicketCategory);
                          if (ticketError) setTicketError('');
                          if (ticketSuccess) setTicketSuccess('');
                        }}
                        className="w-full h-11 px-3 rounded-lg border border-[#DADCE0] bg-white text-sm text-[#202124] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 cursor-pointer"
                      >
                        {SUPPORT_TICKET_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor="support-message"
                          className="block text-xs font-semibold text-[#202124]"
                        >
                          Message
                        </label>
                        <span className="text-[11px] font-mono-tabular text-[#5F6368]">
                          {ticketMessage.trim().length} / 10 min chars
                        </span>
                      </div>
                      <textarea
                        id="support-message"
                        rows={5}
                        value={ticketMessage}
                        onChange={(e) => {
                          setTicketMessage(e.target.value);
                          if (ticketError) setTicketError('');
                          if (ticketSuccess) setTicketSuccess('');
                        }}
                        placeholder="Describe your question or issue with your approval timeline, affiliate links, referrals, or payouts..."
                        className="w-full p-3.5 rounded-lg border border-[#DADCE0] bg-white text-sm text-[#202124] placeholder:text-[#80868B] focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 resize-y"
                      />
                    </div>

                    {ticketError && (
                      <div className="rounded-lg bg-[#FCE8E6] border border-[#FAD2CF] px-3.5 py-2.5 flex items-start gap-2.5 text-xs font-medium text-[#D93025]">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{ticketError}</span>
                      </div>
                    )}

                    {ticketSuccess && (
                      <div className="rounded-lg bg-[#E6F4EA] border border-[#CEEAD6] px-3.5 py-2.5 flex items-start gap-2.5 text-xs font-medium text-[#137333]">
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{ticketSuccess}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-3 pt-1">
                      <p className="text-[11px] text-[#5F6368]">
                        Typical response time: within 24 business hours.
                      </p>
                      <button
                        type="submit"
                        disabled={isSubmittingTicket}
                        className="h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:opacity-65 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors shrink-0 cursor-pointer"
                      >
                        {isSubmittingTicket ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Send className="w-4 h-4" />
                        )}
                        <span>Submit Support Request</span>
                      </button>
                    </div>
                  </form>
                </section>

                {/* Right Column: Official Email Support + Quick FAQ Box */}
                <div className="lg:col-span-5 space-y-5">
                  {/* Official Email Support Card */}
                  <section className="rounded-xl bg-white border border-[#DADCE0] p-6 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[#E8F0FE] text-[#1A73E8] text-[11px] font-semibold">
                          Official Email Desk
                        </span>
                        <h2 className="font-display text-lg font-bold text-[#202124] mt-1.5">
                          Official Email Support
                        </h2>
                        <p className="text-xs text-[#5F6368] mt-0.5">
                          Reach our dedicated seller compliance and payout specialists directly.
                        </p>
                      </div>
                      <div className="w-9 h-9 rounded-lg bg-[#E8F0FE] text-[#1A73E8] flex items-center justify-center shrink-0">
                        <Mail className="w-4 h-4" />
                      </div>
                    </div>

                    <div className="rounded-xl bg-[#F8F9FA] border border-[#E8EAED] px-4 py-3 flex items-center justify-between gap-3">
                      <span className="font-mono-tabular text-sm font-semibold text-[#202124] truncate">
                        support@clickbarry.com
                      </span>
                      <button
                        type="button"
                        onClick={handleCopySupportEmail}
                        className="h-8 px-3 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#E8F0FE] text-xs font-semibold text-[#1A73E8] inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                      >
                        {copiedSupportEmail ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#1E8E3E]" />
                            <span className="text-[#1E8E3E]">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy Email</span>
                          </>
                        )}
                      </button>
                    </div>

                    <a
                      href={`mailto:support@clickbarry.com?subject=${encodeURIComponent(
                        `Clickbarry Seller Support (${currentSeller.firstName} ${currentSeller.surname})`
                      )}`}
                      className="w-full h-10 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <Mail className="w-4 h-4" />
                      <span>Email Support</span>
                    </a>
                  </section>

                  {/* Quick FAQ Box */}
                  <section className="rounded-xl bg-white border border-[#DADCE0] p-6 space-y-4">
                    <div className="flex items-center gap-2">
                      <HelpCircle className="w-4 h-4 text-[#1A73E8]" />
                      <h2 className="font-display text-base font-bold text-[#202124]">
                        Quick Seller FAQs
                      </h2>
                    </div>

                    <div className="space-y-3.5 text-xs">
                      <div className="rounded-lg bg-[#F8F9FA] border border-[#E8EAED] p-3.5 space-y-1">
                        <p className="font-semibold text-[#202124]">
                          7–14 Day Admin Approval Timeline
                        </p>
                        <p className="text-[#5F6368] leading-relaxed">
                          Every new seller account enters <span className="font-semibold text-[#202124]">Under Review</span> after ₹999 activation. Compliance verification completes in 7–14 days, after which link publishing unlocks and your 30-day sales tracking window starts.
                        </p>
                      </div>

                      <div className="rounded-lg bg-[#F8F9FA] border border-[#E8EAED] p-3.5 space-y-1">
                        <p className="font-semibold text-[#202124]">
                          ₹100 Instant Referral Bonus
                        </p>
                        <p className="text-[#5F6368] leading-relaxed">
                          You can share your unique referral link right away—even while your account is under review—to earn ₹100 instant credit whenever a referred seller completes their ₹999 activation.
                        </p>
                      </div>

                      <div className="rounded-lg bg-[#F8F9FA] border border-[#E8EAED] p-3.5 space-y-1">
                        <p className="font-semibold text-[#202124]">
                          ₹500 Minimum Withdrawal
                        </p>
                        <p className="text-[#5F6368] leading-relaxed">
                          Once your Referral Wallet reaches ₹500 (5 verified referrals), request a payout to your saved UPI ID or Bank Account from the Referral Program tab.
                        </p>
                      </div>
                    </div>
                  </section>
                </div>
              </div>

              {/* Seller's Own Recent Support Tickets */}
              <section className="rounded-xl bg-white border border-[#DADCE0] overflow-hidden">
                <div className="px-5 py-4 border-b border-[#E8EAED] flex items-center justify-between">
                  <h3 className="font-display text-base font-bold text-[#202124]">
                    Your Support Tickets ({myTickets.length})
                  </h3>
                  <span className="text-xs text-[#5F6368]">Live status updates</span>
                </div>
                {myTickets.length === 0 ? (
                  <div className="p-8 text-center text-xs text-[#5F6368]">
                    No support requests submitted yet. Use the form above if you need assistance.
                  </div>
                ) : (
                  <div className="divide-y divide-[#E8EAED]">
                    {myTickets.map((ticket) => (
                      <div
                        key={ticket.id}
                        className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-[#202124]">
                              {ticket.category}
                            </span>
                            <span className="text-xs text-[#5F6368] font-mono-tabular">
                              {new Date(ticket.createdAt).toLocaleDateString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </span>
                          </div>
                          <p className="text-xs text-[#5F6368] leading-relaxed">
                            {ticket.message}
                          </p>
                        </div>
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-md border text-xs font-semibold whitespace-nowrap shrink-0 self-start sm:self-center ${
                            ticket.status === 'resolved'
                              ? 'bg-[#E6F4EA] border-[#CEEAD6] text-[#137333]'
                              : 'bg-[#FEF7E0] border-[#FDE293] text-[#B06000]'
                          }`}
                        >
                          {ticket.status === 'resolved' ? 'Resolved' : 'Open'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* Subtle Workspace Support Footer */}
          <footer className="pt-4 border-t border-[#E8EAED] flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#5F6368]">
            <span>Clickbarry Seller Workspace · support@clickbarry.com</span>
            <button
              type="button"
              onClick={() => switchSection('support')}
              className="inline-flex items-center gap-1.5 font-semibold text-[#1A73E8] hover:underline cursor-pointer"
            >
              <Headphones className="w-3.5 h-3.5" />
              <span>Need Help? Contact Support</span>
            </button>
          </footer>
        </main>
      </div>

      {/* Withdrawal Confirmation Modal */}
      {withdrawConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#202124]/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#DADCE0] shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#202124]">
                  Confirm Referral Withdrawal
                </h3>
                <p className="text-xs text-[#5F6368] mt-0.5">
                  Instant transfer to your saved payout destination
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWithdrawConfirmOpen(false)}
                className="p-1 rounded-lg text-[#5F6368] hover:bg-[#F1F3F4] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-4 space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-[#5F6368]">Withdrawal Amount</span>
                <span className="font-mono-tabular font-bold text-[#1E8E3E]">
                  ₹{referralBalance.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#5F6368]">Destination</span>
                <span className="font-semibold text-[#202124]">
                  {currentSeller.payoutSettings.upiId
                    ? `UPI (${currentSeller.payoutSettings.upiId})`
                    : `Bank (****${currentSeller.payoutSettings.accountNumber.slice(-4)})`}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setWithdrawConfirmOpen(false)}
                className="h-10 px-4 rounded-lg border border-[#DADCE0] text-sm font-medium text-[#202124] hover:bg-[#F8F9FA] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmWithdraw}
                className="h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold cursor-pointer"
              >
                Confirm Withdraw ₹{referralBalance}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
