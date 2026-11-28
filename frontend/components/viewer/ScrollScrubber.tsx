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
const THUMB_HALF_PX = 28; // half of the thumb's h-14; matches the 1.75rem in its `top`
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

// A tall vertical track: touch anywhere to jump, drag to slide through the
// song. Haptic detents make the travel feel like a notched wheel, with a
// firmer bump at the top and the end.
export default function ScrollScrubber({ value, disabled, onScrub, onCommit, className = '' }: ScrollScrubberProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const lastDetent = useRef<number | null>(null);
  const latest = useRef(0);
  // Grabbing the thumb itself: keep the finger's offset on it, so picking it
  // up never moves the display (continuity with a section jump, etc.).
  const grabOffset = useRef<number | null>(null);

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
    const at = ratioAt(e.clientY);
    const el = trackRef.current;
    const travel = el ? Math.max(1, el.getBoundingClientRect().height - 2 * THUMB_HALF_PX) : 1;
    if (value !== null && Math.abs(at - value) * travel <= THUMB_HALF_PX) {
      grabOffset.current = at - value; // on the thumb: hold position
      latest.current = value;
      lastDetent.current = Math.round(value * DETENTS);
      return;
    }
    grabOffset.current = null; // on the track: jump there
    move(at);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const at = ratioAt(e.clientY);
    move(clamp01(grabOffset.current === null ? at : at - grabOffset.current));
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
        className={`absolute inset-x-0 top-0 rounded-t-[22px] bg-accent/15 ${dragging ? '' : 'transition-[height] duration-200'}`}
        style={{ height: `${shown * 100}%` }}
      />
      {/* Tick lines every 10% across the width (bolder at start, middle, end) */}
      <div className="absolute inset-x-6 flex flex-col justify-between pointer-events-none" style={{ top: '1.75rem', bottom: '1.75rem' }} aria-hidden>
        {Array.from({ length: 11 }, (_, i) => (
          <span key={i} className={`block h-px w-full ${i % 5 === 0 ? 'bg-edge-strong' : 'bg-edge opacity-70'}`} />
        ))}
      </div>
      <span className="absolute left-4 top-2 text-[11px] font-semibold uppercase tracking-wider text-ink-mute pointer-events-none" aria-hidden>Start</span>
      <span className="absolute left-4 bottom-2 text-[11px] font-semibold uppercase tracking-wider text-ink-mute pointer-events-none" aria-hidden>End</span>
      {/* Thumb */}
      <div
        className={`absolute left-1/2 -translate-x-1/2 w-[min(70%,16rem)] h-14 -translate-y-1/2 rounded-2xl flex items-center justify-center gap-3 text-xl font-bold tabular-nums shadow-lg shadow-black/40 pointer-events-none
          ${value === null ? 'bg-surface-raised text-ink-mute border border-edge' : 'bg-accent-deep text-on-accent'}
          ${dragging ? 'scale-[1.04]' : 'transition-[top,transform] duration-200'}`}
        style={{ top: `calc(1.75rem + ${shown} * (100% - 3.5rem))` }}
      >
        {/* Grip lines: reads as "drag me" */}
        <span className="flex flex-col gap-1" aria-hidden>
          <span className="block w-6 h-0.5 rounded-full bg-current opacity-60" />
          <span className="block w-6 h-0.5 rounded-full bg-current opacity-60" />
          <span className="block w-6 h-0.5 rounded-full bg-current opacity-60" />
        </span>
        <span>{value === null ? '–' : `${pct}%`}</span>
      </div>
    </div>
  );
}
