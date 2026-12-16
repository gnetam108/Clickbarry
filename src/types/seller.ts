export type BusinessType =
  | 'Individual Creator'
  | 'Digital Marketer'
  | 'E-commerce Brand'
  | 'Agency';

export type SellerCategory =
  | 'Tech & Electronics'
  | 'Fashion & Beauty'
  | 'Finance'
  | 'Health & Fitness'
  | 'Education'
  | 'Software/SaaS'
  | 'Other';

export interface SocialLinks {
  instagram: string;
  youtube: string;
  twitter: string;
  website: string;
}

export interface PayoutSettings {
  upiId: string;
  accountHolderName: string;
  accountNumber: string;
  ifscCode: string;
}

export interface AffiliateLinkItem {
  id: string;
  title: string;
  url: string;
  category: SellerCategory;
  clicks: number;
  sales: number;
  status: 'Active';
  createdAt: string;
}

export interface ReferralActivityItem {
  id: string;
  referredSellerName: string;
  amount: number;
  status: 'Credited';
  createdAt: string;
}

export interface WithdrawalHistoryItem {
  id: string;
  amount: number;
  destination: string;
  status: 'Processing' | 'Paid' | 'Completed' | 'Rejected';
  createdAt: string;
  processedAt?: string;
}

export interface SellerAccount {
  id: string;
  firstName: string;
  surname: string;
  email: string;
  password: string;
  countryCode: string;
  mobileNumber: string;
  businessType: BusinessType;
  primaryCategory: SellerCategory;
  businessDescription: string;
  isActivated: boolean;
  status?: 'under_review' | 'approved' | 'banned' | 'refunded';
  adminApproved?: boolean;
  approvalStatus?: 'pending' | 'approved' | 'banned' | 'refunded';
  approvalDate?: string | null;
  approvedAt?: string | null;
  isBanned?: boolean;
  isRefunded?: boolean;
  bannedAt?: string | null;
  activatedAt: string | null;
  guaranteePeriodDays: number;
  guaranteeTargetMin: number;
  guaranteeTargetMax: number;
  guaranteeSalesCompleted: number;
  salesCount?: number;
  referralCode: string;
  referredBy?: string | null;
  referralBalance: number;
  walletBalance?: number;
  profilePhoto: string | null;
  socialLinks: SocialLinks;
  payoutSettings: PayoutSettings;
  affiliateLinks: AffiliateLinkItem[];
  referralHistory: ReferralActivityItem[];
  withdrawalHistory: WithdrawalHistoryItem[];
  paymentId?: string | null;
  paymentStatus?: 'paid' | 'pending' | string;
  amountPaid?: number;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
}

export interface RegistrationDraft {
  step: 1 | 2 | 3;
  firstName: string;
  surname: string;
  email: string;
  password: string;
  countryCode: string;
  mobileNumber: string;
  businessType: BusinessType;
  primaryCategory: SellerCategory;
  businessDescription: string;
  referredByCode: string;
}

export type DashboardSection = 'dashboard' | 'links' | 'referrals' | 'profile' | 'support';

export const SUPPORT_TICKET_CATEGORIES = [
  'Account Approval (7-14 Days)',
  'Affiliate Link Issue',
  'Referral & Withdrawal',
  'Sales & Refund Policy',
  'Other',
] as const;

export type SupportTicketCategory = (typeof SUPPORT_TICKET_CATEGORIES)[number];

export interface SupportTicketRecord {
  id: string;
  sellerId: string;
  sellerName: string;
  sellerEmail: string;
  category: SupportTicketCategory | string;
  message: string;
  status: 'open' | 'resolved';
  createdAt: string;
  resolvedAt?: string | null;
}

export const BUSINESS_TYPES: BusinessType[] = [
  'Individual Creator',
  'Digital Marketer',
  'E-commerce Brand',
  'Agency',
];

export const SELLER_CATEGORIES: SellerCategory[] = [
  'Tech & Electronics',
  'Fashion & Beauty',
  'Finance',
  'Health & Fitness',
  'Education',
  'Software/SaaS',
  'Other',
];

export interface CountryCodeOption {
  code: string;
  flag: string;
  country: string;
}

export const COUNTRY_CODES: CountryCodeOption[] = [
  { code: '+91', flag: '🇮🇳', country: 'India' },
  { code: '+1', flag: '🇺🇸', country: 'United States' },
  { code: '+44', flag: '🇬🇧', country: 'United Kingdom' },
  { code: '+971', flag: '🇦🇪', country: 'UAE' },
  { code: '+65', flag: '🇸🇬', country: 'Singapore' },
  { code: '+61', flag: '🇦🇺', country: 'Australia' },
  { code: '+49', flag: '🇩🇪', country: 'Germany' },
  { code: '+1-CA', flag: '🇨🇦', country: 'Canada' },
];
