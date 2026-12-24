import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { DemoNotice } from '@/components/demo-notice';
import { HydrationMarker } from '@/components/hydration-marker';
import './globals.css';

export const metadata: Metadata = {
  title: 'Fixwell operations',
  description: 'Back-office app of the fictional Fixwell Home Services.',
  robots: 'noindex,nofollow',
  // An empty inline icon, so browsers do not request a missing /favicon.ico.
  icons: { icon: 'data:,' },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The CSP nonce is per request, so no page may be prerendered at build time.
  await connection();

  return (
    <html lang="en">
      <body className="flex min-h-dvh flex-col bg-slate-50 text-slate-900 antialiased">
        <DemoNotice />
        <div className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 has-data-wide:max-w-6xl sm:py-12">
          {children}
        </div>
        <footer className="border-t border-slate-200 px-4 py-6 text-center text-sm text-slate-600">
          Fixwell is a fictional company. This is a working demo lab by Andrei Hurjui; all data is
          made up.
        </footer>
        <HydrationMarker />
      </body>
    </html>
  );
}
