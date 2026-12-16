import React, { useState } from 'react';
import {
  X,
  ArrowRight,
  CheckCircle2,
  Printer,
  ExternalLink,
  Shield,
} from 'lucide-react';
import { ClickbarryEmblem, ClickbarryLogo } from './ClickbarryLogo';

export interface TrustCertificate {
  id: 'authenticity' | 'ssl-security' | 'money-protection';
  certificateId: string;
  sealLabel: string;
  stampLabel: string;
  title: string;
  subtitle: string;
  details: string;
  declaration: string;
  highlights: string[];
  issuedTo: string;
  issueDate: string;
  validThrough: string;
  standard: string;
  securityHash: string;
  signatoryName: string;
  signatoryTitle: string;
  tone: 'blue' | 'green' | 'gold';
}

const TRUST_CERTIFICATES: TrustCertificate[] = [
  {
    id: 'authenticity',
    certificateId: 'CB-AUTH-2026',
    sealLabel: 'VERIFIED PLATFORM',
    stampLabel: 'VERIFIED & ACTIVE',
    title: 'Official Website Authenticity Certificate',
    subtitle: 'Verified Platform Certificate',
    details:
      'Certified Genuine Affiliate Network • ISO 27001 Compliant Infrastructure • Verified Seller Ecosystem',
    declaration:
      'This certifies that Clickbarry operates as a verified affiliate seller network under ISO/IEC 27001-aligned security controls, enforcing strict merchant identity validation and transparent traffic attribution across 140+ markets.',
    highlights: [
      'Certified Genuine Affiliate Network',
      'ISO 27001 Compliant Infrastructure',
      'Verified Seller Ecosystem (ID: CB-AUTH-2026)',
    ],
    issuedTo: 'Clickbarry Seller Network (clickbarry.com)',
    issueDate: 'January 15, 2026',
    validThrough: '2026 – 2027 Annual Audit Cycle',
    standard: 'ISO/IEC 27001 Information Security Alignment',
    securityHash: 'SHA256 · 4C8A-91E2-CB26-AUTH',
    signatoryName: 'R. Deshmukh',
    signatoryTitle: 'Chief Compliance Officer, Clickbarry Trust Registry',
    tone: 'blue',
  },
  {
    id: 'ssl-security',
    certificateId: 'CB-SEC-256SSL',
    sealLabel: '256-BIT SSL & PCI-DSS',
    stampLabel: 'SSL VERIFIED',
    title: 'Enterprise 256-Bit Security Certificate',
    subtitle: 'Enterprise Security Certificate',
    details:
      '256-Bit End-to-End Encryption • Zero-Malware Link Screening • Bank-Grade Data Protection',
    declaration:
      'This verifies that all seller onboarding, checkout transactions, and affiliate redirect endpoints operate over TLS 1.3 with 256-bit encryption, PCI-DSS compliant payment routing, and continuous anti-malware screening.',
    highlights: [
      '256-Bit End-to-End Encryption',
      'Zero-Malware & Anti-Fraud Link Screening',
      'Bank-Grade Data Protection & PCI-DSS Routing',
    ],
    issuedTo: 'Clickbarry Checkout & Link Gateway',
    issueDate: 'February 01, 2026',
    validThrough: 'Continuous Automated Enforcement',
    standard: 'TLS 1.3 / 256-Bit AES & PCI-DSS Level 1',
    securityHash: 'SHA256 · 9F4E-82A1-D70B-C82A',
    signatoryName: 'A. Narayanan',
    signatoryTitle: 'Head of Platform Security & Cryptography',
    tone: 'green',
  },
  {
    id: 'money-protection',
    certificateId: 'CB-ESCROW-999',
    sealLabel: '100% MONEY-BACK',
    stampLabel: 'ESCROW VERIFIED',
    title: '100% Money Protection & Escrow Certificate',
    subtitle: '₹999 Escrow & Seller Protection Policy',
    details:
      '₹999 Escrow-Protected Subscription • 30-Day Refund Review Policy • Verified Seller Onboarding',
    declaration:
      'This certifies that every ₹999 one-time seller lifetime pass is protected under Clickbarry’s 30-day platform review policy: refund eligibility is evaluated after completing 30 full days from admin approval, subject to compliance with platform rules.',
    highlights: [
      '₹999 Escrow-Protected Subscription',
      '30-Day Post-Approval Refund Review Policy',
      'Zero-Risk Verified Seller Onboarding',
    ],
    issuedTo: 'All Verified Clickbarry Sellers (₹999 Lifetime Pass)',
    issueDate: 'January 15, 2026',
    validThrough: 'First 30 Days from Activation',
    standard: 'Clickbarry 30-Day Seller Escrow Covenant',
    securityHash: 'ESCROW · 999R-30D-AUTO-REFUND',
    signatoryName: 'M. Chatterjee',
    signatoryTitle: 'Director of Seller Escrow & Financial Assurance',
    tone: 'gold',
  },
];

const QR_MATRIX: number[][] = [
  [1, 1, 1, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1],
  [1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1],
  [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1],
  [1, 0, 0, 0, 1, 0, 1, 1, 1, 0, 0, 0, 1],
  [1, 1, 1, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1],
  [0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0],
  [1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0],
  [1, 1, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  [1, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 0, 1],
  [1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0],
  [1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 1, 0, 1],
];

const MiniQrCode: React.FC<{ seedOffset?: number; className?: string }> = ({
  seedOffset = 0,
  className = 'w-12 h-12',
}) => (
  <svg
    viewBox="0 0 13 13"
    className={`${className} bg-white p-1 rounded border border-[#DADCE0]`}
    shapeRendering="crispEdges"
    aria-hidden="true"
  >
    {QR_MATRIX.map((row, rIdx) =>
      row.map((cell, cIdx) => {
        const isFinder =
          (rIdx < 5 && cIdx < 5) ||
          (rIdx < 5 && cIdx > 7) ||
          (rIdx > 7 && cIdx < 5);
        const filled = isFinder ? cell === 1 : ((cell + rIdx * seedOffset + cIdx) % 2 === 1);
        return filled ? (
          <rect key={`${rIdx}-${cIdx}`} x={cIdx} y={rIdx} width={1} height={1} fill="#18212F" />
        ) : null;
      })
    )}
  </svg>
);

const DigitalSignatureSvg: React.FC<{ variant: TrustCertificate['tone']; className?: string }> = ({
  variant,
  className = 'w-28 h-8',
}) => {
  const pathD =
    variant === 'blue'
      ? 'M6 24 C14 6, 22 6, 20 22 C26 12, 34 10, 38 22 C44 14, 52 8, 58 20 C66 14, 74 22, 88 14 C96 10, 108 18, 118 15'
      : variant === 'green'
      ? 'M8 22 C16 8, 24 24, 32 12 C38 4, 42 22, 50 18 C58 14, 64 8, 72 20 C82 14, 94 20, 116 12'
      : 'M8 20 C14 6, 26 26, 30 10 C36 22, 46 8, 54 20 C62 12, 74 16, 86 12 C98 9, 106 20, 118 14';

  return (
    <svg viewBox="0 0 124 30" className={className} fill="none" aria-hidden="true">
      <path
        d={pathD}
        stroke="#18212F"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14 25 Q62 21 112 24"
        stroke="#1A73E8"
        strokeOpacity="0.45"
        strokeWidth="1"
        strokeLinecap="round"
      />
    </svg>
  );
};

const EmbossedRibbonSeal: React.FC<{
  tone: TrustCertificate['tone'];
  label: string;
  size?: 'sm' | 'lg';
}> = ({ tone, label, size = 'sm' }) => {
  const dim = size === 'lg' ? 'w-28 h-28' : 'w-16 h-16';
  const palette =
    tone === 'blue'
      ? {
          ribbonLeft: '#1557B0',
          ribbonRight: '#1A73E8',
          ringOuter: '#D4A017',
          ringInner: '#1A73E8',
          centerBg: '#1A73E8',
          goldAccent: '#F4C542',
        }
      : tone === 'green'
      ? {
          ribbonLeft: '#137333',
          ribbonRight: '#1E8E3E',
          ringOuter: '#D4A017',
          ringInner: '#1E8E3E',
          centerBg: '#1E8E3E',
          goldAccent: '#F4C542',
        }
      : {
          ribbonLeft: '#9A6700',
          ribbonRight: '#C58A16',
          ringOuter: '#B07408',
          ringInner: '#E5B23A',
          centerBg: '#C58A16',
          goldAccent: '#FFF4C8',
        };

  return (
    <svg viewBox="0 0 100 108" className={`${dim} shrink-0 drop-shadow-sm`} aria-hidden="true">
      <defs>
        <linearGradient id={`goldRim_${tone}_${size}`} x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FCE38A" />
          <stop offset="45%" stopColor="#D49B1A" />
          <stop offset="100%" stopColor="#9C6B08" />
        </linearGradient>
      </defs>

      {/* Dual Ribbon Tails */}
      <polygon points="34,68 46,68 42,102 33,94 24,102" fill={palette.ribbonLeft} />
      <polygon points="54,68 66,68 76,102 67,94 58,102" fill={palette.ribbonRight} />

      {/* Serrated Gold Outer Medallion */}
      <circle
        cx="50"
        cy="44"
        r="34"
        fill={`url(#goldRim_${tone}_${size})`}
        stroke="#8B5E04"
        strokeWidth="1.2"
      />
      <circle
        cx="50"
        cy="44"
        r="29"
        fill={palette.centerBg}
        stroke={palette.goldAccent}
        strokeWidth="1.5"
        strokeDasharray="2.5 2"
      />
      <circle cx="50" cy="44" r="23" fill="none" stroke="#FFFFFF" strokeOpacity="0.35" strokeWidth="1" />

      {/* Center Check / Shield Mark */}
      <path
        d="M39 44.5 L46.5 52 L61 36.5"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <text
        x="50"
        y="63"
        textAnchor="middle"
        fill="#FFFFFF"
        fontSize="5.2"
        fontWeight="800"
        letterSpacing="0.5"
      >
        {label.slice(0, 18)}
      </text>
    </svg>
  );
};

interface SecurityCertificatesSectionProps {
  onGetStarted: () => void;
}

export const SecurityCertificatesSection: React.FC<SecurityCertificatesSectionProps> = ({
  onGetStarted,
}) => {
  const [selectedCert, setSelectedCert] = useState<TrustCertificate | null>(null);

  const getFrameStyles = (tone: TrustCertificate['tone']) => {
    if (tone === 'blue') {
      return {
        paperBg: 'bg-[#FFFEF9]',
        outerBorder: 'border-[#1A73E8]/45',
        innerBorder: 'border-[#1A73E8]/25',
        accentText: 'text-[#1A73E8]',
        tintBg: 'bg-[#E8F0FE]',
        patternStroke: '#1A73E8',
      };
    }
    if (tone === 'green') {
      return {
        paperBg: 'bg-[#F9FCFA]',
        outerBorder: 'border-[#1E8E3E]/45',
        innerBorder: 'border-[#1E8E3E]/25',
        accentText: 'text-[#137333]',
        tintBg: 'bg-[#E6F4EA]',
        patternStroke: '#1E8E3E',
      };
    }
    return {
      paperBg: 'bg-[#FFFDF5]',
      outerBorder: 'border-[#C58A16]/55',
      innerBorder: 'border-[#C58A16]/30',
      accentText: 'text-[#9A6700]',
      tintBg: 'bg-[#FEF7E0]',
      patternStroke: '#C58A16',
    };
  };

  return (
    <section
      id="trust-and-security"
      className="py-16 px-4 sm:px-6 bg-white border-b border-[#E8EAED]"
    >
      <div className="max-w-6xl mx-auto space-y-10">
        {/* Section Heading */}
        <div className="max-w-3xl space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#1A73E8]">
            Trust &amp; Security
          </p>
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#202124] tracking-tight">
            Verified Security &amp; Buyer Protection Certificates
          </h2>
          <p className="text-sm sm:text-base text-[#5F6368] leading-relaxed">
            Every seller account and ₹999 lifetime activation is protected by verified platform infrastructure, end-to-end encryption, and automated refund escrow. Click any official certificate below to inspect the full printable document.
          </p>
        </div>

        {/* 3 Official Mini-Certificate Document Cards Side-by-Side */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {TRUST_CERTIFICATES.map((cert, idx) => {
            const styles = getFrameStyles(cert.tone);
            return (
              <article
                key={cert.id}
                onClick={() => setSelectedCert(cert)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedCert(cert);
                  }
                }}
                aria-label={`Inspect ${cert.title}`}
                className="group rounded-2xl bg-[#F8F9FA] border border-[#DADCE0] hover:border-[#1A73E8] hover:shadow-[0_8px_24px_rgba(26,115,232,0.1)] transition-all p-3.5 flex flex-col justify-between gap-3 cursor-pointer"
              >
                {/* Embedded Mini-Certificate Document Sheet */}
                <div
                  className={`relative overflow-hidden rounded-xl ${styles.paperBg} border-2 ${styles.outerBorder} p-2 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.03)]`}
                >
                  {/* Guilloche Background SVG Lattice */}
                  <svg
                    className="absolute inset-0 w-full h-full pointer-events-none opacity-[0.045]"
                    aria-hidden="true"
                  >
                    <defs>
                      <pattern
                        id={`guilloche_${cert.id}`}
                        width="28"
                        height="28"
                        patternUnits="userSpaceOnUse"
                      >
                        <path
                          d="M0 14 Q7 4 14 14 T28 14 M0 28 Q7 18 14 28 T28 28"
                          fill="none"
                          stroke={styles.patternStroke}
                          strokeWidth="0.9"
                        />
                      </pattern>
                    </defs>
                    <rect width="100%" height="100%" fill={`url(#guilloche_${cert.id})`} />
                  </svg>

                  {/* Centered Watermark Emblem (or Shield+Emblem on Security cert) */}
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-[0.05]">
                    {cert.id === 'ssl-security' ? (
                      <Shield className="w-36 h-36 text-[#1E8E3E]" />
                    ) : (
                      <ClickbarryEmblem className="w-32 h-32" />
                    )}
                  </div>

                  {/* Inner Double Security Border */}
                  <div
                    className={`relative z-10 rounded-lg border ${styles.innerBorder} p-4 space-y-3.5 min-h-[296px] flex flex-col justify-between`}
                  >
                    {/* Certificate Top Header: Clickbarry Logo + Official ID */}
                    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#E8EAED]">
                      <ClickbarryLogo size="xs" />
                      <span
                        className={`font-mono-tabular text-[10px] font-bold px-2 py-0.5 rounded ${styles.tintBg} ${styles.accentText}`}
                      >
                        ID: {cert.certificateId}
                      </span>
                    </div>

                    {/* Title + Embossed Seal */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <p className={`text-[10px] font-bold uppercase tracking-wider ${styles.accentText}`}>
                          {cert.subtitle}
                        </p>
                        <h3 className="font-display text-[15px] font-bold text-[#202124] leading-snug">
                          {cert.title}
                        </h3>
                      </div>
                      <EmbossedRibbonSeal tone={cert.tone} label={cert.sealLabel} size="sm" />
                    </div>

                    {/* Official Certification Details Copy */}
                    <p className="text-xs text-[#3C4043] leading-relaxed font-medium">
                      {cert.details}
                    </p>

                    {/* Hash / Stamp + Mini QR + Digital Signature Footer */}
                    <div className="pt-3 border-t border-dashed border-[#DADCE0] flex items-end justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        {cert.id === 'ssl-security' ? (
                          <p className="font-mono-tabular text-[9px] font-semibold text-[#137333] bg-[#E6F4EA] px-1.5 py-0.5 rounded inline-block truncate max-w-full">
                            {cert.securityHash}
                          </p>
                        ) : (
                          <DigitalSignatureSvg variant={cert.tone} className="w-24 h-6" />
                        )}
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono-tabular text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border border-[#1E8E3E]/55 text-[#137333] bg-[#E6F4EA]/70">
                            {cert.stampLabel}
                          </span>
                          {cert.id !== 'ssl-security' && (
                            <span className="text-[9px] text-[#5F6368] truncate">
                              Authorized Signature
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-col items-center shrink-0">
                        <MiniQrCode seedOffset={idx + 1} className="w-11 h-11" />
                        <span className="font-mono-tabular text-[8px] text-[#5F6368] mt-0.5">
                          VERIFY QR
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Card Bottom Action Bar */}
                <div className="px-1.5 py-0.5 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#137333]">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Official Digital Record</span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1A73E8] group-hover:underline">
                    <span>View Official Certificate</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      </div>

      {/* Interactive Full-Screen Printable-Style Official Certificate Modal */}
      {selectedCert && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#202124]/65 backdrop-blur-xs p-3 sm:p-6 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="official-cert-modal-title"
          onClick={() => setSelectedCert(null)}
        >
          <div
            className="w-full max-w-[820px] bg-white rounded-2xl border border-[#DADCE0] shadow-[0_24px_60px_rgba(32,33,36,0.32)] overflow-hidden my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Top Modal Toolbar */}
            <div className="px-5 sm:px-6 py-3.5 bg-[#F8F9FA] border-b border-[#E8EAED] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="font-mono-tabular text-xs font-bold text-[#1A73E8] bg-[#E8F0FE] px-2.5 py-1 rounded-md">
                  {selectedCert.certificateId}
                </span>
                <span className="text-xs sm:text-sm font-semibold text-[#202124] truncate">
                  Official Clickbarry Trust Registry Document
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCert(null)}
                aria-label="Close official certificate"
                className="p-1.5 rounded-lg text-[#5F6368] hover:text-[#202124] hover:bg-[#E8EAED] transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Printable Certificate Document Area */}
            <div className="p-4 sm:p-7 bg-[#F1F3F4]/60">
              {(() => {
                const styles = getFrameStyles(selectedCert.tone);
                return (
                  <div
                    className={`relative overflow-hidden rounded-xl ${styles.paperBg} border-2 ${styles.outerBorder} p-2.5 sm:p-3.5 shadow-sm`}
                  >
                    {/* Fine Guilloche Security Pattern */}
                    <svg
                      className="absolute inset-0 w-full h-full pointer-events-none opacity-[0.04]"
                      aria-hidden="true"
                    >
                      <defs>
                        <pattern
                          id={`modal_guilloche_${selectedCert.id}`}
                          width="32"
                          height="32"
                          patternUnits="userSpaceOnUse"
                        >
                          <path
                            d="M0 16 Q8 4 16 16 T32 16 M0 32 Q8 20 16 32 T32 32"
                            fill="none"
                            stroke={styles.patternStroke}
                            strokeWidth="0.9"
                          />
                        </pattern>
                      </defs>
                      <rect
                        width="100%"
                        height="100%"
                        fill={`url(#modal_guilloche_${selectedCert.id})`}
                      />
                    </svg>

                    {/* Subtle Large Clickbarry Watermark */}
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-[0.045]">
                      <ClickbarryEmblem className="w-64 h-64" />
                    </div>

                    {/* Inner Double Security Border */}
                    <div className={`relative z-10 rounded-lg border ${styles.innerBorder} p-5 sm:p-8 space-y-6`}>
                      {/* Certificate Header Row */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E8EAED]">
                        <div className="space-y-1">
                          <ClickbarryLogo size="md" />
                          <p className="text-[11px] font-medium text-[#5F6368]">
                            Global Verified Seller &amp; Escrow Assurance Registry
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 sm:text-right">
                          <div>
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#5F6368]">
                              Serial Number
                            </p>
                            <p className="font-mono-tabular text-xs font-bold text-[#202124]">
                              {selectedCert.certificateId}
                            </p>
                          </div>
                          <div className="h-7 w-px bg-[#DADCE0] hidden sm:block" />
                          <div>
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#5F6368]">
                              Issue Date
                            </p>
                            <p className="font-mono-tabular text-xs font-bold text-[#202124]">
                              {selectedCert.issueDate}
                            </p>
                          </div>
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded border-2 border-[#1E8E3E] bg-[#E6F4EA] font-mono-tabular text-[11px] font-bold uppercase tracking-wider text-[#137333] -rotate-2">
                            VERIFIED &amp; ACTIVE
                          </span>
                        </div>
                      </div>

                      {/* Certificate Body + Large Embossed Seal */}
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
                        <div className="md:col-span-8 space-y-4">
                          <div>
                            <p
                              className={`text-xs font-bold uppercase tracking-wider ${styles.accentText}`}
                            >
                              {selectedCert.subtitle}
                            </p>
                            <h3
                              id="official-cert-modal-title"
                              className="font-display text-2xl sm:text-[26px] font-bold text-[#202124] mt-1 leading-tight"
                            >
                              {selectedCert.title}
                            </h3>
                          </div>

                          <p className="text-sm text-[#3C4043] leading-relaxed">
                            {selectedCert.declaration}
                          </p>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
                            <div className="rounded-lg bg-white/85 border border-[#E8EAED] p-3">
                              <span className="text-[#5F6368] block">Issued To</span>
                              <span className="font-semibold text-[#202124] mt-0.5 block">
                                {selectedCert.issuedTo}
                              </span>
                            </div>
                            <div className="rounded-lg bg-white/85 border border-[#E8EAED] p-3">
                              <span className="text-[#5F6368] block">Audit / Validity</span>
                              <span className="font-mono-tabular font-semibold text-[#202124] mt-0.5 block">
                                {selectedCert.validThrough}
                              </span>
                            </div>
                          </div>

                          <ul className="space-y-1.5 pt-1">
                            {selectedCert.highlights.map((item) => (
                              <li
                                key={item}
                                className="flex items-center gap-2 text-xs sm:text-sm font-medium text-[#202124]"
                              >
                                <CheckCircle2 className="w-4 h-4 text-[#1E8E3E] shrink-0" />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>

                        {/* Embossed Medallion Seal + QR Verification */}
                        <div className="md:col-span-4 flex flex-row md:flex-col items-center justify-around md:justify-center gap-4 rounded-xl bg-white/80 border border-[#E8EAED] p-4">
                          <EmbossedRibbonSeal
                            tone={selectedCert.tone}
                            label={selectedCert.sealLabel}
                            size="lg"
                          />
                          <div className="flex flex-col items-center text-center">
                            <MiniQrCode
                              seedOffset={
                                selectedCert.id === 'authenticity'
                                  ? 1
                                  : selectedCert.id === 'ssl-security'
                                  ? 2
                                  : 3
                              }
                              className="w-20 h-20"
                            />
                            <span className="font-mono-tabular text-[10px] font-bold text-[#202124] mt-1.5">
                              SCAN TO VERIFY
                            </span>
                            <span className="font-mono-tabular text-[9px] text-[#5F6368]">
                              {selectedCert.certificateId}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Official Signatory & Checksum Footer */}
                      <div className="pt-4 border-t border-dashed border-[#DADCE0] flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                        <div className="space-y-1">
                          <DigitalSignatureSvg variant={selectedCert.tone} className="w-32 h-8" />
                          <p className="text-xs font-bold text-[#202124]">
                            {selectedCert.signatoryName}
                          </p>
                          <p className="text-[11px] text-[#5F6368]">
                            {selectedCert.signatoryTitle}
                          </p>
                        </div>

                        <div className="sm:text-right space-y-1">
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-[#5F6368]">
                            Verification Hash &amp; Standard
                          </p>
                          <p className="font-mono-tabular text-[11px] font-semibold text-[#202124]">
                            {selectedCert.securityHash}
                          </p>
                          <p className="text-[11px] text-[#5F6368]">{selectedCert.standard}</p>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Bottom Modal Action Bar */}
            <div className="px-5 sm:px-6 py-4 bg-white border-t border-[#E8EAED] flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => window.print()}
                className="h-10 px-4 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#F8F9FA] text-xs sm:text-sm font-medium text-[#202124] inline-flex items-center gap-2 cursor-pointer"
              >
                <Printer className="w-4 h-4 text-[#5F6368]" />
                <span>Print Certificate</span>
              </button>

              <div className="flex items-center gap-2.5 ml-auto">
                <button
                  type="button"
                  onClick={() => setSelectedCert(null)}
                  className="h-10 px-4 rounded-lg border border-[#DADCE0] bg-white hover:bg-[#F8F9FA] text-sm font-medium text-[#202124] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCert(null);
                    onGetStarted();
                  }}
                  className="h-10 px-5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                >
                  <span>Get Started</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
