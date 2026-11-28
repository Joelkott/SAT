'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { LyricBlocks, useLyricSpacing, INDIC_EXTRA } from '@/components/lyricsFormat';
import { useScrollMemory, useIsomorphicLayoutEffect } from '@/lib/scrollMemory';

interface SplitLyricsViewProps {
  lyrics: string;
  zoomLevel: number;
  language?: string;
  textAlign?: 'left' | 'center' | 'right';
  songId?: string;
  /** Remote scroll (phone controller); a new `seq` triggers one scroll. */
  scrollCommand?: ScrollCommand;
  /** Section to shade — first block of a lib/sections section, in one pane. */
  highlight?: { pane: number; block: number } | null;
  /** Phone split-screen request; a new `seq` adds a pane / removes the bottom one. */
  splitCommand?: { seq: number; action: 'add' | 'remove' };
}

/** Either a relative step (`dir` + `amount`, older phones) or an absolute
 *  target from the phone's scrubber (`to`, 0 = top … 1 = end). */
export interface ScrollCommand {
  seq: number;
  dir?: 1 | -1;
  amount?: 'step' | 'page';
  to?: number;
  /** Section jump: lyric block index (lib/sections) to bring near the top. */
  block?: number;
  /** Split-screen pane to act on (0 = top). */
  pane?: number;
}

/** Lines of the previous section left visible above a jumped-to section. */
const SECTION_CONTEXT_LINES = 2;

interface Pane {
  id: string;
  heightPercent: number;
}

const MIN_PANE_HEIGHT = 5; // Minimum 5% height per pane
const DEFAULT_PANES: Pane[] = [{ id: '1', heightPercent: 100 }];

// Per-song splitter memory: each song remembers the layout it last had.
function loadLayout(songId?: string): Pane[] {
  if (!songId || typeof window === 'undefined') return DEFAULT_PANES;
  try {
    const raw = localStorage.getItem(`split-layout:${songId}`);
    if (!raw) return DEFAULT_PANES;
    const heights = JSON.parse(raw) as number[];
    const valid =
      Array.isArray(heights) &&
      heights.length >= 1 &&
      heights.length <= 12 &&
      heights.every((h) => typeof h === 'number' && h > 0) &&
      Math.abs(heights.reduce((a, b) => a + b, 0) - 100) < 1;
    if (!valid) return DEFAULT_PANES;
    return heights.map((h, i) => ({ id: `${songId}-${i}`, heightPercent: h }));
  } catch {
    return DEFAULT_PANES;
  }
}

export default function SplitLyricsView({ lyrics, zoomLevel, language, textAlign = 'center', songId, scrollCommand, highlight = null, splitCommand }: SplitLyricsViewProps) {
  const [panes, setPanes] = useState<Pane[]>(() => loadLayout(songId));
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Blank space after each pane's lyrics, grown only by section jumps (below).
  const tailRefs = useRef<Array<HTMLDivElement | null>>([]);
  const resetTails = () => tailRefs.current.forEach((t) => { if (t) t.style.height = '0px'; });
  // Read by the remote-scroll effect (which only re-runs on new commands).
  const paneCountRef = useRef(1);
  paneCountRef.current = panes.length;
  const songKeyRef = useRef<string | undefined>(songId);

  // Per-song scroll memory: each song reopens on the section it was left on
  // (and a song opened for the first time starts at the top).
  const scrollMemory = useScrollMemory(songId ? `display-scroll:${songId}` : undefined);

  // Remote scroll (phone controller), aimed at one pane (0 = top) so a split
  // screen's panes are steered independently.
  // Seeded with the current seq so a remount never replays an old command.
  const lastScrollSeq = useRef(scrollCommand?.seq ?? 0);
  useEffect(() => {
    if (!scrollCommand || scrollCommand.seq === lastScrollSeq.current) return;
    lastScrollSeq.current = scrollCommand.seq;
    const p = Math.min(Math.max(0, scrollCommand.pane ?? 0), paneCountRef.current - 1);
    const paneEl = containerRef.current?.querySelector<HTMLElement>(`[data-pane-index="${p}"]`);
    const tail = tailRefs.current[p];
    if (typeof scrollCommand.block === 'number') {
      // Section jump: put the section SECTION_CONTEXT_LINES lines below the top
      // of the pane (not flush), so the audience keeps a little context.
      const blk = paneEl?.querySelector<HTMLElement>(`[data-block="${scrollCommand.block}"]`);
      if (!paneEl || !blk) return;
      const cs = getComputedStyle(blk);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.6 || 0;
      const offset = paneEl.scrollTop + blk.getBoundingClientRect().top - paneEl.getBoundingClientRect().top;
      // Split screen: each pane is short, so the section goes flush to the
      // pane's top; full screen keeps a little context above it.
      const contextLines = paneCountRef.current >= 2 ? 0 : SECTION_CONTEXT_LINES;
      const want = Math.max(0, offset - contextLines * lh);
      // The last sections can't reach the top when the lyrics run out: grow a
      // blank tail just enough that they can (like ProPresenter's empty end).
      let max = paneEl.scrollHeight - paneEl.clientHeight;
      if (tail && want > max) {
        tail.style.height = `${Math.ceil((parseFloat(tail.style.height) || 0) + want - max)}px`;
        max = paneEl.scrollHeight - paneEl.clientHeight;
      }
      if (max > 0) scrollMemory.scrollPaneToPx(p, want);
      return;
    }
    // The tail (if a jump added one) stays until the song changes: removing it
    // here would shift the scale under the scrubber and jump the text.
    if (typeof scrollCommand.to === 'number') {
      scrollMemory.scrollPaneTo(p, scrollCommand.to);
      return;
    }
    if (!scrollCommand.dir) return;
    const h = paneEl?.clientHeight ?? 0;
    const frac = scrollCommand.amount === 'page' ? 0.8 : 0.25;
    scrollMemory.scrollPane(p, scrollCommand.dir * frac * h);
  }, [scrollCommand, scrollMemory]);

  // Phone split-screen: add a pane, or remove the bottom one.
  const lastSplitSeq = useRef(splitCommand?.seq ?? 0);
  useEffect(() => {
    if (!splitCommand || splitCommand.seq === lastSplitSeq.current) return;
    lastSplitSeq.current = splitCommand.seq;
    if (splitCommand.action === 'add') addSplit();
    else removeSplit(panes.length - 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitCommand]);

  // Song changed: restore that song's saved layout, or reset to a single pane.
  // A layout effect so the swap happens in the same pre-paint commit as the new
  // lyrics — otherwise the incoming song flashes for a frame in the outgoing
  // song's pane layout.
  useIsomorphicLayoutEffect(() => {
    if (songKeyRef.current === songId) return;
    songKeyRef.current = songId;
    resetTails();
    setPanes(loadLayout(songId));
  }, [songId]);

  // Restoring the layout gives each pane a brand new DOM node (the pane keys are
  // song-scoped), so the remembered scroll offsets have to be re-applied against
  // the freshly committed nodes. Keyed on the pane ids rather than the pane
  // objects so dragging a splitter (heights only) doesn't yank the scroll.
  const paneIds = panes.map((p) => p.id).join('|');
  useIsomorphicLayoutEffect(() => {
    scrollMemory.restore();
  }, [paneIds, scrollMemory]);

  // Persist the current song's layout whenever the panes change.
  useEffect(() => {
    const key = songKeyRef.current;
    if (!key) return;
    try {
      localStorage.setItem(`split-layout:${key}`, JSON.stringify(panes.map((p) => p.heightPercent)));
    } catch {}
  }, [panes]);

  // Add a new split
  const addSplit = () => {
    const newPaneCount = panes.length + 1;
    const equalHeight = 100 / newPaneCount;
    const newPanes = panes.map(p => ({ ...p, heightPercent: equalHeight }));
    newPanes.push({ id: Date.now().toString(), heightPercent: equalHeight });
    setPanes(newPanes);
  };

  // Remove a split (can go down to 1 pane)
  // Keyboard: s adds a pane, ; removes the last one.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 's' || e.key === 'S') { e.preventDefault(); addSplit(); }
      if (e.key === ';') { e.preventDefault(); removeSplit(panes.length - 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panes.length]);

  const removeSplit = (index: number) => {
    if (panes.length <= 1) return;
    const removedHeight = panes[index].heightPercent;
    const remainingPanes = panes.filter((_, i) => i !== index);
    const distributeHeight = removedHeight / remainingPanes.length;
    setPanes(remainingPanes.map(p => ({ 
      ...p, 
      heightPercent: p.heightPercent + distributeHeight 
    })));
  };

  // Handle mouse dragging for splitter
  const handleMouseDown = useCallback((index: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    setDraggingIndex(index);
  }, []);

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (draggingIndex === null || !containerRef.current) return;

    const rect = containerRef.current.getBoundingClientRect();
    const mousePercent = ((e.clientY - rect.top) / rect.height) * 100;

    // Calculate cumulative heights up to the dragging splitter
    let cumulativeHeight = 0;
    for (let i = 0; i < draggingIndex; i++) {
      cumulativeHeight += panes[i].heightPercent;
    }

    // New height for the pane above the splitter
    const maxHeight = 100 - (panes.length - 1) * MIN_PANE_HEIGHT;
    const newTopHeight = Math.max(MIN_PANE_HEIGHT, Math.min(mousePercent - cumulativeHeight, maxHeight));
    const diff = newTopHeight - panes[draggingIndex].heightPercent;

    // Adjust the pane below
    const newBottomHeight = panes[draggingIndex + 1].heightPercent - diff;
    if (newBottomHeight < MIN_PANE_HEIGHT) return;

    setPanes(prev => prev.map((pane, i) => {
      if (i === draggingIndex) return { ...pane, heightPercent: newTopHeight };
      if (i === draggingIndex + 1) return { ...pane, heightPercent: newBottomHeight };
      return pane;
    }));
  }, [draggingIndex, panes]);

  const handleMouseUp = useCallback(() => {
    setDraggingIndex(null);
  }, []);

  useEffect(() => {
    if (draggingIndex !== null) {
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [draggingIndex, handleMouseMove, handleMouseUp]);

  // Touch support
  const handleTouchStart = useCallback((index: number) => (e: React.TouchEvent) => {
    e.preventDefault();
    setDraggingIndex(index);
  }, []);

  const handleTouchMove = useCallback((e: TouchEvent) => {
    if (draggingIndex === null || !containerRef.current) return;

    const touch = e.touches[0];
    const rect = containerRef.current.getBoundingClientRect();
    const touchPercent = ((touch.clientY - rect.top) / rect.height) * 100;

    let cumulativeHeight = 0;
    for (let i = 0; i < draggingIndex; i++) {
      cumulativeHeight += panes[i].heightPercent;
    }

    const maxHeight = 100 - (panes.length - 1) * MIN_PANE_HEIGHT;
    const newTopHeight = Math.max(MIN_PANE_HEIGHT, Math.min(touchPercent - cumulativeHeight, maxHeight));
    const diff = newTopHeight - panes[draggingIndex].heightPercent;
    const newBottomHeight = panes[draggingIndex + 1].heightPercent - diff;
    if (newBottomHeight < MIN_PANE_HEIGHT) return;

    setPanes(prev => prev.map((pane, i) => {
      if (i === draggingIndex) return { ...pane, heightPercent: newTopHeight };
      if (i === draggingIndex + 1) return { ...pane, heightPercent: newBottomHeight };
      return pane;
    }));
  }, [draggingIndex, panes]);

  useEffect(() => {
    if (draggingIndex !== null) {
      window.addEventListener('touchmove', handleTouchMove);
      window.addEventListener('touchend', handleMouseUp);
      return () => {
        window.removeEventListener('touchmove', handleTouchMove);
        window.removeEventListener('touchend', handleMouseUp);
      };
    }
  }, [draggingIndex, handleTouchMove, handleMouseUp]);

  const spacing = useLyricSpacing();
  const indic = ['malayalam', 'hindi', 'tamil', 'telugu', 'kannada'].includes((language || '').toLowerCase());
  const renderLyrics = (paneIndex: number) => (
    // Responsive base font size lives on the wrapper; zoom is applied as an em
    // multiplier on the <pre> so larger text re-wraps within the frame width
    // instead of overflowing (which a CSS transform: scale would cause).
    <div className="w-full text-lg sm:text-xl md:text-2xl lg:text-3xl xl:text-4xl 2xl:text-5xl">
      <pre
        className={`whitespace-pre-wrap break-words w-full ${textAlign === 'left' ? 'text-left' : textAlign === 'right' ? 'text-right' : 'text-center'} text-white ${indic ? 'script-indic' : ''}`}
        style={{ fontSize: `${zoomLevel}em` }}
      >
        <LyricBlocks
          text={lyrics}
          lineHeight={indic ? spacing.line + INDIC_EXTRA : spacing.line}
          paragraphSpacing={spacing.paragraph}
          highlightBlock={highlight && highlight.pane === paneIndex ? highlight.block : null}
        />
      </pre>
    </div>
  );

  return (
    <div ref={containerRef} className="h-full w-full flex flex-col relative">
      {/* Add/Remove Split Controls */}
      <div className="absolute top-4 left-4 z-50 flex items-center gap-2">
        <button
          onClick={addSplit}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium 
                     bg-white/10 hover:bg-white/20 text-white backdrop-blur-sm
                     border border-white/20 transition-all duration-200"
          title="Add split"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Add
        </button>
        
        {panes.length > 1 && (
          <button
            onClick={() => removeSplit(panes.length - 1)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium 
                       bg-white/10 hover:bg-red-500/30 text-white hover:text-red-300 backdrop-blur-sm
                       border border-white/20 hover:border-red-500/50 transition-all duration-200"
            title="Remove last split"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
            </svg>
            Remove
          </button>
        )}

        <span className="text-xs text-white/50 ml-1">
          {panes.length} {panes.length === 1 ? 'pane' : 'panes'}
        </span>
      </div>

      {panes.map((pane, index) => (
        <div key={pane.id} className="contents">
          {/* Pane */}
          <div
            ref={scrollMemory.paneRef(index)}
            data-pane-index={index}
            onScroll={scrollMemory.onPaneScroll(index)}
            className="overflow-y-auto overflow-x-hidden relative group/pane"
            style={{ height: `${pane.heightPercent}%` }}
          >
            <div className="p-4 sm:p-6 md:p-8 lg:p-12">
              {renderLyrics(index)}
            </div>
            <div ref={(el) => { tailRefs.current[index] = el; }} data-jump-tail aria-hidden style={{ height: 0 }} />
            
            {/* Individual pane remove button (shows on hover, only if more than 1 pane) */}
            {panes.length > 1 && (
              <button
                onClick={() => removeSplit(index)}
                className="absolute top-2 right-2 w-6 h-6 rounded-full 
                           bg-red-500/0 hover:bg-red-500/30 text-red-400/0 hover:text-red-400
                           flex items-center justify-center transition-all duration-200
                           opacity-0 group-hover/pane:opacity-100"
                title="Remove this pane"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>

          {/* Splitter (between panes, not after last) */}
          {index < panes.length - 1 && (
            <div
              className="relative flex-shrink-0 cursor-row-resize group h-[3px] mx-4"
              onMouseDown={handleMouseDown(index)}
              onTouchStart={handleTouchStart(index)}
            >
              {/* Sleek gradient line */}
              <div 
                className={`
                  absolute inset-0 rounded-full overflow-hidden
                  ${draggingIndex === index 
                    ? 'bg-gradient-to-r from-transparent via-amber-400 to-transparent' 
                    : 'bg-gradient-to-r from-transparent via-white/20 to-transparent group-hover:via-amber-400/60'
                  }
                  transition-all duration-200
                `}
              />
              
              {/* Center handle indicator */}
              <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 
                              flex items-center justify-center pointer-events-none">
                <div 
                  className={`
                    w-12 h-5 rounded-full flex items-center justify-center gap-0.5
                    ${draggingIndex === index 
                      ? 'bg-amber-400/30' 
                      : 'bg-white/5 group-hover:bg-amber-400/20'
                    }
                    transition-all duration-200 backdrop-blur-sm
                  `}
                >
                  <div className={`w-4 h-0.5 rounded-full ${draggingIndex === index ? 'bg-amber-400' : 'bg-white/40 group-hover:bg-amber-400/80'} transition-colors`} />
                  <div className={`w-4 h-0.5 rounded-full ${draggingIndex === index ? 'bg-amber-400' : 'bg-white/40 group-hover:bg-amber-400/80'} transition-colors`} />
                </div>
              </div>

              {/* Invisible larger hit area */}
              <div className="absolute -inset-y-2 inset-x-0" />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
