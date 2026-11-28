'use client';

import { useCallback, useRef, useState, KeyboardEvent, PointerEvent } from 'react';
import { hapticTick } from '@/lib/haptics';

interface ScrollScrubberProps {
  /** 0 = top of the lyrics, 1 = the end. null = position not known yet. */
  value: number | null;
  disabled?: boolean;
  /** Called continuously while dragging (and on keyboard steps). */
  onScrub: (ratio: number) => void;
  /** Called once when a drag ends, with the final position. */
  onCommit?: (ratio: number) => void;
  className?: string;
}

const DETENTS = 20; // a light tick every 5% of travel
const THUMB_HALF_PX = 36; // half of the thumb's h-[4.5rem]; matches the 2.25rem in its `top`
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

// A tall vertical track: touch anywhere to jump, drag to slide through the
// song. Haptic detents make the travel feel like a notched wheel, with a
// firmer bump at the top and the end.
export default function ScrollScrubber({ value, disabled, onScrub, onCommit, className = '' }: ScrollScrubberProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const lastDetent = useRef<number | null>(null);
  const latest = useRef(0);

  const ratioAt = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    // Same travel as the thumb (inset by half its height) so it sits under the finger.
    const inset = THUMB_HALF_PX;
    return clamp01((clientY - r.top - inset) / Math.max(1, r.height - 2 * inset));
  };

  const feel = useCallback((ratio: number) => {
    const detent = Math.round(ratio * DETENTS);
    if (lastDetent.current === null) { lastDetent.current = detent; return; }
    if (detent === lastDetent.current) return;
    lastDetent.current = detent;
    hapticTick(detent === 0 || detent === DETENTS ? 'medium' : 'light');
  }, []);

  const move = useCallback((ratio: number) => {
    latest.current = ratio;
    feel(ratio);
    onScrub(ratio);
  }, [feel, onScrub]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    lastDetent.current = null;
    hapticTick('light'); // acknowledges the grab (and unlocks iOS haptics for the gesture)
    move(ratioAt(e.clientY));
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    move(ratioAt(e.clientY));
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
    onCommit?.(latest.current);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const cur = value ?? 0;
    const steps: Record<string, number> = { ArrowUp: -0.05, ArrowDown: 0.05, PageUp: -0.2, PageDown: 0.2 };
    let next: number | null = null;
    if (e.key in steps) next = clamp01(cur + steps[e.key]);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 1;
    if (next === null) return;
    e.preventDefault();
    lastDetent.current = Math.round(cur * DETENTS);
    move(next);
    onCommit?.(next);
  };

  const shown = value ?? 0;
  const pct = Math.round(shown * 100);

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label="Scroll the display"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : pct}
      aria-valuetext={value === null ? 'Position unknown' : pct === 0 ? 'Top' : pct === 100 ? 'End' : `${pct}%`}
      aria-disabled={disabled || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      className={`relative select-none rounded-3xl border-2 border-edge bg-surface-sunken focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${disabled ? 'opacity-40' : 'cursor-grab active:cursor-grabbing'} ${className}`}
      style={{ touchAction: 'none' }}
    >
      {/* Filled part: how far into the song the display is */}
      <div
        className={`absolute inset-x-0 top-0 rounded-3xl bg-accent/15 ${dragging ? '' : 'transition-[height] duration-200'}`}
        style={{ height: `${shown * 100}%` }}
      />
      {/* Detent marks */}
      <div className="absolute inset-y-4 left-1/2 -translate-x-1/2 w-px flex flex-col justify-between pointer-events-none">
        {Array.from({ length: 11 }, (_, i) => <span key={i} className={`block h-px bg-edge-strong ${i % 5 === 0 ? 'w-6 -ml-3' : 'w-3 -ml-1.5 opacity-60'}`} />)}
      </div>
      {/* Thumb */}
      <div
        className={`absolute left-2 right-2 h-[4.5rem] -translate-y-1/2 rounded-2xl flex flex-col items-center justify-center gap-1 text-base font-bold tabular-nums shadow pointer-events-none
          ${value === null ? 'bg-surface-raised text-ink-mute border border-edge' : 'bg-accent-deep text-on-accent'}
          ${dragging ? 'scale-105' : 'transition-[top,transform] duration-200'}`}
        style={{ top: `calc(2.25rem + ${shown} * (100% - 4.5rem))` }}
      >
        {/* Grip lines: reads as "drag me" */}
        <span className="flex flex-col gap-1" aria-hidden>
          <span className="block w-8 h-0.5 rounded-full bg-current opacity-60" />
          <span className="block w-8 h-0.5 rounded-full bg-current opacity-60" />
        </span>
        <span>{value === null ? '–' : `${pct}%`}</span>
      </div>
    </div>
  );
}
