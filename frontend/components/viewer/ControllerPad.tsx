'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { queueApi, songsApi, QueueItem, Song, searchErrorMessage } from '@/lib/api';
import {
  remoteApi,
  songPingApi,
  newCommandId,
  errorCode,
  httpStatus,
  RemoteCapabilities,
  RemoteCommandType,
  LiveBible,
} from '@/lib/remote';
import { BellIcon } from '@/components/icons';
import ScrollScrubber from '@/components/viewer/ScrollScrubber';
import SortableQueue from '@/components/viewer/SortableQueue';
import { parseSections, Section } from '@/lib/sections';
import { hapticTick } from '@/lib/haptics';
import { useKeyboard } from '@/lib/useKeyboard';

interface ControllerPadProps {
  token: string;
  capabilities: RemoteCapabilities;
  disabled: boolean;
  liveTitle?: string;
  liveSongId?: string;
  queueVersion?: number;
  onUnpaired: () => void;
  /** Songs | Bible — chosen in the top bar (ControllerMode). */
  tab: RemoteTab;
  /** Scripture on screen now, and the passages before it (newest first). */
  liveBible?: LiveBible | null;
  bibleHistory?: LiveBible[] | null;
}

export type RemoteTab = 'songs' | 'bible';
type Tab = RemoteTab;

interface Feedback {
  ok: boolean | null; // null = not confirmed
  text: string;
}

const FEEDBACK_MS = 3000;
const MAX_RESULTS = 20;
const STEP_SEND_KEY = 'sat-remote-step-send';
const SCROLL_MAX_IN_FLIGHT = 3;
const SCROLL_MODE_KEY = 'sat-remote-scroll-mode';
type ScrollMode = 'scroll' | 'sections';

function paneLabel(i: number, n: number): string {
  if (n === 2) return i === 0 ? 'Top pane' : 'Bottom pane';
  if (n === 3) return ['Top', 'Middle', 'Bottom'][i];
  return `Pane ${i + 1}`;
}

function timeAgo(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return `${h} h ago`;
}

// Colour-codes section buttons by kind, like ProPresenter groups.
function sectionTone(short: string): string {
  if (short.startsWith('Pre')) return 'border-l-sky-400';
  if (short.startsWith('Ch')) return 'border-l-amber-400';
  if (short.startsWith('Br')) return 'border-l-violet-400';
  if (/^V\d*$/.test(short)) return 'border-l-edge-strong';
  return 'border-l-emerald-400';
}

const btnSmallGrid =
  'min-h-12 rounded-xl border border-edge bg-surface-raised text-ink text-sm font-semibold cursor-pointer active:bg-surface-hover disabled:opacity-40 disabled:cursor-default';
const btnZoomSmall =
  'min-h-10 rounded-lg border border-edge bg-surface-raised text-ink-dim text-sm font-medium cursor-pointer active:bg-surface-hover disabled:opacity-40 disabled:cursor-default';
const SCRUB_MIN_PX = 160; // below this the page scrolls instead (tiny screens)
// Prev / Next song: a small label over the song it goes to, one line with
// "…" (≈20 characters), so the fixed bar keeps a steady height.
const btnStep =
  'flex-1 min-w-0 min-h-16 px-3 py-1.5 rounded-2xl border border-edge-strong bg-surface-raised text-ink text-left cursor-pointer active:bg-surface-hover disabled:opacity-40 disabled:cursor-default';
const btnPrimary =
  'flex-1 min-h-16 rounded-2xl border border-edge-strong bg-surface-raised text-ink text-xl font-bold cursor-pointer active:bg-surface-hover disabled:opacity-40 disabled:cursor-default';
const btnDanger =
  'min-h-12 px-4 rounded-xl border border-danger/60 bg-danger/15 text-danger font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-default';
const rowBtn =
  'min-h-12 px-3 text-sm font-medium cursor-pointer disabled:opacity-40 disabled:cursor-default';

// Controls only — no lyrics. Next/Prev and the display buttons are the
// primary actions; the song list lives in a sheet. Every tap submits one
// command (one id per tap, never auto-retried) and shows the acked result.
export default function ControllerPad({
  token,
  capabilities,
  disabled,
  liveTitle,
  liveSongId,
  queueVersion,
  onUnpaired,
  tab,
  liveBible = null,
  bibleHistory = null,
}: ControllerPadProps) {
  const showBible = capabilities.display || capabilities.wall;
  const [pending, setPending] = useState<Record<string, number>>({});
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Song list sheet
  const [showSongs, setShowSongs] = useState(false);
  const [songTab, setSongTab] = useState<'queue' | 'search'>('queue');
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [queueError, setQueueError] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Song[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  // Tapping a song title asks before notifying the other teams.
  const [confirmSong, setConfirmSong] = useState<{ id: string; title: string } | null>(null);
  const [notifying, setNotifying] = useState(false);
  // Clear blanks the live display, so it asks first.
  const [confirmClear, setConfirmClear] = useState(false);

  // Bible
  const [reference, setReference] = useState('');
  const referenceInputRef = useRef<HTMLInputElement>(null);
  // On-screen keyboard: sheets sit above it, the Prev/Next bar steps aside.
  const kb = useKeyboard();
  // Re-render every 30s so "2 min ago" stays true.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  const [stepSend, setStepSend] = useState(true);

  useEffect(() => {
    setStepSend(localStorage.getItem(STEP_SEND_KEY) !== '0');
  }, []);

  useEffect(() => () => { if (feedbackTimer.current) clearTimeout(feedbackTimer.current); }, []);


  const toggleStepSend = () => {
    setStepSend((v) => {
      const next = !v;
      localStorage.setItem(STEP_SEND_KEY, next ? '1' : '0');
      return next;
    });
  };

  const showFeedback = useCallback((fb: Feedback) => {
    setFeedback(fb);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setFeedback(null), FEEDBACK_MS);
  }, []);

  // ===== Command submit =====
  const send = async (type: RemoteCommandType, args: Record<string, unknown> = {}, key: string = type) => {
    setPending((p) => ({ ...p, [key]: (p[key] || 0) + 1 }));
    try {
      const r = await remoteApi.submit(token, { id: newCommandId(), type, args });
      switch (r.status) {
        case 'done':
          showFeedback({ ok: true, text: `✓ ${r.message || 'Done'}` });
          break;
        case 'offline':
          showFeedback({ ok: false, text: '✗ Control window offline' });
          break;
        case 'timeout':
          showFeedback({ ok: null, text: '? Not confirmed — check the screen' });
          break;
        default:
          showFeedback({ ok: false, text: `✗ ${r.message || 'Failed'}` });
      }
    } catch (err: any) {
      if (errorCode(err) === 'pair_invalid') {
        onUnpaired();
        return;
      }
      console.error('Error sending remote command:', { type, status: err?.response?.status });
      showFeedback({ ok: false, text: "✗ Couldn't reach the server" });
    } finally {
      setPending((p) => {
        const n = (p[key] || 1) - 1;
        const next = { ...p };
        if (n <= 0) delete next[key];
        else next[key] = n;
        return next;
      });
    }
  };

  const isBusy = (key: string, max = 1) => disabled || (pending[key] || 0) >= max;

  // Live from the song list: close the keyboard and the sheet first, so the
  // operator lands back on the main screen (sections / scroll for that song).
  const goLive = (songId: string, key: string) => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    setShowSongs(false);
    send('song.live', { song_id: songId }, key);
  };

  // ===== Split screen: which display pane the phone steers =====
  const [paneCount, setPaneCount] = useState(1);
  const [pane, setPane] = useState(0);
  const selPane = Math.min(pane, paneCount - 1);
  const paneRef = useRef(0);
  paneRef.current = selPane;

  // ===== Scroll scrubber =====
  // Absolute positions (0 = top, 1 = end). At most one command in flight; while
  // it's out, newer drag positions just overwrite the target, so the display
  // always ends on where the finger stopped and the queue never backs up.
  const [scrubPos, setScrubPos] = useState<number | null>(null);
  const scrubTarget = useRef<number | null>(null);
  const scrubSent = useRef<number | null>(null);
  // Up to two scrub commands in flight: the next position is already queued
  // while the previous one is confirmed (halves the stepping). Each carries
  // a drag id + sequence so the laptop drops any that arrive out of order.
  const scrubInFlight = useRef(0);
  const SCRUB_MAX_IN_FLIGHT = 2;
  const scrubDrag = useRef({ id: '', n: 0, last: 0 });
  const scrubFailShown = useRef(0);

  const scrubFailed = useCallback((text: string) => {
    // One message per few seconds, not one per drag step.
    const now = Date.now();
    if (now - scrubFailShown.current < FEEDBACK_MS) return;
    scrubFailShown.current = now;
    showFeedback({ ok: false, text });
  }, [showFeedback]);

  const pumpScrub = useCallback(async () => {
    if (scrubInFlight.current >= SCRUB_MAX_IN_FLIGHT) return;
    const to = scrubTarget.current;
    if (to === null || to === scrubSent.current) return;
    scrubInFlight.current += 1;
    scrubSent.current = to;
    const now = Date.now();
    const drag = scrubDrag.current;
    if (!drag.id || now - drag.last > 1500) { drag.id = newCommandId().slice(0, 12); drag.n = 0; }
    drag.last = now;
    drag.n += 1;
    try {
      const r = await remoteApi.submit(token, { id: newCommandId(), type: 'display.scroll', args: { to, pane: paneRef.current, d: drag.id, n: drag.n } });
      if (r.status === 'offline') scrubFailed('✗ Control window offline');
      else if (r.status === 'timeout') scrubFailed('? Not confirmed — check the screen');
      else if (r.status !== 'done') scrubFailed(`✗ ${r.message || 'Failed'}`);
    } catch (err: any) {
      if (errorCode(err) === 'pair_invalid') { onUnpaired(); return; }
      scrubFailed("✗ Couldn't reach the server");
    } finally {
      scrubInFlight.current -= 1;
    }
    pumpScrub();
  }, [token, onUnpaired, scrubFailed]);

  const handleScrub = useCallback((ratio: number) => {
    setActiveFor(paneRef.current, null);
    // 0.25% steps: fine enough for long songs, still drops duplicate moves.
    const to = Math.round(ratio * 400) / 400;
    setScrubPos(to);
    scrubTarget.current = to;
    pumpScrub();
    pumpScrub(); // fill the second slot too
  }, [pumpScrub]);

  // Ask the laptop where the display is (it reopens each song where it was
  // left, and a section jump lands somewhere only the display knows).
  // The reply ("37% · 2 panes") also says how many panes the display has.
  const queryPos = useCallback(async (forPane?: number) => {
    const p = forPane ?? paneRef.current;
    try {
      const r = await remoteApi.submit(token, { id: newCommandId(), type: 'display.scroll', args: { query: true, pane: p } });
      if (r.status !== 'done') return;
      const n = /(\d+) panes?/.exec(r.message || '');
      if (n) setPaneCount(Math.max(1, Math.min(8, Number(n[1]))));
      if (scrubInFlight.current || p !== paneRef.current) return;
      const exact = /@(\d(?:\.\d+)?)/.exec(r.message || '');
      const m = /(\d+)%/.exec(r.message || '');
      if (exact) setScrubPos(Math.min(1, Math.max(0, Number(exact[1]))));
      else if (m) setScrubPos(Math.min(100, Number(m[1])) / 100);
    } catch {}
  }, [token]);

  // ===== Scroll mode: free scrubber, or ProPresenter-style section jump =====
  const [scrollMode, setScrollMode] = useState<ScrollMode>('sections');
  useEffect(() => {
    try {
      const m = localStorage.getItem(SCROLL_MODE_KEY);
      if (m === 'scroll' || m === 'sections') setScrollMode(m);
    } catch {}
  }, []);
  const chooseScrollMode = (m: ScrollMode) => {
    setScrollMode(m);
    try { localStorage.setItem(SCROLL_MODE_KEY, m); } catch {}
    // Continuity: the bar opens wherever the display is now (e.g. on V3).
    if (m === 'scroll' && liveSongId) queryPos();
  };
  const [sections, setSections] = useState<Section[] | null>(null); // null = loading
  // Section last jumped to, per pane (each pane is steered on its own).
  const [activeBlocks, setActiveBlocks] = useState<Record<number, number>>({});
  const activeBlock = activeBlocks[selPane] ?? null;
  const setActiveFor = useCallback((p: number, block: number | null) => {
    setActiveBlocks((m) => {
      const next = { ...m };
      if (block === null) delete next[p];
      else next[p] = block;
      return next;
    });
  }, []);
  const posTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (posTimer.current) clearTimeout(posTimer.current); }, []);

  // New live song: reset, read its sections, and sync the scrubber thumb.
  useEffect(() => {
    setScrubPos(null);
    setActiveBlocks({});
    setSections(null);
    scrubTarget.current = null;
    scrubSent.current = null;
    if (!liveSongId || disabled || !capabilities.display) return;
    let cancelled = false;
    songsApi.getById(liveSongId)
      .then((song) => { if (!cancelled) setSections(parseSections(song.music_ministry_lyrics || song.display_lyrics)); })
      .catch(() => { if (!cancelled) setSections([]); });
    queryPos();
    return () => { cancelled = true; };
  }, [liveSongId, disabled, capabilities.display, queryPos]);

  // Scroll mode: size the scrubber to the space left on screen (below the
  // controls above it, above the zoom row and the fixed Prev/Next bar).
  const rootRef = useRef<HTMLDivElement>(null);
  // The fixed Prev/Next bar grows when a song name needs two lines; reserve
  // exactly its height so nothing (e.g. the zoom row) hides behind it.
  const barRef = useRef<HTMLDivElement>(null);
  const [barH, setBarH] = useState(0);
  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setBarH(Math.ceil(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scrubWrapRef = useRef<HTMLDivElement>(null);
  const [scrubHeight, setScrubHeight] = useState<number | null>(null);
  const showScrubber = capabilities.display && !!liveSongId && scrollMode === 'scroll' && !(tab === 'bible' && showBible);
  useEffect(() => {
    if (!showScrubber) return;
    window.scrollTo(0, 0);
    // Measure where the page content really ends (this pad plus its wrapper's
    // padding) and grow or shrink the scrubber by the difference, so it fills
    // the screen exactly — no page scrolling, no dead space.
    const fit = () => {
      const el = scrubWrapRef.current;
      const root = rootRef.current;
      if (!el || !root) return;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const contentBottom = (root.parentElement ?? root).getBoundingClientRect().bottom + window.scrollY;
      const cur = el.getBoundingClientRect().height;
      const next = Math.max(SCRUB_MIN_PX, Math.floor(cur + (vh - contentBottom)));
      if (Math.abs(next - cur) >= 1) setScrubHeight(next);
    };
    const raf = requestAnimationFrame(fit);
    // Anything above changing height (e.g. an update bar appearing) refits too.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => requestAnimationFrame(fit)) : null;
    ro?.observe(document.body);
    window.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('resize', fit);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('resize', fit);
    };
  }, [showScrubber, barH, liveTitle, paneCount]);

  const jumpToSection = async (sec: Section) => {
    hapticTick('medium');
    setActiveFor(selPane, sec.block);
    setScrubPos(null);
    await send('display.scroll', { block: sec.block, pane: selPane }, 'section');
    // The display glides there; read back where it landed for the scrubber.
    if (posTimer.current) clearTimeout(posTimer.current);
    posTimer.current = setTimeout(() => queryPos(), 400);
  };

  // Steer another pane: its own position and highlighted section.
  const choosePane = (p: number) => {
    if (p === selPane) return;
    hapticTick('light');
    setPane(p);
    setScrubPos(null);
    scrubTarget.current = null;
    scrubSent.current = null;
    queryPos(p);
  };

  // Split / unsplit the display (1 <-> 2 panes).
  const handleSplit = async () => {
    const action = paneCount >= 2 ? 'remove' : 'add';
    hapticTick('medium');
    setPaneCount(action === 'add' ? 2 : 1);
    if (action === 'remove') setPane(0);
    await send('display.split', { action }, 'split');
    // The display saves its new layout a moment later; read it back.
    if (posTimer.current) clearTimeout(posTimer.current);
    posTimer.current = setTimeout(() => queryPos(), 700);
  };

  // Splits made at the laptop show up here too: re-check every 15s while
  // the Songs controls are on screen.
  const songsTabShown = !(tab === 'bible' && showBible);
  useEffect(() => {
    if (!liveSongId || disabled || !capabilities.display || !songsTabShown) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible' && !scrubInFlight.current) queryPos();
    }, 15000);
    return () => clearInterval(id);
  }, [liveSongId, disabled, capabilities.display, songsTabShown, queryPos]);

  // Notify the other accounts about a song (not a remote command — it goes
  // to every other control window as a banner).
  const handleNotify = async () => {
    if (!confirmSong || notifying) return;
    const song = confirmSong;
    setNotifying(true);
    try {
      await songPingApi.send(song.id, song.title);
      showFeedback({ ok: true, text: `✓ Notified others: ${song.title}` });
      setConfirmSong(null);
    } catch (err) {
      showFeedback({ ok: false, text: httpStatus(err) === 429 ? '✗ Wait a moment before notifying again' : "✗ Couldn't notify" });
    } finally {
      setNotifying(false);
    }
  };

  // ===== Queue =====
  const loadQueue = useCallback(async () => {
    try {
      setQueue(await queueApi.getAll());
      setQueueError('');
    } catch (err) {
      console.error('Error loading queue:', err);
      setQueueError('Could not load the queue.');
    }
  }, []);

  useEffect(() => {
    if (capabilities.songs) loadQueue();
  }, [queueVersion, loadQueue, capabilities.songs]);

  // Songs already in the queue: their "+ Queue" shows "✓ Added" (kept in step
  // by every queue reload — adds, removes, other devices, reloads).
  const queuedIds = new Set(queue.map((q) => q.song_id));

  // Drag-to-reorder: show the new order at once, then save it; the server's
  // queue-version bump refreshes the laptop and other phones.
  const handleReorder = async (next: QueueItem[]) => {
    setQueue(next);
    try {
      await queueApi.reorder(next.map((q, i) => ({ id: q.id, position: i })));
    } catch (err) {
      console.error('Error reordering queue:', err);
      showFeedback({ ok: false, text: "✗ Couldn't save the new order" });
      loadQueue();
    }
  };

  // What Prev / Next will put live — the same rule as the laptop's queueStep:
  // the neighbours of the live song in the queue; if it isn't in the queue,
  // Next starts at the top and Prev has nowhere to go.
  const liveIdx = liveSongId ? queue.findIndex((q) => q.song_id === liveSongId) : -1;
  const livePos = liveIdx >= 0 ? { index: liveIdx, total: queue.length } : null;
  const prevItem = liveIdx > 0 ? queue[liveIdx - 1] : null;
  const nextItem = liveIdx === -1 ? queue[0] ?? null : queue[liveIdx + 1] ?? null;
  const itemTitle = (q: QueueItem | null) => q?.song?.title || (q ? 'Next song in queue' : '');

  // ===== Search (debounced) =====
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setSearchError('');
      return;
    }
    let alive = true;
    const t = setTimeout(async () => {
      setIsSearching(true);
      try {
        const res = await songsApi.searchLite(q, MAX_RESULTS);
        if (!alive) return;
        setResults((res.songs || []).slice(0, MAX_RESULTS));
        setSearchError('');
      } catch (err) {
        console.error('Error searching songs:', err);
        if (alive) setSearchError(searchErrorMessage(err));
      } finally {
        if (alive) setIsSearching(false);
      }
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [query]);

  const handleSendReference = (e: React.FormEvent) => {
    e.preventDefault();
    const ref = reference.trim();
    if (!ref) return;
    // Close the keyboard so the result line (in the bottom bar) and the
    // on-screen card are visible again.
    referenceInputRef.current?.blur();
    send('bible.send', { reference: ref, target: 'auto' });
  };

  // Minimal Sections / Scroll switch: two icon buttons.
  const modeBtn = (active: boolean) =>
    `w-11 h-11 rounded-lg flex items-center justify-center cursor-pointer transition-colors duration-150 ${
      active ? 'bg-accent-deep text-on-accent' : 'text-ink-mute hover:text-ink'
    }`;
  const modeToggle = capabilities.display ? (
    <div className="shrink-0 flex gap-0.5 p-1 rounded-xl bg-surface-sunken border border-edge" role="group" aria-label="Song control mode">
      <button type="button" className={modeBtn(scrollMode === 'sections')} onClick={() => chooseScrollMode('sections')}
        aria-pressed={scrollMode === 'sections'} aria-label="Sections: jump to verse, chorus, bridge" title="Sections">
        <svg viewBox="0 0 20 20" className="w-5 h-5" fill="currentColor" aria-hidden>
          <rect x="2" y="2" width="7" height="7" rx="2" /><rect x="11" y="2" width="7" height="7" rx="2" />
          <rect x="2" y="11" width="7" height="7" rx="2" /><rect x="11" y="11" width="7" height="7" rx="2" />
        </svg>
      </button>
      <button type="button" className={modeBtn(scrollMode === 'scroll')} onClick={() => chooseScrollMode('scroll')}
        aria-pressed={scrollMode === 'scroll'} aria-label="Scroll: drag to move through the song" title="Scroll">
        <svg viewBox="0 0 20 20" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M10 2v16M6 6l4-4 4 4M6 14l4 4 4-4" />
        </svg>
      </button>
    </div>
  ) : null;

  const tabBtn = (active: boolean) =>
    `flex-1 h-11 rounded-lg text-sm font-semibold cursor-pointer ${
      active ? 'bg-accent-deep text-on-accent' : 'text-ink-dim hover:text-ink'
    }`;

  const activeTab: Tab = tab === 'bible' && showBible ? 'bible' : 'songs';
  const songsAvailable = capabilities.songs;

  // A song title that opens the notify confirmation.
  const titleButton = (song: { id: string; title: string }, sub?: string) => (
    <button
      type="button"
      onClick={() => setConfirmSong(song)}
      className="flex-1 min-w-0 min-h-12 py-1 pl-1 text-left cursor-pointer active:bg-surface-hover rounded-md"
      aria-label={`Notify the other teams about ${song.title}`}
    >
      <span className="block truncate">{song.title}</span>
      {sub && <span className="block text-xs text-ink-mute capitalize">{sub}</span>}
    </button>
  );

  const feedbackColor =
    feedback?.ok === true ? 'text-ok' : feedback?.ok === false ? 'text-danger' : 'text-ink-dim';

  return (
    <div ref={rootRef} style={{ paddingBottom: barH ? `${barH + 8}px` : 'calc(7rem + env(safe-area-inset-bottom))' }}>
      {activeTab === 'songs' ? (
        <div className="space-y-2">
          {/* Live song gets its own full-width line (~30 characters before
              "…"); the controls sit on the row below. */}
          {songsAvailable && (
            <div className="space-y-2">
              <div className="px-1" aria-live="polite">
                <div className="text-xs text-ink-mute">
                  Live{livePos ? ` · ${livePos.index + 1} of ${livePos.total} in queue` : ''}
                </div>
                <div className="text-lg md:text-2xl font-semibold leading-snug truncate" title={liveTitle}>{liveTitle || 'Nothing live'}</div>
              </div>
              <div className="flex items-center gap-2">
                {modeToggle}
                {capabilities.display && liveSongId && (
                  <button
                    type="button"
                    onClick={handleSplit}
                    disabled={disabled || isBusy('split')}
                    aria-pressed={paneCount >= 2}
                    aria-label={paneCount >= 2 ? 'Unsplit the display (back to one pane)' : 'Split the display into top and bottom panes'}
                    title={paneCount >= 2 ? 'Unsplit' : 'Split screen'}
                    className={`shrink-0 w-12 h-12 rounded-xl border flex items-center justify-center cursor-pointer transition-colors duration-150 disabled:opacity-40 disabled:cursor-default ${
                      paneCount >= 2 ? 'bg-accent-deep text-on-accent border-accent' : 'bg-surface-raised text-ink-dim border-edge active:bg-surface-hover'
                    }`}
                  >
                    <svg viewBox="0 0 20 20" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                      <rect x="3" y="2.5" width="14" height="15" rx="2" />
                      <path d="M3 10h14" strokeDasharray={paneCount >= 2 ? undefined : '2 2'} />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  className="flex-1 min-w-0 min-h-12 px-2 rounded-xl border border-edge bg-surface-raised text-ink text-sm min-[400px]:text-base font-semibold whitespace-nowrap cursor-pointer active:bg-surface-hover"
                  onClick={() => { setShowSongs(true); loadQueue(); }}
                >
                  Song list
                </button>
                <button type="button" className={btnDanger} disabled={isBusy('song.clear')} onClick={() => setConfirmClear(true)}>
                  Clear
                </button>
              </div>

              {/* Split screen: which pane the controls below steer */}
              {capabilities.display && liveSongId && paneCount >= 2 && (
                <div className="flex gap-1 p-1 rounded-xl bg-surface-sunken border border-edge" role="group" aria-label="Pane to control">
                  {Array.from({ length: paneCount }, (_, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => choosePane(i)}
                      aria-pressed={selPane === i}
                      className={`flex-1 h-9 rounded-lg text-sm font-semibold cursor-pointer transition-colors duration-150 ${
                        selPane === i ? 'bg-accent-deep text-on-accent' : 'text-ink-dim hover:text-ink'
                      }`}
                    >
                      {paneLabel(i, paneCount)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Display controls. Two modes: Sections (ProPresenter-style jump to
              V1 / Ch / Br…) and Scroll (a big free scrubber). Zoom below both. */}
          {capabilities.display && (
            <>
              {!liveSongId ? (
                <p className="px-3 py-8 text-center text-sm text-ink-mute rounded-2xl border border-dashed border-edge">
                  Send a song live to control it from here.
                </p>
              ) : scrollMode === 'sections' ? (
                sections === null ? (
                  <p className="px-3 py-8 text-center text-sm text-ink-mute">Loading sections…</p>
                ) : sections.length === 0 ? (
                  <div className="px-3 py-6 text-center text-sm text-ink-mute rounded-2xl border border-dashed border-edge">
                    This song has no section labels (1. / Ch: / Br:).
                    <button type="button" onClick={() => chooseScrollMode('scroll')}
                      className="block mx-auto mt-3 min-h-11 px-4 rounded-xl border border-edge bg-surface-raised text-ink font-semibold cursor-pointer">
                      Use Scroll instead
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 md:grid-cols-4 gap-2 md:gap-3">
                    {sections.map((sec, i) => {
                      const active = activeBlock === sec.block;
                      return (
                        <button
                          key={`${sec.block}-${i}`}
                          type="button"
                          disabled={disabled || isBusy('section', SCROLL_MAX_IN_FLIGHT)}
                          onClick={() => jumpToSection(sec)}
                          aria-label={`Jump to ${sec.name}${sec.preview ? ': ' + sec.preview : ''}`}
                          aria-pressed={active}
                          className={`min-h-20 md:min-h-28 px-2 py-2 md:px-3 md:py-3 rounded-2xl border border-l-4 text-left cursor-pointer transition-colors duration-150 disabled:opacity-40 disabled:cursor-default
                            ${sectionTone(sec.short)}
                            ${active ? 'bg-accent-deep text-on-accent border-accent' : 'bg-surface-raised text-ink border-edge active:bg-surface-hover'}`}
                        >
                          <span className="block text-2xl md:text-3xl font-bold leading-tight">{sec.short}</span>
                          <span className={`block text-[11px] md:text-sm leading-snug mt-0.5 md:mt-1 line-clamp-2 ${active ? 'text-on-accent/80' : 'text-ink-mute'}`}>
                            {sec.preview || sec.name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )
              ) : (
                // Fills exactly the space left above the zoom row and the
                // Prev/Next bar, so the page itself never needs scrolling.
                <div ref={scrubWrapRef} style={{ height: scrubHeight ?? undefined }} className={scrubHeight ? '' : 'h-[50dvh]'}>
                  <ScrollScrubber
                    value={scrubPos}
                    disabled={disabled}
                    onScrub={handleScrub}
                    className="w-full h-full"
                  />
                </div>
              )}

              {liveSongId && (
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" className={btnZoomSmall} disabled={isBusy('zoom', SCROLL_MAX_IN_FLIGHT)}
                    onClick={() => send('display.zoom', { delta: -0.1 }, 'zoom')} aria-label="Zoom out">
                    Zoom −
                  </button>
                  <button type="button" className={btnZoomSmall} disabled={isBusy('zoom', SCROLL_MAX_IN_FLIGHT)}
                    onClick={() => send('display.zoom', { delta: 0.1 }, 'zoom')} aria-label="Zoom in">
                    Zoom +
                  </button>
                </div>
              )}
            </>
          )}

          {!songsAvailable && !capabilities.display && (
            <p className="px-3 py-6 text-center text-sm text-ink-mute">This control window offers no song controls.</p>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {/* What's on screen now — the Bible counterpart of the songs' Live line */}
          <section aria-label="Scripture on screen" className="rounded-2xl border border-edge bg-surface-raised overflow-hidden">
            <div className="flex items-center gap-2 px-3 pt-2.5">
              <span className={`w-2 h-2 rounded-full ${liveBible ? 'bg-live animate-pulse' : 'bg-edge-strong'}`} aria-hidden />
              <span className="text-xs font-semibold uppercase tracking-wider text-ink-mute">
                {liveBible ? `On screen · ${liveBible.target === 'wall' ? 'LED wall' : 'Display'}` : 'Nothing on screen'}
              </span>
              {liveBible && <span className="ml-auto text-xs text-ink-mute tabular-nums">{timeAgo(liveBible.at, now)}</span>}
            </div>
            {liveBible ? (
              <div className="px-3 pb-3 pt-1">
                <div className="text-lg font-bold">{liveBible.reference}</div>
                <div className="mt-1.5 space-y-1.5">
                  {(liveBible.columns || []).map((c, i) => (
                    <p key={i} className="text-sm text-ink-dim leading-snug line-clamp-3">
                      <span className="mr-1.5 text-[11px] font-bold text-accent-hover">{c.abbreviation}</span>
                      {c.text}
                    </p>
                  ))}
                </div>
              </div>
            ) : (
              <p className="px-3 pb-3 pt-1 text-sm text-ink-mute">
                Send a reference below — it will show here.
              </p>
            )}
          </section>

          <form onSubmit={handleSendReference} className="flex gap-2">
            <input
              type="text"
              enterKeyHint="send"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="e.g. John 3:16"
              autoCapitalize="words"
              autoCorrect="off"
              aria-label="Bible reference"
              ref={referenceInputRef}
              className="flex-1 min-w-0 h-14 px-3 bg-surface-input text-ink border border-edge rounded-xl focus:border-accent focus:outline-none text-base"
            />
            <button
              type="submit"
              className="min-h-14 px-5 rounded-xl bg-accent-deep text-on-accent font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-default"
              disabled={isBusy('bible.send') || !reference.trim()}
            >
              Send
            </button>
          </form>
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 min-h-12 cursor-pointer select-none">
              <input type="checkbox" checked={stepSend} onChange={toggleStepSend} className="w-5 h-5 accent-current" />
              <span className="text-sm">Send on step</span>
            </label>
            <button type="button" className={btnDanger} disabled={isBusy('bible.clear')} onClick={() => send('bible.clear')}>
              Clear scripture
            </button>
          </div>

          {/* Earlier passages, newest first: context for what was just read.
              Tapping one puts it in the box above (it does not send by itself). */}
          {bibleHistory && bibleHistory.length > 0 && (
            <section aria-label="Earlier scripture">
              <h3 className="px-1 mb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-mute">Earlier</h3>
              <ul className="rounded-2xl border border-edge divide-y divide-edge overflow-hidden">
                {bibleHistory.map((b, i) => (
                  <li key={`${b.reference}-${b.at}-${i}`}>
                    <button
                      type="button"
                      onClick={() => setReference(b.reference)}
                      className="w-full min-h-14 px-3 py-2 text-left bg-surface-raised active:bg-surface-hover cursor-pointer"
                      aria-label={`${b.reference}, shown ${timeAgo(b.at, now)}. Put it in the reference box`}
                    >
                      <span className="flex items-baseline gap-2">
                        <span className="font-semibold truncate">{b.reference}</span>
                        <span className="ml-auto shrink-0 text-xs text-ink-mute tabular-nums">{timeAgo(b.at, now)}</span>
                      </span>
                      {b.columns?.[0]?.text && (
                        <span className="block text-xs text-ink-mute truncate mt-0.5">{b.columns[0].text}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {/* Primary Prev / Next — thumb zone, with the shared result line above */}
      <div ref={barRef} className={`${kb.typing ? 'hidden' : ''} fixed inset-x-0 bottom-0 z-30 bg-black/95 border-t border-edge px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]`}>
        <div className="max-w-xl md:max-w-3xl mx-auto">
          <p className={`h-5 mb-1 text-sm truncate text-center ${feedbackColor}`} role="status">
            {feedback?.text ?? ''}
          </p>
          {activeTab === 'songs' ? (
            <div className="flex gap-2">
              <button type="button" className={btnStep} disabled={!songsAvailable || !prevItem || isBusy('song.prev')} onClick={() => send('song.prev')}
                aria-label={prevItem ? `Previous song: ${itemTitle(prevItem)}` : 'Previous song (none)'}>
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-ink-mute">‹ Prev</span>
                <span className="block text-sm font-semibold leading-tight truncate">
                  {prevItem ? itemTitle(prevItem) : !liveSongId ? 'Nothing live' : liveIdx === -1 ? 'Live song not in queue' : 'Start of queue'}
                </span>
              </button>
              <button type="button" className={`${btnStep} text-right`} disabled={!songsAvailable || !nextItem || isBusy('song.next')} onClick={() => send('song.next')}
                aria-label={nextItem ? `Next song: ${itemTitle(nextItem)}` : 'Next song (none)'}>
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-ink-mute">Next ›</span>
                <span className="block text-sm font-semibold leading-tight truncate">
                  {nextItem ? itemTitle(nextItem) : queue.length ? 'End of queue' : 'Queue is empty'}
                </span>
              </button>
            </div>
          ) : (
            <div className="flex gap-2">
              <button type="button" className={btnPrimary} disabled={isBusy('bible.step', SCROLL_MAX_IN_FLIGHT)}
                onClick={() => send('bible.step', { dir: -1, send: stepSend })}>
                ◀ Verse
              </button>
              <button type="button" className={btnPrimary} disabled={isBusy('bible.step', SCROLL_MAX_IN_FLIGHT)}
                onClick={() => send('bible.step', { dir: 1, send: stepSend })}>
                Verse ▶
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Song list sheet: queue / search with Live, + Queue, Notify */}
      {showSongs && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Song list">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowSongs(false)} />
          <div
            className="fixed inset-x-0 bottom-0 max-h-[85dvh] flex flex-col rounded-t-2xl bg-surface-raised border-t border-edge"
            style={{
              // Ride above the keyboard and fit what's still visible, so search
              // results show between the search box and the keyboard.
              bottom: kb.inset,
              // Only the real viewport change moves the sheet (never focus alone),
              // so a tap on Done/Live can't shift the sheet mid-tap.
              maxHeight: kb.visibleHeight ? Math.round(kb.visibleHeight * (kb.inset ? 0.94 : 0.85)) : undefined,
              paddingBottom: kb.inset ? 0 : 'env(safe-area-inset-bottom)',
            }}
          >
            <div className="flex items-center gap-2 px-3 py-2 border-b border-edge">
              <div className="flex-1 flex gap-1 p-0.5 rounded-lg bg-surface-sunken border border-edge">
                <button type="button" className={tabBtn(songTab === 'queue')} onClick={() => setSongTab('queue')}>
                  Queue
                </button>
                <button type="button" className={tabBtn(songTab === 'search')} onClick={() => setSongTab('search')}>
                  Search
                </button>
              </div>
              <button type="button" onClick={() => setShowSongs(false)} className="min-h-11 px-3 text-sm text-ink-dim hover:text-ink cursor-pointer">
                Done
              </button>
            </div>

            <p className="px-4 pt-2 text-xs text-ink-mute">Tap a song title to notify the other teams.</p>
            <div className="flex-1 overflow-y-auto px-3">
              {songTab === 'queue' ? (
                <>
                  {queueError && <p className="py-2 text-sm text-danger">{queueError}</p>}
                  {queue.length === 0 && !queueError ? (
                    <p className="py-6 text-center text-sm text-ink-mute">The queue is empty</p>
                  ) : (
                    <SortableQueue
                      items={queue}
                      disabled={disabled}
                      onReorder={handleReorder}
                      renderItem={(item, i, handle) => {
                        const isLive = !!liveSongId && item.song_id === liveSongId;
                        const liveKey = `song.live:q${item.id}`;
                        const removeKey = `queue.remove:${item.id}`;
                        const title = item.song?.title || item.song_id;
                        return (
                          <>
                            <button
                              type="button"
                              {...handle}
                              aria-label={`Reorder ${title} (drag, or press Space then arrow keys)`}
                              className="shrink-0 w-10 min-h-12 flex items-center justify-center text-ink-mute cursor-grab active:cursor-grabbing"
                              style={{ touchAction: 'none' }}
                            >
                              <svg viewBox="0 0 20 20" className="w-5 h-5" fill="currentColor" aria-hidden>
                                <circle cx="7" cy="5" r="1.5" /><circle cx="13" cy="5" r="1.5" />
                                <circle cx="7" cy="10" r="1.5" /><circle cx="13" cy="10" r="1.5" />
                                <circle cx="7" cy="15" r="1.5" /><circle cx="13" cy="15" r="1.5" />
                              </svg>
                            </button>
                            <span className="w-5 text-right text-sm text-ink-mute tabular-nums">{i + 1}</span>
                            {titleButton({ id: item.song_id, title })}
                            {isLive && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-live text-white">LIVE</span>
                            )}
                            <button type="button" className={`${rowBtn} text-accent-hover`} disabled={isBusy(liveKey)}
                              onClick={() => goLive(item.song_id, liveKey)}>
                              Live
                            </button>
                            <button type="button" className={`${rowBtn} text-danger`} disabled={isBusy(removeKey)}
                              onClick={() => send('queue.remove', { queue_item_id: item.id }, removeKey).then(loadQueue)}>
                              Remove
                            </button>
                          </>
                        );
                      }}
                    />
                  )}
                </>
              ) : (
                <div className="py-2 space-y-2">
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search songs…"
                    aria-label="Search songs"
                    className="w-full h-11 px-3 bg-surface-input text-ink border border-edge rounded-lg focus:border-accent focus:outline-none text-base"
                  />
                  {searchError && <p className="text-sm text-danger">{searchError}</p>}
                  {isSearching && results.length === 0 && <p className="py-2 text-center text-sm text-ink-mute">Searching…</p>}
                  {!isSearching && query.trim().length >= 2 && results.length === 0 && !searchError && (
                    <p className="py-2 text-center text-sm text-ink-mute">No songs found</p>
                  )}
                  <ul className="divide-y divide-edge">
                    {results.map((song) => {
                      const liveKey = `song.live:s${song.id}`;
                      const addKey = `queue.add:${song.id}`;
                      return (
                        <li key={song.id} className="flex items-center gap-1">
                          {titleButton({ id: song.id, title: song.title }, song.language)}
                          <button type="button" className={`${rowBtn} text-accent-hover`} disabled={isBusy(liveKey)}
                            onClick={() => goLive(song.id, liveKey)}>
                            Live
                          </button>
                          {queuedIds.has(song.id) ? (
                            <span className={`${rowBtn} inline-flex items-center text-ok`} aria-label={`${song.title} is in the queue`}>
                              ✓ Added
                            </span>
                          ) : (
                          <button type="button" className={`${rowBtn} text-accent-hover`} disabled={isBusy(addKey)}
                            onClick={() => send('queue.add', { song_id: song.id }, addKey).then(loadQueue)}>
                            + Queue
                          </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Clear confirmation (second step) */}
      {confirmClear && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-labelledby="clear-confirm-title">
          <div className="absolute inset-0 bg-black/70" onClick={() => setConfirmClear(false)} />
          <div
            className="relative w-full sm:max-w-sm m-0 sm:m-4 rounded-t-2xl sm:rounded-2xl bg-surface-raised border border-edge p-5 space-y-4"
            style={{ paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
          >
            <div>
              <h2 id="clear-confirm-title" className="font-semibold">Clear the display?</h2>
              <p className="mt-1 text-sm text-ink-dim">The projector goes black until the next song is sent.</p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="flex-1 min-h-12 rounded-xl border border-edge text-ink-dim font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => { setConfirmClear(false); send('song.clear'); }}
                disabled={isBusy('song.clear')}
                className="flex-1 min-h-12 rounded-xl border border-danger/60 bg-danger/20 text-danger font-semibold cursor-pointer disabled:opacity-40"
              >
                Clear
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Notify confirmation (second step after tapping a title) */}
      {confirmSong && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-labelledby="notify-confirm-title">
          <div className="absolute inset-0 bg-black/70" onClick={() => !notifying && setConfirmSong(null)} />
          <div
            className="relative w-full sm:max-w-sm m-0 sm:m-4 rounded-t-2xl sm:rounded-2xl bg-surface-raised border border-edge p-5 space-y-4"
            style={{ paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
          >
            <div className="flex items-start gap-3">
              <span className="shrink-0 w-10 h-10 rounded-full bg-accent/15 text-accent-hover flex items-center justify-center">
                <BellIcon className="w-5 h-5" />
              </span>
              <div className="min-w-0">
                <h2 id="notify-confirm-title" className="font-semibold">Notify the other teams?</h2>
                <p className="mt-1 text-sm text-ink-dim break-words">
                  Their control windows will show <span className="text-ink font-medium">{confirmSong.title}</span>.
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmSong(null)}
                disabled={notifying}
                className="flex-1 min-h-12 rounded-xl border border-edge text-ink-dim font-semibold cursor-pointer disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleNotify}
                disabled={notifying}
                className="flex-1 min-h-12 rounded-xl bg-accent-deep text-on-accent font-semibold cursor-pointer disabled:opacity-40"
              >
                {notifying ? 'Notifying…' : 'Notify'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
