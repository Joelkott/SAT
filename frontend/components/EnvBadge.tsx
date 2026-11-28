'use client';

import { usePathname } from 'next/navigation';

// Set NEXT_PUBLIC_APP_ENV=uat on the Vercel `uat` branch so nobody mistakes the
// beta site for the live one. Hidden on capture pages so output stays clean.
const ENV = process.env.NEXT_PUBLIC_APP_ENV;

export default function EnvBadge() {
  const path = usePathname() || '';
  if (!ENV || ENV === 'production') return null;
  if (path.startsWith('/display') || path.startsWith('/output')) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed bottom-2 left-2 z-[9999] rounded-full bg-amber-500 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-black shadow"
    >
      {ENV}
    </div>
  );
}
