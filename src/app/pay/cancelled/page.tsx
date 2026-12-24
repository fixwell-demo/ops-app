import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Payment not completed · Fixwell operations',
  robots: 'noindex,nofollow',
};

// Where the payment page sends a customer. Anyone can open it, so it reads nothing and says
// nothing about any payment.
export default function PaymentCancelledPage() {
  return (
    <main>
      <h1 className="text-2xl font-bold tracking-tight">The payment was not completed.</h1>
      <p className="mt-3 text-slate-700">You can close this page.</p>
      <Link href="/" className="mt-4 inline-flex min-h-11 items-center font-semibold underline">
        Go to the home page
      </Link>
    </main>
  );
}
