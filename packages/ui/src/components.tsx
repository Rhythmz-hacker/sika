import type { ReactNode, ButtonHTMLAttributes, HTMLAttributes } from 'react';
import { formatMinor } from '@sika/shared/money';
import type { CurrencyCode } from '@sika/shared/enums';

export function KenteStripe({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`h-1.5 w-full flex overflow-hidden ${className}`}
      style={{
        background:
          'repeating-linear-gradient(90deg, #0F3D2E 0px, #0F3D2E 24px, #E2A72E 24px, #E2A72E 38px, #B4442B 38px, #B4442B 50px, #23305C 50px, #23305C 64px)',
      }}
    />
  );
}

export function AdinkraDiamond({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="inline-block shrink-0"
    >
      <path
        d="M12 2L22 12L12 22L2 12L12 2Z"
        stroke="#E2A72E"
        strokeWidth="2"
        fill="#0F3D2E"
      />
      <path d="M12 7L17 12L12 17L7 12L12 7Z" fill="#E2A72E" />
    </svg>
  );
}

export function TestModeBanner({ livemode }: { livemode: boolean }) {
  if (livemode) return null;
  return (
    <div
      role="status"
      data-testid="test-mode-banner"
      className="w-full px-4 py-2.5 text-sm font-semibold flex items-center justify-center gap-2 border-b"
      style={{
        backgroundColor: '#E2A72E',
        color: '#14201B',
        borderColor: '#C58B1B',
      }}
    >
      <AdinkraDiamond size={16} />
      <span>TEST MODE — Sandbox data only. No real cedis move here.</span>
    </div>
  );
}

export function MoneyText({
  minor,
  currency = 'GHS',
  className = '',
}: {
  minor: string | number | bigint;
  currency?: CurrencyCode;
  className?: string;
}) {
  return <span className={className}>{formatMinor(minor, currency)}</span>;
}

export function SikaCard({
  children,
  className = '',
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      {...props}
      className={`rounded-2xl border p-5 shadow-sm ${className}`}
      style={{
        backgroundColor: '#FBF7F0',
        borderColor: '#DDD2BE',
        color: '#14201B',
        ...props.style,
      }}
    >
      {children}
    </div>
  );
}

export function SikaContainer({
  children,
  maxWidth = 'default',
  className = '',
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  children: ReactNode;
  maxWidth?: 'narrow' | 'default' | 'wide';
  className?: string;
}) {
  const widthClass =
    maxWidth === 'narrow'
      ? 'max-w-lg'
      : maxWidth === 'wide'
        ? 'max-w-7xl'
        : 'max-w-6xl';
  return (
    <div {...props} className={`w-full mx-auto px-4 sm:px-6 lg:px-8 ${widthClass} ${className}`}>
      {children}
    </div>
  );
}

export function SikaButton({
  children,
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger';
}) {
  const styles =
    variant === 'primary'
      ? { backgroundColor: '#0F3D2E', color: '#F3EBDD' }
      : variant === 'danger'
        ? { backgroundColor: '#B4442B', color: '#F3EBDD' }
        : { backgroundColor: '#E9DFCD', color: '#14201B', border: '1px solid #CBBCA2' };

  return (
    <button
      {...props}
      style={{ ...styles, ...props.style }}
      className={`min-h-[44px] min-w-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm transition-opacity disabled:opacity-50 cursor-pointer ${className}`}
    >
      {children}
    </button>
  );
}
