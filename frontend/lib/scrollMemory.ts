'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

/**
 * Per-song scroll memory.
 *
 * Lyric panes are plain `overflow-y-auto` boxes, so which section is on screen
 * (Verse 1 vs the Chorus) is nothing more than the box's scrollTop. Without help
 * that offset either leaks into the next song (same DOM node reused, then
 * clamped by the shorter song) or is wiped to 0 (node remounted), so coming
 * back to a song never lands where it was left.
 *
 * This hook remembers the offset of each scroll box against a caller-supplied
 * key (the song), restores it before the browser paints the new song, and
 * starts a never-seen song at the top.
 *
 * Positions are stored as a fraction of the scrollable range rather than as
 * pixels: zoom, line spacing and font changes all move the pixel offset of a
 * given line, but the fraction keeps pointing at roughly the same place. When
 * nothing has changed the fraction round-trips to the exact original pixel.
 */

// Layout effects keep the restore ahead of the paint so the wrong verse never
// flashes on the projector. useLayoutEffect warns during SSR, hence the swap.
export const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function read(key: string): number[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((n) => (typeof n === 'number' && n >= 0 && n <= 1 ? n : 0));
  } catch {
    return [];
  }
}

/** The pane's full scroll travel. One scale for everything — saved offsets,
 *  section jumps and the phone's scrubber — so switching between them never
 *  jumps. (A section jump's blank tail, when present, is part of it until the
 *  song changes.) */
function lyricsMax(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - el.clientHeight);
}

function write(key: string, ratios: number[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ratios.map((r) => Number(r.toFixed(4)))));
  } catch {}
}

export interface ScrollMemory {
  /** ref callback for scroll box `index` */
  paneRef: (index: number) => (el: HTMLElement | null) => void;
  /** onScroll handler for scroll box `index` */
  onPaneScroll: (index: number) => (e: { currentTarget: HTMLElement }) => void;
  /** re-apply the remembered offsets (e.g. after the layout changes) */
  restore: () => void;
  /** scroll box `index` by `px` (smooth). Returns false when that box isn't mounted
   *  or there is nothing to scroll. The resulting scroll events save the new
   *  position through onPaneScroll as usual. */
  scrollPane: (index: number, px: number) => boolean;
  /** scroll box `index` to `ratio` of the lyrics (0 = top, 1 = end), smoothly. */
  scrollPaneTo: (index: number, ratio: number) => boolean;
  /** scroll box `index` to `top` px, smoothly (section jumps; may use the tail). */
  scrollPaneToPx: (index: number, top: number) => boolean;
}

/**
 * @param storageKey full localStorage key for the current song, or undefined to
 *                   disable persistence (no song / no id).
 */
export function useScrollMemory(storageKey: string | undefined): ScrollMemory {
  const elements = useRef<Array<HTMLElement | null>>([]);
  const ratios = useRef<number[]>([]);
  // Per pane: a programmatic glide in progress (its destination is saved).
  const pending = useRef<Array<{ top: number; until: number } | null>>([]);
  // Per pane: the follow animation (one rAF loop that eases toward the latest
  // target; new targets retarget it instead of restarting a smooth scroll).
  const follow = useRef<Array<{ target: number; raf: number } | null>>([]);
  // A programmatic scrollTop (and the browser's own clamping when shorter
  // lyrics load) fires scroll events. Saving those would immediately overwrite
  // the position we are in the middle of restoring.
  const suppress = useRef(false);
  const appliedKey = useRef<string | undefined>(undefined);
  const refCbs = useRef(new Map<number, (el: HTMLElement | null) => void>());
  const scrollCbs = useRef(new Map<number, (e: { currentTarget: HTMLElement }) => void>());

  const frames = useRef<number[]>([]);
  const timer = useRef<number | null>(null);

  const cancelPending = useCallback(() => {
    frames.current.forEach(cancelAnimationFrame);
    frames.current = [];
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const apply = useCallback(() => {
    elements.current.forEach((el, i) => {
      if (!el) return;
      const max = lyricsMax(el);
      el.scrollTop = max > 0 ? Math.min(max, (ratios.current[i] || 0) * max) : 0;
    });
  }, []);

  // Callers invoke this from a layout effect, so the offsets land on the newly
  // committed scroll boxes before the browser paints. The follow-up frames are
  // only a safety net for content that settles late — correctness must not
  // depend on them (rAF is throttled while a window is hidden or idle).
  const restore = useCallback(() => {
    cancelPending();
    suppress.current = true;
    apply();
    frames.current.push(
      requestAnimationFrame(() => {
        apply();
        frames.current.push(
          requestAnimationFrame(() => { suppress.current = false; })
        );
      })
    );
    // Don't let a throttled rAF strand saving in the off position.
    timer.current = window.setTimeout(() => { suppress.current = false; }, 500);
  }, [apply, cancelPending]);

  useIsomorphicLayoutEffect(() => {
    if (appliedKey.current === storageKey) return;
    appliedKey.current = storageKey;
    ratios.current = storageKey ? read(storageKey) : [];
    restore();
  }, [storageKey, restore]);

  // Never leave saving switched off (or a follow animation running) behind us.
  useEffect(() => () => {
    cancelPending();
    suppress.current = false;
    follow.current.forEach((f) => f && cancelAnimationFrame(f.raf));
    follow.current = [];
  }, [cancelPending]);

  const paneRef = useCallback((index: number) => {
    let cb = refCbs.current.get(index);
    if (!cb) {
      cb = (el: HTMLElement | null) => {
        elements.current[index] = el;
      };
      refCbs.current.set(index, cb);
    }
    return cb;
  }, []);

  const onPaneScroll = useCallback((index: number) => {
    let cb = scrollCbs.current.get(index);
    if (!cb) {
      cb = (e: { currentTarget: HTMLElement }) => {
        if (suppress.current) return;
        const el = e.currentTarget;
        // During a programmatic glide the destination is already saved; don't
        // let the in-between positions overwrite it (a phone reading the
        // position mid-glide must get where the display is going).
        const pend = pending.current[index];
        if (pend) {
          if (Date.now() < pend.until && Math.abs(el.scrollTop - pend.top) > 2) return;
          pending.current[index] = null;
        }
        const max = lyricsMax(el);
        ratios.current[index] = max > 0 ? Math.min(1, el.scrollTop / max) : 0;
        // Written straight away (the payload is a few bytes) so the offset is
        // already on disk when the operator switches song mid-scroll, and is
        // always filed under the song that was actually on screen.
        const key = appliedKey.current;
        if (key) write(key, ratios.current);
      };
      scrollCbs.current.set(index, cb);
    }
    return cb;
  }, []);

  const scrollPane = useCallback((index: number, px: number) => {
    const el = elements.current[index];
    if (!el || el.scrollHeight <= el.clientHeight) return false;
    el.scrollBy({ top: px, behavior: 'smooth' });
    return true;
  }, []);

  // Glide to `top` and save the destination now (on the lyrics-only scale).
  const glideTo = useCallback((index: number, el: HTMLElement, top: number) => {
    const max = lyricsMax(el);
    ratios.current[index] = max > 0 ? Math.min(1, Math.max(0, top / max)) : 0;
    const key = appliedKey.current;
    if (key) write(key, ratios.current);
    pending.current[index] = { top: Math.round(top), until: Date.now() + 1500 };
    // Ease toward the target, 35% of the remaining distance per frame (a
    // section jump still glides ~250 ms; a scrubber drag trails by only a few
    // px — measured ~5 px vs ~25 px with restarted smooth-scrolls). Retargeting mid-glide keeps the motion going,
    // so a stream of scrubber updates reads as one smooth movement instead of
    // a series of restarted smooth-scrolls that keep falling behind.
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || document.visibilityState === 'hidden') {
      const f = follow.current[index];
      if (f) cancelAnimationFrame(f.raf);
      follow.current[index] = null;
      el.scrollTop = top;
      return;
    }
    const f = follow.current[index];
    if (f) { f.target = top; return; }
    const state = { target: top, raf: 0 };
    follow.current[index] = state;
    const step = () => {
      const cur = el.scrollTop;
      const d = state.target - cur;
      if (Math.abs(d) < 1 || !el.isConnected) {
        if (el.isConnected) el.scrollTop = state.target;
        follow.current[index] = null;
        return;
      }
      const move = d * 0.35;
      el.scrollTop = cur + (Math.abs(move) < 1 ? Math.sign(d) : move);
      // Clamped at the end of the range: nothing more to do.
      if (el.scrollTop === cur) { follow.current[index] = null; return; }
      state.raf = requestAnimationFrame(step);
    };
    state.raf = requestAnimationFrame(step);
  }, []);

  const scrollPaneTo = useCallback((index: number, ratio: number) => {
    const el = elements.current[index];
    if (!el) return false;
    const max = lyricsMax(el);
    if (max <= 0) return false;
    glideTo(index, el, Math.min(1, Math.max(0, ratio)) * max);
    return true;
  }, [glideTo]);

  const scrollPaneToPx = useCallback((index: number, top: number) => {
    const el = elements.current[index];
    if (!el) return false;
    const full = el.scrollHeight - el.clientHeight;
    if (full <= 0) return false;
    glideTo(index, el, Math.min(full, Math.max(0, top)));
    return true;
  }, [glideTo]);

  // Stable identity so callers can list it as an effect dependency.
  return useMemo(
    () => ({ paneRef, onPaneScroll, restore, scrollPane, scrollPaneTo, scrollPaneToPx }),
    [paneRef, onPaneScroll, restore, scrollPane, scrollPaneTo, scrollPaneToPx]
  );
}
