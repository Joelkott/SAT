'use client';

import { useEffect, useState } from 'react';

const MY_BUILD = process.env.NEXT_PUBLIC_BUILD_ID || 'dev';
const CHECK_MS = 60_000;

/** True once a newer deployment than this page's own build is live. Checked
 *  every minute and whenever the page comes back into view. */
export function useUpdateAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (MY_BUILD === 'dev') return;
    let alive = true;
    const check = async () => {
      if (!alive || document.visibilityState !== 'visible') return;
      try {
        const r = await fetch(`/version?t=${Date.now()}`, { cache: 'no-store' });
        if (!r.ok) return;
        const { build } = await r.json();
        if (alive && build && build !== MY_BUILD) setAvailable(true);
      } catch {}
    };
    check();
    const id = setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => { alive = false; clearInterval(id); document.removeEventListener('visibilitychange', check); };
  }, []);
  return available;
}

/** Reload this page and the /display window on this computer (it restores its
 *  song, layout and position from storage, so nothing visible is lost). */
export function reloadWithDisplay() {
  try {
    const ch = new BroadcastChannel('lyrics-display');
    ch.postMessage({ type: 'reload' });
    ch.close();
  } catch {}
  setTimeout(() => window.location.reload(), 150);
}
