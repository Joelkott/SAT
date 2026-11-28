'use client';

import { useEffect, useMemo, useState, useRef } from 'react';
import { Song } from '@/lib/api';
import SplitLyricsView, { type ScrollCommand } from '@/components/SplitLyricsView';
import { parseVerses } from '@/components/bible/verseUtils';
import { useFitText } from '@/components/bible/scriptureFit';
import Dissolve from '@/components/bible/Dissolve';
import {
  ALIGN_KEY,
  FONT_KEY,
  DEFAULT_ALIGN,
  DEFAULT_FONT,
  TextAlign,
  isTextAlign,
  readAlign,
  readFontFamily,
  setAlign,
} from '@/lib/displayPrefs';

interface ScriptureColumn {
  abbreviation: string;
  reference: string;
  content: string;
  indic: boolean;
}

type DisplaySong = Pick<Song, 'id' | 'title' | 'artist' | 'display_lyrics' | 'music_ministry_lyrics' | 'language'>;

/** One stacked scripture half. Measures its own text against its own half of
 *  the screen and picks the largest font that fits, so each language fills its
 *  space independently and as large as the screen allows. */
function ScriptureRow({ col }: { col: ScriptureColumn }) {
  // The row stays mounted across verses; its text dissolves between them.
  return (
    <Dissolve itemKey={`${col.reference}|${col.abbreviation}|${col.content}`} className="flex-1 min-h-0">
      <ScriptureRowText col={col} />
    </Dissolve>
  );
}

function ScriptureRowText({ col }: { col: ScriptureColumn }) {
  const verses = useMemo(() => parseVerses(col.content), [col.content]);
  const { areaRef, textRef, fontSize } = useFitText([col.content, col.indic], {
    min: 14,
    maxFactor: 0.62,
  });

  return (
    <div ref={areaRef} className="h-full w-full flex items-center justify-center overflow-hidden">
      <div ref={textRef} className="w-full text-center" style={{ fontSize }}>
        <div
          className="inline-block bg-white text-black font-bold rounded-[0.12em]"
          style={{ fontSize: '0.5em', padding: '0.12em 0.5em', marginBottom: '0.5em' }}
        >
          {col.reference}
          <span className="font-semibold opacity-60"> {col.abbreviation}</span>
        </div>
        <div
          className={`text-white ${col.indic ? 'script-indic' : ''}`}
          style={{ lineHeight: col.indic ? 1.45 : 1.25 }}
        >
          {verses.map((v, vi) => (
            <span key={v.num}>
              {verses.length > 1 && (
                <sup className="text-[0.55em] font-bold text-white/60 mr-[0.35em]">{v.num}</sup>
              )}
              {v.text}
              {vi < verses.length - 1 ? ' ' : ''}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function Display() {
  const [song, setSong] = useState<DisplaySong | null>(null);
  const [scripture, setScripture] = useState<ScriptureColumn[] | null>(null);
  // An operator Clear (Bible or Songs tab) leaves the screen black — never the
  // previous song or the idle placeholder — until the next send.
  const [blanked, setBlanked] = useState(false);
  const [textAlign, setTextAlign] = useState<TextAlign>(DEFAULT_ALIGN);
  const [fontFamily, setFontFamilyState] = useState(DEFAULT_FONT);
  const channelRef = useRef<BroadcastChannel | null>(null);

  // Restore alignment + font preferences
  useEffect(() => {
    setTextAlign(readAlign());
    setFontFamilyState(readFontFamily());
  }, []);
  // Route through displayPrefs so this window and the control window's
  // quick-edit toolbar stay in step whichever end changes the alignment.
  const applyAlign = (a: TextAlign) => {
    setTextAlign(a);
    setAlign(a, channelRef.current);
  };
  const applyAlignRef = useRef(applyAlign);
  applyAlignRef.current = applyAlign;
  const [zoomLevel, setZoomLevel] = useState(1.0);
  // Latest remote scroll request; seq bumps so repeats still trigger.
  const [scrollCmd, setScrollCmd] = useState<ScrollCommand>({ seq: 0 });
  // Section chosen from the phone (lib/sections block) and the pane it was
  // jumped in; shaded on screen.
  const [highlight, setHighlight] = useState<{ pane: number; block: number } | null>(null);
  // Phone split-screen requests (add a pane / remove the bottom one).
  const [splitCmd, setSplitCmd] = useState<{ seq: number; action: 'add' | 'remove' }>({ seq: 0, action: 'add' });
  const [showControls, setShowControls] = useState(true);
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Auto-hide controls after inactivity
  useEffect(() => {
    const handleActivity = () => {
      setShowControls(true);
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current);
      }
      controlsTimeoutRef.current = setTimeout(() => {
        setShowControls(false);
      }, 3000);
    };

    window.addEventListener('mousemove', handleActivity);
    window.addEventListener('keydown', handleActivity);
    window.addEventListener('touchstart', handleActivity);

    // Initial timeout
    handleActivity();

    return () => {
      window.removeEventListener('mousemove', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      window.removeEventListener('touchstart', handleActivity);
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current);
      }
    };
  }, []);

  // Require a signed-in session on the display machine too.
  useEffect(() => {
    if (!localStorage.getItem('sat-token')) window.location.href = '/login';
  }, []);

  // Load last pushed song from localStorage. Payloads cached by older builds
  // may lack the lyric fields entirely — discard those rather than rendering
  // an empty/broken song.
  useEffect(() => {
    const saved = localStorage.getItem('lyrics-display-current');
    if (!saved) return;
    try {
      const parsed = JSON.parse(saved) as DisplaySong;
      if (parsed && (parsed.music_ministry_lyrics || parsed.display_lyrics)) {
        setSong(parsed);
      } else {
        localStorage.removeItem('lyrics-display-current');
      }
    } catch {
      localStorage.removeItem('lyrics-display-current');
    }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Zoom controls
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoomLevel(prev => Math.min(prev + 0.1, 2.0));
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setZoomLevel(prev => Math.max(prev - 0.1, 0.5));
      }
      if (e.key === '0') {
        e.preventDefault();
        setZoomLevel(1.0);
      }
      if (e.key === 'l') applyAlignRef.current('left');
      if (e.key === 'c') applyAlignRef.current('center');
      if (e.key === 'r') applyAlignRef.current('right');
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else {
          document.documentElement.requestFullscreen().catch(() => {});
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Listen for broadcasts from the control window
  useEffect(() => {
    const channel = new BroadcastChannel('lyrics-display');
    channelRef.current = channel;
    channel.onmessage = (event) => {
      const data = event.data;
      if (data?.type === 'song' && data.song) {
        setSong(data.song as DisplaySong);
        setHighlight(null);
        setScripture(null);
        setBlanked(false);
        try {
          localStorage.setItem('lyrics-display-current', JSON.stringify(data.song));
        } catch {}
      }
      if (data?.type === 'scripture' && Array.isArray(data.columns)) {
        setScripture(data.columns as ScriptureColumn[]);
        setBlanked(false);
      }
      // Bible Clear: go black. Song state/localStorage are untouched so the
      // Songs tab is unaffected; the next song/scripture send un-blanks.
      if (data?.type === 'scripture-clear') {
        setScripture(null);
        setBlanked(true);
      }
      if (data?.type === 'clear') {
        setSong(null);
        setHighlight(null);
        setScripture(null);
        localStorage.removeItem('lyrics-display-current');
        // Songs-tab live Clear sends blank: true (black, like Bible Clear);
        // the delete-path clear omits it and falls back to the idle screen.
        if (data.blank === true) setBlanked(true);
      }
      // Remote scroll from a paired phone (via the control window). Only lyrics
      // scroll; while scripture or black is up SplitLyricsView isn't mounted, so it's ignored.
      // `pane`: which split-screen pane (0 = top; older senders omit it).
      const pane = Number.isInteger(data?.pane) && data.pane >= 0 ? data.pane : 0;
      const dropHighlightIn = (p: number) => setHighlight((h) => (h && h.pane === p ? null : h));
      if (data?.type === 'scroll' && (data.dir === 1 || data.dir === -1)) {
        const amount: 'step' | 'page' = data.amount === 'page' ? 'page' : 'step';
        const dir: 1 | -1 = data.dir;
        setScrollCmd((s) => ({ seq: s.seq + 1, dir, amount, pane }));
        dropHighlightIn(pane);
      } else if (data?.type === 'scroll' && Number.isInteger(data.block) && data.block >= 0) {
        // Section jump: scroll that pane there and shade the section in it.
        setScrollCmd((s) => ({ seq: s.seq + 1, block: data.block, pane }));
        setHighlight({ pane, block: data.block });
      } else if (data?.type === 'scroll' && typeof data.to === 'number' && Number.isFinite(data.to)) {
        const to = Math.min(1, Math.max(0, data.to));
        setScrollCmd((s) => ({ seq: s.seq + 1, to, pane }));
        dropHighlightIn(pane); // free scrolling leaves the chosen section behind
      }
      // The control page is reloading for a new version: follow it, so the
      // two never run mismatched code. Song, layout and position restore.
      if (data?.type === 'reload') {
        window.location.reload();
        return;
      }
      if (data?.type === 'split' && (data.action === 'add' || data.action === 'remove')) {
        setSplitCmd((s) => ({ seq: s.seq + 1, action: data.action }));
      }
      if (data?.type === 'zoom' && typeof data.zoomLevel === 'number') {
        setZoomLevel(data.zoomLevel);
      }
      if (data?.type === 'align' && isTextAlign(data.textAlign)) {
        setTextAlign(data.textAlign);
        localStorage.setItem(ALIGN_KEY, data.textAlign);
      }
      // Sent by lib/displayPrefs.setFontFamily (Songs quick-edit toolbar).
      if (data?.type === 'displaySettings' && typeof data.fontFamily === 'string') {
        setFontFamilyState(data.fontFamily);
        localStorage.setItem(FONT_KEY, data.fontFamily);
      }
    };
    return () => {
      channel.close();
      channelRef.current = null;
    };
  }, []);

  return (
    // fontFamily on the root so SplitLyricsView and the scripture columns
    // inherit it.
    <div className="h-screen w-screen bg-black text-white overflow-hidden relative" style={{ fontFamily }}>
      {/* Floating controls — a single quiet pill that fades away when idle */}
      <div
        className={`
          absolute top-3 right-3 z-50 flex items-center gap-0.5
          bg-black/40 backdrop-blur-sm border border-white/10 rounded-full px-1.5 py-1
          transition-opacity duration-500
          ${showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'}
        `}
      >
        {(['left', 'center', 'right'] as const).map((a) => (
          <button
            key={a}
            onClick={() => applyAlign(a)}
            title={`Align ${a} (${a[0].toUpperCase()})`}
            className={`w-7 h-7 flex flex-col items-${a === 'left' ? 'start' : a === 'right' ? 'end' : 'center'} justify-center gap-[3px] px-2 rounded-full transition-colors ${
              textAlign === a ? 'bg-white/15 text-white/80' : 'text-white/35 hover:text-white/70'
            }`}
          >
            <span className="block h-[1.5px] w-full bg-current rounded" />
            <span className="block h-[1.5px] w-3/5 bg-current rounded" />
            <span className="block h-[1.5px] w-4/5 bg-current rounded" />
          </button>
        ))}
        <span className="w-px h-4 bg-white/10 mx-1" aria-hidden />
        <button
          onClick={() => setZoomLevel(prev => Math.max(prev - 0.1, 0.5))}
          className="w-7 h-7 flex items-center justify-center text-white/35 hover:text-white/70 rounded-full transition-colors"
          title="Zoom out (-)"
        >
          −
        </button>
        <button
          onClick={() => setZoomLevel(1.0)}
          className="text-[11px] text-white/35 hover:text-white/70 w-10 text-center tabular-nums transition-colors"
          title="Reset zoom (0)"
        >
          {Math.round(zoomLevel * 100)}%
        </button>
        <button
          onClick={() => setZoomLevel(prev => Math.min(prev + 0.1, 2.0))}
          className="w-7 h-7 flex items-center justify-center text-white/35 hover:text-white/70 rounded-full transition-colors"
          title="Zoom in (+)"
        >
          +
        </button>
      </div>

      {/* Scripture (from Bible tab) takes precedence over the song.
          Stacked: English on top, Malayalam below — each half sizes its own
          text independently so a long passage in one language never shrinks
          (or dwarfs) the other. */}
      {scripture && scripture.length > 0 ? (
        <div className="h-full w-full flex flex-col items-stretch p-2 gap-2">
          {scripture.slice(0, 2).map((col, i) => (
            <ScriptureRow key={i} col={col} />
          ))}
        </div>
      ) : blanked ? (
        <div className="h-full w-full bg-black" />
      ) : song ? (
        <SplitLyricsView lyrics={song.music_ministry_lyrics || song.display_lyrics || ''} zoomLevel={zoomLevel} language={song.language} textAlign={textAlign} songId={song.id} scrollCommand={scrollCmd} highlight={highlight} splitCommand={splitCmd} />
      ) : (
        <div className="h-full w-full flex items-center justify-center">
          <div className="text-center">
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-gray-800 flex items-center justify-center">
              <svg className="w-8 h-8 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" />
              </svg>
            </div>
            <p className="text-gray-500 text-base sm:text-lg md:text-xl">
              Waiting for song...
            </p>
            <p className="text-gray-600 text-sm mt-2">
              Select a song in the control window
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
