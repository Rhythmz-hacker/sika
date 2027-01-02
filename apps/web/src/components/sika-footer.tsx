import Link from 'next/link';

export function SikaFooter() {
  return (
    <footer className="border-t py-6 px-4 sm:px-6 lg:px-8 text-xs" style={{ borderColor: '#DDD2BE', backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <div className="max-w-6xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="font-semibold">Akwaaba · Sika Ghana</p>
          <p className="opacity-75 mt-0.5">
            Payments are processed by licensed payment service providers. Sika does not store card numbers or CVV.
          </p>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-4 gap-y-2">
          <Link href="/privacy" className="underline min-h-[44px] inline-flex items-center">
            Privacy
          </Link>
          <Link href="/terms" className="underline min-h-[44px] inline-flex items-center">
            Terms
          </Link>
          <Link href="/refunds" className="underline min-h-[44px] inline-flex items-center">
            Refunds
          </Link>
          <Link href="/contact" className="underline min-h-[44px] inline-flex items-center">
            Contact
          </Link>
          <Link href="/about" className="underline min-h-[44px] inline-flex items-center">
            About
          </Link>
          <Link href="/status" className="underline min-h-[44px] inline-flex items-center">
            Status
          </Link>
        </nav>
      </div>
    </footer>
  );
}
