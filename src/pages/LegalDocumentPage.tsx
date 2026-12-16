import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Mail } from 'lucide-react';
import { ClickbarryLogo } from '../components/ClickbarryLogo';

export type LegalPageKind = 'terms' | 'privacy' | 'contact';

interface LegalDocumentPageProps {
  kind: LegalPageKind;
}

export const LegalDocumentPage: React.FC<LegalDocumentPageProps> = ({ kind }) => {
  const navigate = useNavigate();

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [kind]);

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#202124] flex flex-col">
      {/* Clean Header */}
      <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur border-b border-[#E8EAED]">
        <div className="max-w-4xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <ClickbarryLogo size="sm" onClick={() => navigate('/')} />
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5F6368] hover:text-[#1A73E8] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Home</span>
          </Link>
        </div>
      </header>

      {/* Document Content */}
      <main className="flex-1 py-10 sm:py-14 px-4 sm:px-6">
        <article className="max-w-3xl mx-auto bg-white rounded-2xl border border-[#DADCE0] shadow-[0_1px_3px_rgba(32,33,36,0.06)] p-6 sm:p-10 space-y-6">
          {kind === 'terms' && (
            <>
              <div className="border-b border-[#E8EAED] pb-4">
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#202124] tracking-tight">
                  Terms &amp; Conditions
                </h1>
              </div>

              <div className="space-y-6 text-sm sm:text-[15px] leading-relaxed text-[#3C4043]">
                <section className="space-y-1.5">
                  <h2 className="font-semibold text-[#202124] text-base">
                    2. Account Activation &amp; One-Time Subscription Fee:
                  </h2>
                  <p>
                    Clickbarry is a digital marketplace platform where approved sellers can list and promote their compliant affiliate links. The ₹999 payment is a one-time platform listing and lifetime access subscription fee.
                  </p>
                </section>

                <section className="space-y-1.5">
                  <h2 className="font-semibold text-[#202124] text-base">
                    3. No Fixed Sales Promise (Sales Disclaimer):
                  </h2>
                  <p>
                    While sellers on Clickbarry may receive 5 or more sales within 30 days depending on product demand, market conditions, and link quality, Clickbarry makes NO promise of 5 sales or any specific earnings. The 5-sale milestone is an estimated performance benchmark and not a fixed promise or assured return.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="font-semibold text-[#202124] text-base">
                    4. 30-Day Refund Window &amp; Strict No-Early-Refund Policy:
                  </h2>
                  <ul className="space-y-2 pl-1">
                    <li>
                      • <span className="font-medium text-[#202124]">No Refund Before 30 Days:</span> If a customer requests a refund before completing 30 full days from the date of Admin Account Approval, no refund will be issued under any circumstances.
                    </li>
                    <li>
                      • <span className="font-medium text-[#202124]">Post-30-Day Review:</span> Refund eligibility is reviewed only after the full 30-day period has passed from the approval date, subject to compliance with all platform rules.
                    </li>
                  </ul>
                </section>

                <section className="space-y-1.5">
                  <h2 className="font-semibold text-[#202124] text-base">
                    4. User Responsibility:
                  </h2>
                  <p>
                    By completing the ₹999 payment on Clickbarry, you acknowledge that you have read, understood, and agreed to these Terms &amp; Conditions. You are solely responsible for any payment you make, the affiliate products you list, and your own business decisions on the platform. Clickbarry is not liable for individual sales outcomes.
                  </p>
                </section>

                <section className="space-y-1.5">
                  <h2 className="font-semibold text-[#202124] text-base">
                    5. Prohibited Content Policy:
                  </h2>
                  <p>
                    Listing any adult, sexual, illegal, or misleading affiliate links will result in an immediate and permanent account ban without any refund.
                  </p>
                </section>
              </div>
            </>
          )}

          {kind === 'privacy' && (
            <>
              <div className="border-b border-[#E8EAED] pb-4">
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#202124] tracking-tight">
                  Privacy Policy
                </h1>
              </div>

              <ul className="space-y-4 text-sm sm:text-[15px] leading-relaxed text-[#3C4043]">
                <li>
                  • <span className="font-semibold text-[#202124]">Information Collection:</span> We securely collect your name, email address, phone number, business details, and payment transaction ID during registration for account verification and platform operations.
                </li>
                <li>
                  • <span className="font-semibold text-[#202124]">Data Protection:</span> Your personal information is used strictly for seller verification, payment processing, and customer support. We never sell or rent your personal data to third parties.
                </li>
                <li>
                  • <span className="font-semibold text-[#202124]">Payment Security:</span> All payments are securely processed through Razorpay using industry-standard 256-bit encryption.
                </li>
              </ul>
            </>
          )}

          {kind === 'contact' && (
            <>
              <div className="border-b border-[#E8EAED] pb-4">
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#202124] tracking-tight">
                  Contact Us
                </h1>
              </div>

              <div className="space-y-5 text-sm sm:text-[15px] leading-relaxed text-[#3C4043]">
                <p>
                  If you need assistance with your seller account, approval status, or platform policies, please reach out to our official support team through the platform help desk or support email. Our team responds to all inquiries within 24 to 48 business hours.
                </p>

                <div className="pt-2">
                  <a
                    href="mailto:support@clickbarry.com"
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#E8F0FE] text-[#1A73E8] hover:bg-[#D2E3FC]/70 text-sm font-semibold transition-colors"
                  >
                    <Mail className="w-4 h-4" />
                    <span>support@clickbarry.com</span>
                  </a>
                </div>
              </div>
            </>
          )}
        </article>
      </main>

      {/* Quiet Footer Navigation */}
      <footer className="bg-white border-t border-[#E8EAED] py-6 px-4 sm:px-6">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-4 text-xs font-medium text-[#5F6368]">
          <ClickbarryLogo size="sm" onClick={() => navigate('/')} />
          <div className="flex flex-wrap items-center gap-5">
            <Link
              to="/terms"
              className={kind === 'terms' ? 'text-[#1A73E8] font-semibold' : 'hover:text-[#1A73E8]'}
            >
              Terms &amp; Conditions
            </Link>
            <Link
              to="/privacy"
              className={
                kind === 'privacy' ? 'text-[#1A73E8] font-semibold' : 'hover:text-[#1A73E8]'
              }
            >
              Privacy Policy
            </Link>
            <Link
              to="/contact"
              className={
                kind === 'contact' ? 'text-[#1A73E8] font-semibold' : 'hover:text-[#1A73E8]'
              }
            >
              Contact Us
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
};
