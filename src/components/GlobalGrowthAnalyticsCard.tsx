import React, { useState } from 'react';
import { Globe, Users, ShieldCheck } from 'lucide-react';

interface GrowthPoint {
  year: string;
  customersLabel: string;
  valueMillions: number;
  countries: string;
  note: string;
}

const GROWTH_DATA: GrowthPoint[] = [
  {
    year: '2021',
    customersLabel: '4.2M',
    valueMillions: 4.2,
    countries: '28 countries',
    note: 'India & APAC Launch',
  },
  {
    year: '2022',
    customersLabel: '11.8M',
    valueMillions: 11.8,
    countries: '54 countries',
    note: 'US & UK Buyer Expansion',
  },
  {
    year: '2023',
    customersLabel: '21.5M',
    valueMillions: 21.5,
    countries: '86 countries',
    note: 'EU Commerce Integration',
  },
  {
    year: '2024',
    customersLabel: '32.6M',
    valueMillions: 32.6,
    countries: '112 countries',
    note: 'Automated Fraud Screening',
  },
  {
    year: '2025',
    customersLabel: '42.9M',
    valueMillions: 42.9,
    countries: '129 countries',
    note: 'Verified Seller Network Scale',
  },
  {
    year: '2026',
    customersLabel: '50M+',
    valueMillions: 50.4,
    countries: '140+ countries',
    note: 'Active Global Buyer Peak',
  },
];

// Chart SVG coordinate space
const SVG_W = 680;
const SVG_H = 240;
const PAD_L = 46;
const PAD_R = 24;
const PAD_T = 24;
const PAD_B = 34;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;
const Y_MAX = 55;

function getPointCoords(index: number, valueMillions: number) {
  const x = PAD_L + (index / (GROWTH_DATA.length - 1)) * PLOT_W;
  const y = PAD_T + PLOT_H - (valueMillions / Y_MAX) * PLOT_H;
  return { x, y };
}

function buildSmoothPath(coords: Array<{ x: number; y: number }>) {
  if (coords.length === 0) return '';
  let d = `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const cx1 = p0.x + (p1.x - p0.x) * 0.45;
    const cy1 = p0.y;
    const cx2 = p0.x + (p1.x - p0.x) * 0.55;
    const cy2 = p1.y;
    d += ` C ${cx1.toFixed(2)} ${cy1.toFixed(2)}, ${cx2.toFixed(2)} ${cy2.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }
  return d;
}

export const GlobalGrowthAnalyticsCard: React.FC = () => {
  const [activeIndex, setActiveIndex] = useState<number>(GROWTH_DATA.length - 1);

  const coords = GROWTH_DATA.map((pt, idx) => getPointCoords(idx, pt.valueMillions));
  const linePath = buildSmoothPath(coords);
  const firstPt = coords[0];
  const lastPt = coords[coords.length - 1];
  const baselineY = PAD_T + PLOT_H;
  const areaPath = `${linePath} L ${lastPt.x.toFixed(2)} ${baselineY.toFixed(2)} L ${firstPt.x.toFixed(2)} ${baselineY.toFixed(2)} Z`;

  const activePoint = GROWTH_DATA[activeIndex];
  const activeCoord = coords[activeIndex];

  const yTicks = [
    { val: 0, label: '0M' },
    { val: 15, label: '15M' },
    { val: 30, label: '30M' },
    { val: 50, label: '50M+' },
  ];

  // Position tooltip smoothly inside SVG bounds
  const tooltipWidth = 176;
  const tooltipX = Math.min(
    Math.max(activeCoord.x - tooltipWidth / 2, PAD_L),
    SVG_W - PAD_R - tooltipWidth
  );
  const tooltipY = Math.max(8, activeCoord.y - 68);

  return (
    <section className="py-16 px-4 sm:px-6 bg-[#F8F9FA] border-b border-[#E8EAED]">
      <div className="max-w-6xl mx-auto">
        <div className="rounded-2xl bg-white border border-[#DADCE0] p-6 sm:p-8 space-y-8">
          {/* Card Header */}
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#E8EAED] pb-6">
            <div className="max-w-3xl space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#1A73E8]">
                GLOBAL REACH &amp; BUYER NETWORK
              </p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#202124] tracking-tight">
                50M+ Active Customers Worldwide Buying Through Clickbarry
              </h2>
              <p className="text-sm sm:text-base text-[#5F6368] leading-relaxed">
                Your affiliate links get instant exposure to over 50 million verified active buyers across India, US, UK, Europe, and global markets.
              </p>
            </div>

            <div className="shrink-0 flex items-center gap-2 text-xs text-[#5F6368] bg-[#F8F9FA] border border-[#E8EAED] rounded-lg px-3.5 py-2">
              <Globe className="w-4 h-4 text-[#1A73E8] shrink-0" />
              <span>Hover or tap chart milestones to inspect buyer growth</span>
            </div>
          </div>

          {/* Chart + 3 Metrics Layout */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Interactive Growth Chart */}
            <div className="lg:col-span-8 rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-4 sm:p-5 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-3 mb-2">
                <div>
                  <p className="text-xs font-semibold text-[#202124]">
                    Global Verified Customer Growth (2021 – 2026)
                  </p>
                  <p className="text-[11px] text-[#5F6368]">
                    Selected: <span className="font-semibold text-[#1A73E8]">{activePoint.year}</span> ·{' '}
                    <span className="font-mono-tabular font-semibold text-[#202124]">
                      {activePoint.customersLabel} Active Customers
                    </span>{' '}
                    · {activePoint.countries}
                  </p>
                </div>
                <span className="font-mono-tabular text-xs font-semibold text-[#1E8E3E] bg-[#E6F4EA] border border-[#CEEAD6] px-2.5 py-1 rounded-md shrink-0">
                  50M+ Reach
                </span>
              </div>

              <div className="w-full overflow-hidden">
                <svg
                  viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                  className="w-full h-auto select-none"
                  role="img"
                  aria-label="Line and area chart showing global active customers growing from 4.2 million in 2021 to over 50 million in 2026"
                >
                  <defs>
                    <linearGradient id="cbBuyerGrowthFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#1A73E8" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#1A73E8" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  {/* Horizontal Gridlines & Y Labels */}
                  {yTicks.map((tick) => {
                    const y = PAD_T + PLOT_H - (tick.val / Y_MAX) * PLOT_H;
                    return (
                      <g key={tick.label}>
                        <line
                          x1={PAD_L}
                          y1={y}
                          x2={SVG_W - PAD_R}
                          y2={y}
                          stroke="#E8EAED"
                          strokeWidth="1"
                          strokeDasharray={tick.val === 0 ? undefined : '4 4'}
                        />
                        <text
                          x={PAD_L - 8}
                          y={y + 4}
                          textAnchor="end"
                          className="fill-[#5F6368] text-[11px]"
                          style={{ fontFamily: 'JetBrains Mono, monospace' }}
                        >
                          {tick.label}
                        </text>
                      </g>
                    );
                  })}

                  {/* Gradient Area & Smooth Curve */}
                  <path d={areaPath} fill="url(#cbBuyerGrowthFill)" />
                  <path
                    d={linePath}
                    fill="none"
                    stroke="#1A73E8"
                    strokeWidth="2.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />

                  {/* Active Vertical Hairline */}
                  <line
                    x1={activeCoord.x}
                    y1={PAD_T}
                    x2={activeCoord.x}
                    y2={baselineY}
                    stroke="#1A73E8"
                    strokeOpacity="0.28"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />

                  {/* X-Axis Labels + Interactive Point Nodes */}
                  {GROWTH_DATA.map((pt, idx) => {
                    const { x, y } = coords[idx];
                    const isSelected = idx === activeIndex;
                    return (
                      <g
                        key={pt.year}
                        className="cursor-pointer"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onFocus={() => setActiveIndex(idx)}
                        onClick={() => setActiveIndex(idx)}
                        tabIndex={0}
                        role="button"
                        aria-label={`${pt.year}: ${pt.customersLabel} active customers across ${pt.countries}`}
                      >
                        {/* Invisible larger hit target */}
                        <rect
                          x={x - 30}
                          y={PAD_T}
                          width={60}
                          height={PLOT_H + PAD_B}
                          fill="transparent"
                        />

                        {isSelected && (
                          <circle cx={x} cy={y} r={9} fill="#1A73E8" fillOpacity="0.14" />
                        )}
                        <circle
                          cx={x}
                          cy={y}
                          r={isSelected ? 5.5 : 4}
                          fill={isSelected ? '#1A73E8' : '#FFFFFF'}
                          stroke="#1A73E8"
                          strokeWidth={isSelected ? 2.5 : 2}
                        />
                        <text
                          x={x}
                          y={SVG_H - 10}
                          textAnchor="middle"
                          className={`text-[11px] ${
                            isSelected ? 'fill-[#1A73E8] font-semibold' : 'fill-[#5F6368]'
                          }`}
                          style={{ fontFamily: 'JetBrains Mono, monospace' }}
                        >
                          {pt.year}
                        </text>
                      </g>
                    );
                  })}

                  {/* Clean Floating Tooltip */}
                  <g transform={`translate(${tooltipX}, ${tooltipY})`} className="pointer-events-none">
                    <rect
                      width={tooltipWidth}
                      height={52}
                      rx={8}
                      fill="#202124"
                      fillOpacity="0.96"
                    />
                    <text
                      x={12}
                      y={20}
                      className="fill-white text-[12px] font-semibold"
                      style={{ fontFamily: 'JetBrains Mono, monospace' }}
                    >
                      {activePoint.year} · {activePoint.customersLabel} Buyers
                    </text>
                    <text
                      x={12}
                      y={38}
                      className="fill-[#BDC1C6] text-[11px]"
                      style={{ fontFamily: 'DM Sans, sans-serif' }}
                    >
                      {activePoint.countries} · {activePoint.note}
                    </text>
                  </g>
                </svg>
              </div>
            </div>

            {/* 3 Clean Metric Boxes */}
            <div className="lg:col-span-4 flex flex-col justify-between gap-3.5">
              <div className="flex-1 rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-5 flex items-center justify-between gap-4">
                <div>
                  <p className="font-mono-tabular text-3xl font-bold text-[#1A73E8]">50M+</p>
                  <p className="text-sm font-semibold text-[#202124] mt-1">
                    Active Global Customers
                  </p>
                  <p className="text-xs text-[#5F6368] mt-0.5">
                    India, US, UK, Europe &amp; APAC
                  </p>
                </div>
                <div className="w-10 h-10 rounded-lg bg-[#E8F0FE] text-[#1A73E8] flex items-center justify-center shrink-0">
                  <Users className="w-5 h-5" />
                </div>
              </div>

              <div className="flex-1 rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-5 flex items-center justify-between gap-4">
                <div>
                  <p className="font-mono-tabular text-3xl font-bold text-[#202124]">140+</p>
                  <p className="text-sm font-semibold text-[#202124] mt-1">
                    Countries Reached
                  </p>
                  <p className="text-xs text-[#5F6368] mt-0.5">
                    Geo-routed affiliate distribution
                  </p>
                </div>
                <div className="w-10 h-10 rounded-lg bg-white border border-[#DADCE0] text-[#202124] flex items-center justify-center shrink-0">
                  <Globe className="w-5 h-5" />
                </div>
              </div>

              <div className="flex-1 rounded-xl bg-[#F8F9FA] border border-[#E8EAED] p-5 flex items-center justify-between gap-4">
                <div>
                  <p className="font-mono-tabular text-3xl font-bold text-[#1E8E3E]">99.9%</p>
                  <p className="text-sm font-semibold text-[#202124] mt-1">
                    Verified Buyer Traffic
                  </p>
                  <p className="text-xs text-[#5F6368] mt-0.5">
                    Bot-filtered &amp; quality-screened clicks
                  </p>
                </div>
                <div className="w-10 h-10 rounded-lg bg-[#E6F4EA] text-[#1E8E3E] flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
