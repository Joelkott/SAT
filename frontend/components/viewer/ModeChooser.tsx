'use client';

import { BookOpenIcon, SmartphoneIcon } from '@/components/icons';

type Mode = 'viewer' | 'controller';

interface ModeChooserProps {
  onChoose: (m: Mode) => void;
  onFullPage: () => void;
}

// Shown on a phone after sign-in: drive the laptop, or read songs on the
// phone by itself. Switchable later from Settings.
export default function ModeChooser({ onChoose, onFullPage }: ModeChooserProps) {
  const card =
    'w-full flex items-start gap-4 text-left p-5 rounded-2xl bg-surface-raised border border-edge cursor-pointer active:bg-surface-hover hover:border-accent/50 transition-colors duration-150';
  return (
    <div className="min-h-[100dvh] flex flex-col justify-center px-5 py-10 max-w-md mx-auto">
      <h1 className="text-xl font-bold text-center">How are you using this phone?</h1>
      <p className="text-sm text-ink-mute text-center mt-1 mb-8">You can switch any time in Settings.</p>

      <div className="space-y-3">
        <button type="button" className={card} onClick={() => onChoose('controller')}>
          <span className="shrink-0 w-11 h-11 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center">
            <SmartphoneIcon className="w-5 h-5 text-accent-hover" />
          </span>
          <span className="min-w-0">
            <span className="block font-semibold text-ink">Remote control</span>
            <span className="block text-sm text-ink-mute mt-0.5">
              Drive the laptop from your phone — pair once with the code shown on the laptop.
            </span>
          </span>
        </button>

        <button type="button" className={card} onClick={() => onChoose('viewer')}>
          <span className="shrink-0 w-11 h-11 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center">
            <BookOpenIcon className="w-5 h-5 text-accent-hover" />
          </span>
          <span className="min-w-0">
            <span className="block font-semibold text-ink">Songbook</span>
            <span className="block text-sm text-ink-mute mt-0.5">
              Browse every song and read the lyrics on this phone. No pairing; nothing changes on the screens.
            </span>
          </span>
        </button>
      </div>

      <button
        type="button"
        onClick={onFullPage}
        className="mt-8 mx-auto min-h-11 px-4 text-sm text-ink-mute hover:text-ink underline underline-offset-4 cursor-pointer"
      >
        Use the full control page instead
      </button>
    </div>
  );
}
