import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, Fraunces, Inter } from 'next/font/google';
import './globals.css';

const bricolage = Bricolage_Grotesque({
  subsets: ['latin'],
  variable: '--font-bricolage',
  display: 'swap',
});

const fraunces = Fraunces({
  subsets: ['latin'],
  style: ['italic'],
  variable: '--font-fraunces',
  display: 'swap',
});

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const siteUrl =
  process.env.NEXT_PUBLIC_APP_URL ??
  process.env.NEXT_PUBLIC_SITE_URL ??
  'http://localhost:3000';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: 'Sika — Get Paid the Way Ghana Pays',
    template: '%s | Sika Ghana',
  },
  description:
    'Accept MTN MoMo, Telecel Cash, AT Money, and Visa/Mastercard across Ghana with instant name lookup and a balanced double-entry ledger.',
  openGraph: {
    title: 'Sika — Get Paid the Way Ghana Pays',
    description:
      'Mobile Money first payment aggregation for Ghana. Instant sandbox keys, verified payouts, and balanced double-entry accounting.',
    type: 'website',
    locale: 'en_GH',
    siteName: 'Sika',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${bricolage.variable} ${fraunces.variable} ${inter.variable}`}>
      <body className="min-h-[100dvh] antialiased">{children}</body>
    </html>
  );
}
