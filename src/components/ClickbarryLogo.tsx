import React, { useId } from 'react';

interface ClickbarryEmblemProps {
  className?: string;
}

/**
 * Exact vector recreation of the Clickbarry curved two-blade blue "C" emblem.
 */
export const ClickbarryEmblem: React.FC<ClickbarryEmblemProps> = ({
  className = 'w-8 h-8',
}) => {
  const uid = useId().replace(/:/g, '');
  const upperGradId = `cb_upper_${uid}`;
  const highlightGradId = `cb_high_${uid}`;
  const lowerGradId = `cb_lower_${uid}`;

  return (
    <svg
      viewBox="0 0 100 100"
      className={className}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={upperGradId} x1="16" y1="12" x2="72" y2="88" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E96FC" />
          <stop offset="52%" stopColor="#1A6BE0" />
          <stop offset="100%" stopColor="#0E44A8" />
        </linearGradient>
        <linearGradient id={highlightGradId} x1="22" y1="8" x2="78" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#35A7FF" />
          <stop offset="100%" stopColor="#1877E8" />
        </linearGradient>
        <linearGradient id={lowerGradId} x1="30" y1="48" x2="86" y2="86" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2692F5" />
          <stop offset="55%" stopColor="#1866D1" />
          <stop offset="100%" stopColor="#0E429E" />
        </linearGradient>
      </defs>

      {/* Outer Main Curved "C" Arc */}
      <path
        d="M 84.5 28.5
           C 76.2 16.5, 62.5 9.2, 46.8 9.2
           C 23.2 9.2, 5.5 27.6, 5.5 50.8
           C 5.5 70.6, 17.8 86.2, 34.8 91.2
           C 24.4 83.4, 20.6 70.6, 20.6 56.8
           C 20.6 38.6, 33.8 25.4, 49.8 25.4
           C 58.6 25.4, 64.4 29.8, 67.8 35.8
           L 84.5 28.5 Z"
        fill={`url(#${upperGradId})`}
      />

      {/* Top Bright Cyan-Blue Facet Accent */}
      <path
        d="M 84.5 28.5
           C 76.2 16.5, 62.5 9.2, 46.8 9.2
           C 32.8 9.2, 20.8 15.8, 13.4 26.2
           C 22.8 18.6, 34.4 15.4, 47.2 16.8
           C 57.2 17.8, 64.8 21.8, 70.2 26.8
           L 84.5 28.5 Z"
        fill={`url(#${highlightGradId})`}
        opacity="0.9"
      />

      {/* Lower Swooping Inner Blade separated by crisp white crescent slit */}
      <path
        d="M 27.2 46.2
           C 25.8 60.2, 35.4 70.8, 49.4 70.8
           C 57.6 70.8, 63.6 66.8, 67.8 61.2
           L 84.6 74.2
           C 75.8 85.4, 62.6 91.6, 47.8 91.6
           C 29.8 91.6, 18.4 77.6, 22.8 57.2
           C 24.0 52.2, 25.4 48.8, 27.2 46.2 Z"
        fill={`url(#${lowerGradId})`}
      />
    </svg>
  );
};

interface ClickbarryLogoProps {
  onClick?: () => void;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

export const ClickbarryLogo: React.FC<ClickbarryLogoProps> = ({
  onClick,
  size = 'md',
}) => {
  const iconSize =
    size === 'xs'
      ? 'w-5 h-5'
      : size === 'sm'
      ? 'w-7 h-7'
      : size === 'lg'
      ? 'w-10 h-10'
      : 'w-8 h-8';

  const textSize =
    size === 'xs'
      ? 'text-[15px]'
      : size === 'sm'
      ? 'text-[19px]'
      : size === 'lg'
      ? 'text-[26px]'
      : 'text-[22px]';

  const content = (
    <span className="inline-flex items-center gap-2 select-none">
      <ClickbarryEmblem className={`${iconSize} shrink-0`} />
      <span
        className={`font-display font-bold tracking-[-0.03em] text-[#18212F] ${textSize} whitespace-nowrap leading-none`}
      >
        clickbarry
      </span>
    </span>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1A73E8] rounded-lg cursor-pointer"
      >
        {content}
      </button>
    );
  }

  return content;
};
