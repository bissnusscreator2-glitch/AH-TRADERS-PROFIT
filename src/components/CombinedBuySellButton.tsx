import React from 'react';

interface CombinedBuySellButtonProps {
  open: boolean;
  onClick: () => void;
  size?: 'toolbar' | 'sm' | 'md';
  className?: string;
}

/**
 * Single circular combined BUY (left green) / SELL (right red) icon button.
 * Icon-only: contains zero text labels. Never executes an order on tap —
 * strictly toggles the trading execution sheet.
 */
export default function CombinedBuySellButton({
  open,
  onClick,
  size = 'md',
  className = '',
}: CombinedBuySellButtonProps) {
  const dimClass =
    size === 'toolbar' ? 'w-8 h-8' : size === 'sm' ? 'w-8 h-8' : 'w-12 h-12';

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Open order execution panel"
      aria-expanded={open}
      title="Trade"
      className={`relative rounded-full overflow-hidden shrink-0 cursor-pointer transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
        size === 'toolbar' ? '' : 'shadow-lg'
      } ${
        open ? 'ring-2 ring-[#D4AF37] ring-offset-1 ring-offset-[#0D0D0D]' : 'ring-1 ring-[#302719]'
      } ${dimClass} ${className}`}
    >
      <svg
        viewBox="0 0 48 48"
        width="100%"
        height="100%"
        aria-hidden="true"
        className="block w-full h-full"
      >
        {/* Left half: Green (BUY) */}
        <path d="M24 0 A24 24 0 0 0 24 48 L24 0 Z" fill="#00C484" />
        {/* Right half: Red (SELL) */}
        <path d="M24 0 A24 24 0 0 1 24 48 L24 0 Z" fill="#F04452" />
        {/* Clear vertical dividing line */}
        <line x1="24" y1="0" x2="24" y2="48" stroke="#0B0B0B" strokeWidth="2.2" />
        {/* White upward arrow (left/BUY side) */}
        <path
          d="M13 31 V17 M13 17 L8.5 22 M13 17 L17.5 22"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* White downward arrow (right/SELL side) */}
        <path
          d="M35 17 V31 M35 31 L30.5 26 M35 31 L39.5 26"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}
