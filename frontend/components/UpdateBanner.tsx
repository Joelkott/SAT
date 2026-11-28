'use client';

import { useUpdateAvailable, reloadWithDisplay } from '@/lib/useUpdateAvailable';

// "New version" bar. On the laptop (withDisplay) one tap also reloads the
// display window, so the control page and the projector never run mismatched
// versions (e.g. split-screen or scroll sync silently not working).
export default function UpdateBanner({ withDisplay = false }: { withDisplay?: boolean }) {
  const available = useUpdateAvailable();
  if (!available) return null;
  return (
    <div role="status" className="flex items-center justify-center gap-3 px-3 py-1.5 bg-accent/15 border-b border-accent/30 text-sm text-ink">
      <span className="min-w-0 truncate">
        A new version is ready{withDisplay ? ' — reload here and on the display' : ''}.
      </span>
      <button
        type="button"
        onClick={() => (withDisplay ? reloadWithDisplay() : window.location.reload())}
        className="shrink-0 min-h-9 px-3 rounded-lg bg-accent-deep text-on-accent font-semibold cursor-pointer"
      >
        {withDisplay ? 'Reload both' : 'Reload'}
      </button>
    </div>
  );
}
