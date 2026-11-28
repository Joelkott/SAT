'use client';

// Phone = touch-first AND a small short side, so tablets and touch laptops
// keep the full control page.
export function isPhone(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return coarse && Math.min(window.screen.width, window.screen.height) < 600;
}

// Set for the tab when someone on a phone picks the full control page, so
// "/" stops sending them to the phone view.
export const FULL_PAGE_KEY = 'sat-full-page';
// The phone view's chosen mode; cleared on every sign-in so the choice is
// offered again.
export const VIEWER_MODE_KEY = 'sat-viewer-mode';
