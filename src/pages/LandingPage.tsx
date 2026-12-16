import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  Globe,
  AlertTriangle,
  Menu,
  X,
  TrendingUp,
  BadgeCheck,
  Lock,
} from 'lucide-react';
import { ClickbarryLogo } from '../components/ClickbarryLogo';
import { GlobalGrowthAnalyticsCard } from '../components/GlobalGrowthAnalyticsCard';
import { SecurityCertificatesSection } from '../components/SecurityCertificatesSection';
import { useSellerPlatform } from '../context/SellerPlatformContext';

export const LandingPage: React.FC = () => {
  const navigate = useNavigate();
  const { currentSeller } = useSellerPlatform();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleGetStarted = () => {
    setMobileMenuOpen(false);
    if (currentSeller?.isActivated) {
      navigate('/dashboard');
      return;
    }
    navigate('/auth');
  };

  const scrollToSection = (id: string) => {
    setMobileMenuOpen(false);
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="min-h-screen bg-white text-[#202124] flex flex-col">
      {/* Top Navigation Bar — 3-Zone Single Row */}
      <header className="sticky top-0 z-40 h-16 bg-white/95 backdrop-blur-sm border-b border-[#E8EAED]">
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-6">
          {/* Left: Brand Logo */}
          <div className="shrink-0">
            <ClickbarryLogo onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} />
          </div>

          {/* Center: Clean Navigation Links */}
          <nav className="hidden md:flex items-center gap-8" aria-label="Main navigation">
            <button
              type="button"
              onClick={() => scrollToSection('how-it-works')}
              className="text-sm font-medium text-[#5F6368] hover:text-[#1A73E8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              How It Works
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('sales-protection')}
              className="text-sm font-medium text-[#5F6368] hover:text-[#1A73E8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sales Protection
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('trust-and-security')}
              className="text-sm font-medium text-[#5F6368] hover:text-[#1A73E8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Trust &amp; Security
            </button>
          </nav>

          {/* Right: Primary Google Blue CTA + Mobile Toggle */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleGetStarted}
              className="hidden sm:inline-flex items-center justify-center h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 shadow-[0_1px_2px_rgba(26,115,232,0.28)] cursor-pointer"
            >
              Get Started
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="md:hidden p-2 rounded-lg text-[#5F6368] hover:bg-[#F1F3F4] cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Nav Drawer */}
        {mobileMenuOpen && (
          <div className="md:hidden bg-white border-b border-[#DADCE0] px-4 py-4 space-y-2 shadow-sm">
            <button
              type="button"
              onClick={() => scrollToSection('how-it-works')}
              className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium text-[#202124] hover:bg-[#F8F9FA] cursor-pointer"
            >
              How It Works
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('sales-protection')}
              className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium text-[#202124] hover:bg-[#F8F9FA] cursor-pointer"
            >
              Sales Protection
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('trust-and-security')}
              className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium text-[#202124] hover:bg-[#F8F9FA] cursor-pointer"
            >
              Trust &amp; Security
            </button>
            <button
              type="button"
              onClick={handleGetStarted}
              className="w-full mt-2 h-11 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold cursor-pointer"
            >
              Get Started
            </button>
          </div>
        )}
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section className="pt-12 pb-14 sm:pt-16 sm:pb-20 px-4 sm:px-6 border-b border-[#E8EAED]">
          <div className="max-w-6xl mx-auto">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
              {/* Hero Copy */}
              <div className="lg:col-span-7 space-y-6">
                <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-[#E8F0FE] border border-[#D2E3FC] text-[#1967D2] text-xs sm:text-[13px] font-semibold">
                  <BadgeCheck className="w-4 h-4 shrink-0" />
                  <span>Exclusively for Verified Sellers • ₹999 Lifetime Access</span>
                </div>

                <h1 className="font-display font-bold text-[#202124] tracking-tight leading-[1.12] text-[clamp(2.15rem,4vw,3.35rem)]">
                  Promote Your Affiliate Links with Tracked First-Month Sales
                </h1>

                <p className="text-base sm:text-lg text-[#5F6368] leading-relaxed max-w-2xl">
                  List any legitimate affiliate product, track 5 to 10 target sales within your 30-day post-approval window—with transparent post-30-day refund review on your ₹999 subscription.
                </p>

                <div className="pt-1 flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={handleGetStarted}
                    className="inline-flex items-center justify-center gap-2 h-12 px-7 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-[15px] font-semibold transition-colors shadow-[0_1px_3px_rgba(26,115,232,0.3)] cursor-pointer"
                  >
                    <span>Get Started</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollToSection('sales-protection')}
                    className="inline-flex items-center justify-center h-12 px-5 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#F8F9FA] text-[#202124] text-sm font-medium transition-colors cursor-pointer"
                  >
                    Read 30-Day Policy Terms
                  </button>
                </div>
              </div>

              {/* Clean Material Seller Protection Card Preview */}
              <div className="lg:col-span-5">
                <div className="rounded-2xl bg-[#F8F9FA] border border-[#DADCE0] p-6 space-y-5">
                  <div className="flex items-center justify-between pb-4 border-b border-[#E8EAED]">
                    <div>
                      <p className="text-xs font-medium text-[#5F6368] uppercase tracking-wider">
                        Seller Protection Plan
                      </p>
                      <p className="text-base font-bold text-[#202124] mt-0.5">
                        30-Day Performance Tracking
                      </p>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-[#E8F0FE] text-[#1A73E8] flex items-center justify-center border border-[#D2E3FC]">
                      <ShieldCheck className="w-5 h-5" />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl bg-white border border-[#E8EAED] p-4">
                      <p className="text-xs text-[#5F6368] font-medium">Target Sales</p>
                      <p className="font-mono-tabular text-2xl font-bold text-[#202124] mt-1">
                        5 – 10
                      </p>
                      <p className="text-[11px] text-[#1E8E3E] font-medium mt-1">
                        Within first 30 days
                      </p>
                    </div>
                    <div className="rounded-xl bg-white border border-[#E8EAED] p-4">
                      <p className="text-xs text-[#5F6368] font-medium">Lifetime Fee</p>
                      <p className="font-mono-tabular text-2xl font-bold text-[#1A73E8] mt-1">
                        ₹999
                      </p>
                      <p className="text-[11px] text-[#5F6368] font-medium mt-1">
                        One-time • Post-30-day review
                      </p>
                    </div>
                  </div>

                  <div className="rounded-xl bg-white border border-[#E8EAED] p-4 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#202124]">
                        Global Buyer Network
                      </span>
                      <span className="font-mono-tabular font-semibold text-[#1A73E8]">
                        50M+ active buyers
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#202124]">
                        Platform Security
                      </span>
                      <span className="font-semibold text-[#1E8E3E]">
                        256-Bit SSL &amp; Verified
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#202124]">
                        Content Moderation
                      </span>
                      <span className="font-semibold text-[#B06000]">
                        No Adult/Sexual Links
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 3 Feature Cards Below Hero */}
            <div className="mt-12 grid grid-cols-1 md:grid-cols-3 gap-5">
              {/* Feature Card 1 */}
              <div className="rounded-xl bg-[#F8F9FA] border border-[#DADCE0] p-6 flex flex-col justify-between gap-4 hover:border-[#BDC1C6] transition-colors">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono-tabular text-xs font-semibold text-[#1A73E8] bg-[#E8F0FE] px-2.5 py-1 rounded-md">
                      01
                    </span>
                    <TrendingUp className="w-5 h-5 text-[#1E8E3E]" />
                  </div>
                  <h2 className="font-display text-[17px] font-bold text-[#202124] leading-snug">
                    1st-Month Sales Benchmark: 5-10 Target Sales in 30 Days
                  </h2>
                </div>
                <p className="text-sm text-[#5F6368] leading-relaxed">
                  Every newly verified seller receives a tracked 30-day launch window after approval. Refund eligibility for the ₹999 fee is reviewed only after completing 30 full days.
                </p>
              </div>

              {/* Feature Card 2 */}
              <div className="rounded-xl bg-[#F8F9FA] border border-[#DADCE0] p-6 flex flex-col justify-between gap-4 hover:border-[#BDC1C6] transition-colors">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono-tabular text-xs font-semibold text-[#1A73E8] bg-[#E8F0FE] px-2.5 py-1 rounded-md">
                      02
                    </span>
                    <ShieldCheck className="w-5 h-5 text-[#1A73E8]" />
                  </div>
                  <h2 className="font-display text-[17px] font-bold text-[#202124] leading-snug">
                    ₹999 Lifetime Access: One-Time Fee, No Adult/Sexual Products
                  </h2>
                </div>
                <p className="text-sm text-[#5F6368] leading-relaxed">
                  Pay ₹999 once with zero recurring monthly charges. Strictly moderated for legitimate commerce—adult or sexual affiliate products result in an immediate permanent ban.
                </p>
              </div>

              {/* Feature Card 3 */}
              <div className="rounded-xl bg-[#F8F9FA] border border-[#DADCE0] p-6 flex flex-col justify-between gap-4 hover:border-[#BDC1C6] transition-colors">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono-tabular text-xs font-semibold text-[#1A73E8] bg-[#E8F0FE] px-2.5 py-1 rounded-md">
                      03
                    </span>
                    <Globe className="w-5 h-5 text-[#1A73E8]" />
                  </div>
                  <h2 className="font-display text-[17px] font-bold text-[#202124] leading-snug">
                    50M+ Global Buyers: Instant Exposure in 140+ Markets
                  </h2>
                </div>
                <p className="text-sm text-[#5F6368] leading-relaxed">
                  Connect your verified affiliate products with over 50 million active buyers across India, US, UK, and Europe—backed by 99.9% verified human traffic.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* How It Works Section */}
        <section id="how-it-works" className="py-16 px-4 sm:px-6 bg-white border-b border-[#E8EAED]">
          <div className="max-w-6xl mx-auto space-y-10">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold text-[#1A73E8] uppercase tracking-wider mb-2">
                How It Works
              </p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#202124] tracking-tight">
                From Seller Onboarding to Tracked Sales in 30 Days
              </h2>
              <p className="text-sm sm:text-base text-[#5F6368] mt-2">
                Built strictly for sellers and digital product promoters seeking clean compliance, predictable tracking, and zero recurring SaaS fees.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {[
                {
                  step: 'Step 01',
                  title: 'Personal & Business Profile',
                  desc: 'Enter your contact details, mobile number (+91 & global codes), business type, and primary product category.',
                },
                {
                  step: 'Step 02',
                  title: 'Activate ₹999 Lifetime Pass',
                  desc: 'Review the Sales Policy and Strict Content Policy, accept terms, and unlock lifetime seller access.',
                },
                {
                  step: 'Step 03',
                  title: 'Publish Legitimate Links',
                  desc: 'Add compliant affiliate URLs in Tech, SaaS, Education, Finance, or Fashion directly from your dashboard.',
                },
                {
                  step: 'Step 04',
                  title: 'Track 5–10 Target Sales',
                  desc: 'Monitor verified clicks and your 30-day performance counter directly inside your Seller Dashboard.',
                },
              ].map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl bg-[#F8F9FA] border border-[#DADCE0] p-5 space-y-2.5"
                >
                  <span className="font-mono-tabular text-xs font-semibold text-[#1A73E8]">
                    {item.step}
                  </span>
                  <h3 className="font-display text-base font-bold text-[#202124]">{item.title}</h3>
                  <p className="text-sm text-[#5F6368] leading-relaxed">{item.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 50M+ Global Customers Growth Graph & Trust Metrics */}
        <GlobalGrowthAnalyticsCard />

        {/* Sales Protection & Strict Policy Section */}
        <section
          id="sales-protection"
          className="py-16 px-4 sm:px-6 bg-white border-b border-[#E8EAED]"
        >
          <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-2 gap-8 items-stretch">
            <div className="rounded-2xl bg-white border border-[#1E8E3E]/35 p-7 space-y-4 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#137333] bg-[#E6F4EA] border border-[#CEEAD6] px-3 py-1 rounded-md">
                  <ShieldCheck className="w-4 h-4" />
                  <span>1st-Month Sales Tracking</span>
                </div>
                <h2 className="font-display text-2xl font-bold text-[#202124] tracking-tight">
                  5 to 10 Target Sales Benchmark in 30 Days
                </h2>
                <p className="text-sm text-[#5F6368] leading-relaxed">
                  New sellers receive a 30-day performance tracker inside their dashboard immediately after Admin approval of their ₹999 Lifetime Seller Account. Refund eligibility is reviewed strictly after 30 full days from approval, subject to platform compliance.
                </p>
              </div>
              <div className="pt-4 border-t border-[#E8EAED] grid grid-cols-3 gap-3 text-center">
                <div className="rounded-lg bg-[#F8F9FA] p-3">
                  <p className="font-mono-tabular text-lg font-bold text-[#202124]">30 Days</p>
                  <p className="text-[11px] text-[#5F6368]">Tracking Window</p>
                </div>
                <div className="rounded-lg bg-[#F8F9FA] p-3">
                  <p className="font-mono-tabular text-lg font-bold text-[#1E8E3E]">5 – 10</p>
                  <p className="text-[11px] text-[#5F6368]">Target Sales</p>
                </div>
                <div className="rounded-lg bg-[#F8F9FA] p-3">
                  <p className="font-mono-tabular text-lg font-bold text-[#1A73E8]">₹999</p>
                  <p className="text-[11px] text-[#5F6368]">Post-30-Day Review</p>
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#F29900]/45 p-7 space-y-4 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#B06000] bg-[#FEF7E0] border border-[#FDE293] px-3 py-1 rounded-md">
                  <AlertTriangle className="w-4 h-4" />
                  <span>Strict Content Policy</span>
                </div>
                <h2 className="font-display text-2xl font-bold text-[#202124] tracking-tight">
                  Zero Tolerance for Adult or Sexual Products
                </h2>
                <p className="text-sm text-[#5F6368] leading-relaxed">
                  Clickbarry accepts legitimate affiliate links across Technology, SaaS, Education, Finance, Health &amp; Fitness, and Fashion. Listing any adult, sexually explicit, or NSFW product triggers an automated filter block and results in an immediate, permanent account ban without refund.
                </p>
              </div>
              <ul className="space-y-2.5 pt-4 border-t border-[#E8EAED] text-sm text-[#202124]">
                <li className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-[#1E8E3E] shrink-0" />
                  <span>Real-time keyword and domain screening before publishing</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-[#1E8E3E] shrink-0" />
                  <span>Clean brand-safe network exclusively for verified sellers</span>
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* Official Website, Security & Money Protection Certificates */}
        <SecurityCertificatesSection onGetStarted={handleGetStarted} />
      </main>

      {/* Quiet Footer */}
      <footer className="bg-[#F8F9FA] border-t border-[#E8EAED] py-8 px-4 sm:px-6">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <ClickbarryLogo size="sm" />
            <span className="text-xs text-[#5F6368]">
              Verified Seller Affiliate Platform
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-xs font-medium text-[#5F6368]">
            <button
              type="button"
              onClick={() => scrollToSection('how-it-works')}
              className="hover:text-[#1A73E8] cursor-pointer"
            >
              How It Works
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('sales-protection')}
              className="hover:text-[#1A73E8] cursor-pointer"
            >
              Sales Protection
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('trust-and-security')}
              className="hover:text-[#1A73E8] cursor-pointer"
            >
              Trust &amp; Security
            </button>
            <Link to="/terms" className="hover:text-[#1A73E8] whitespace-nowrap">
              Terms &amp; Conditions
            </Link>
            <Link to="/privacy" className="hover:text-[#1A73E8] whitespace-nowrap">
              Privacy Policy
            </Link>
            <Link to="/contact" className="hover:text-[#1A73E8] whitespace-nowrap">
              Contact Us
            </Link>
            <button
              type="button"
              onClick={handleGetStarted}
              className="text-[#1A73E8] font-semibold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Seller Login / Register
            </button>
            <button
              type="button"
              onClick={() => navigate('/?page=admin')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#DADCE0] bg-white hover:border-[#1A73E8] hover:text-[#1A73E8] text-[#5F6368] text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Lock className="w-3 h-3" />
              <span>Admin</span>
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
