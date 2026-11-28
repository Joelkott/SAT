'use client';

import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { queueApi, songsApi, QueueItem, Song, SongSummary } from '@/lib/api';
import { LyricBlocks, useLyricSpacing, INDIC_EXTRA } from '@/components/lyricsFormat';
import QueueSheet from '@/components/viewer/QueueSheet';
import SearchSheet from '@/components/viewer/SearchSheet';
import { useKeyboard } from '@/lib/useKeyboard';

interface ViewerModeProps {
  readOnly: boolean;
  fontSize: number;
  settingsButton: ReactNode;
}

const INDIC_LANGUAGES = ['malayalam', 'hindi', 'tamil', 'telugu', 'kannada'];

type ListTab = 'queue' | 'all';

// A songbook in your pocket: open any song from the queue, the full song list
// or search and read its lyrics. Purely for viewing — nothing here follows or
// changes what's on the projector.
export default function ViewerMode({ readOnly, fontSize, settingsButton }: ViewerModeProps) {
  // While typing (e.g. the All songs filter) the bottom bar steps aside so the
  // list keeps the little space the keyboard leaves.
  const kb = useKeyboard();
  const [song, setSong] = useState<Song | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [loadError, setLoadError] = useState('');
  const songCacheRef = useRef<Map<string, Song>>(new Map());
  const spacing = useLyricSpacing();

  // ===== All songs (lyrics-free index, loaded the first time it's shown) =====
  const [tab, setTab] = useState<ListTab>('queue');
  const [index, setIndex] = useState<SongSummary[] | null>(null);
  const [indexError, setIndexError] = useState('');
  const [filter, setFilter] = useState('');
  const [language, setLanguage] = useState('');
  // Which list ‹ › steps through: the one the open song was picked from.
  const [source, setSource] = useState<ListTab>('queue');
  const tabChosenRef = useRef(false);

  useEffect(() => {
    if (tab !== 'all' || index) return;
    songsApi.getIndex()
      .then((list) => { setIndex(list); setIndexError(''); })
      .catch((err) => {
        console.error('Error loading song index:', err);
        setIndexError('Could not load the song list.');
      });
  }, [tab, index]);

  const languages = useMemo(
    () => Array.from(new Set((index || []).map((s) => (s.language || '').toLowerCase()).filter(Boolean))).sort(),
    [index]
  );
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (index || []).filter((s) =>
      (!language || (s.language || '').toLowerCase() === language) &&
      (!q || s.title.toLowerCase().includes(q) || (s.artist || '').toLowerCase().includes(q))
    );
  }, [index, filter, language]);

  // ===== Queue (refreshed on open and whenever the phone comes back) =====
  const loadQueue = useCallback(async () => {
    try {
      const q = await queueApi.getAll();
      setQueue(q);
      if (!tabChosenRef.current && q.length === 0) setTab('all');
      setLoadError('');
    } catch (err) {
      console.error('Error loading queue:', err);
      setLoadError('Could not load the song list.');
    } finally {
      setQueueLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadQueue();
    const onVis = () => { if (document.visibilityState === 'visible') loadQueue(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [loadQueue]);

  // ===== Song loading (single song by id; never the full list) =====
  const openSong = async (id: string, preloaded?: Song) => {
    try {
      let s = songCacheRef.current.get(id);
      if (!s) {
        // Queue/search payloads may be partial; only trust them if lyrics are present.
        s = preloaded && typeof preloaded.display_lyrics === 'string' ? preloaded : await songsApi.getById(id);
        songCacheRef.current.set(id, s);
      }
      setSong(s);
      setLoadError('');
      window.scrollTo(0, 0);
    } catch (err) {
      console.error('Error loading song:', err);
      setLoadError('Could not load that song.');
    }
  };

  const openFrom = (from: ListTab, id: string, preloaded?: Song) => {
    setSource(from);
    openSong(id, preloaded);
  };

  // ‹ › walk the list the song came from (the filtered All songs list, or the queue).
  const stepList = source === 'all'
    ? filtered.map((s) => ({ id: s.id, song: undefined as Song | undefined }))
    : queue.map((i) => ({ id: i.song_id, song: i.song }));
  const pos = song ? stepList.findIndex((i) => i.id === song.id) : -1;

  const handleStep = (dir: 1 | -1) => {
    if (stepList.length === 0) return;
    const target = pos === -1 ? (dir === 1 ? 0 : stepList.length - 1) : pos + dir;
    if (target < 0 || target >= stepList.length) return;
    openSong(stepList[target].id, stepList[target].song);
  };

  const chooseTab = (t: ListTab) => {
    tabChosenRef.current = true;
    setTab(t);
  };

  const indic = INDIC_LANGUAGES.includes((song?.language || '').toLowerCase());
  const lyrics = song ? song.music_ministry_lyrics || song.display_lyrics : '';

  const barBtn =
    'flex-1 min-h-12 rounded-lg bg-surface-raised border border-edge text-ink font-medium cursor-pointer active:bg-surface-hover disabled:opacity-40';

  return (
    <div>
      {/* One slim header row: title (or "Songs"), queue position, settings */}
      <div
        className="sticky z-20 h-11 bg-black/95 border-b border-edge px-4 flex items-center gap-2 min-w-0"
        style={{ top: 'env(safe-area-inset-top)' }}
      >
        {song && (
          <button
            type="button"
            onClick={() => setSong(null)}
            aria-label="Back to the song list"
            className="shrink-0 -ml-2 w-9 h-9 flex items-center justify-center rounded-lg text-ink-dim hover:text-ink cursor-pointer text-xl"
          >
            ‹
          </button>
        )}
        <span className="flex-1 min-w-0 truncate font-semibold text-sm">{song ? song.title : 'Songs'}</span>
        {pos !== -1 && (
          <span className="shrink-0 text-xs text-ink-mute tabular-nums">
            {pos + 1}/{stepList.length}
          </span>
        )}
        {settingsButton}
      </div>

      {loadError && <div className="bg-danger/10 text-danger text-xs px-4 py-1 text-center" role="status">{loadError}</div>}

      <div style={{ paddingBottom: 'calc(4.5rem + env(safe-area-inset-bottom))' }}>
        {song ? (
          <div
            className={`px-4 pt-4 whitespace-pre-wrap break-words ${indic ? 'script-indic' : ''}`}
            style={{ fontSize }}
          >
            <LyricBlocks
              text={lyrics}
              lineHeight={spacing.line + (indic ? INDIC_EXTRA : 0)}
              paragraphSpacing={spacing.paragraph}
            />
          </div>
        ) : (
          <div>
            {/* Home: the service queue, or every song */}
            <div className="px-4 pt-3 pb-2 flex gap-1">
              <div className="flex-1 flex gap-1 p-1 rounded-lg bg-surface-sunken border border-edge" role="tablist" aria-label="Song lists">
                {([['queue', 'Queue'], ['all', 'All songs']] as [ListTab, string][]).map(([t, label]) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={tab === t}
                    onClick={() => chooseTab(t)}
                    className={`flex-1 min-h-10 rounded-md text-sm font-medium cursor-pointer ${
                      tab === t ? 'bg-accent-deep text-on-accent' : 'text-ink-dim'
                    }`}
                  >
                    {label}
                    {t === 'queue' && queue.length > 0 && <span className="ml-1.5 opacity-70 tabular-nums">{queue.length}</span>}
                  </button>
                ))}
              </div>
            </div>

            {tab === 'queue' ? (
              queue.length > 0 ? (
                <ul className="divide-y divide-edge">
                  {queue.map((item, i) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => openFrom('queue', item.song_id, item.song)}
                        className="w-full min-h-14 flex items-center gap-3 px-4 py-2 text-left cursor-pointer active:bg-surface-hover"
                      >
                        <span className="w-6 text-right text-sm text-ink-mute tabular-nums">{i + 1}</span>
                        <span className="flex-1 min-w-0">
                          <span className="block truncate">{item.song?.title || item.song_id}</span>
                          {item.song?.language && (
                            <span className="block text-xs text-ink-mute capitalize">{item.song.language}</span>
                          )}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="py-24 px-6 text-center text-ink-mute">
                  <p className="text-lg">{queueLoaded ? 'The queue is empty' : 'Loading…'}</p>
                  {queueLoaded && (
                    <button type="button" onClick={() => chooseTab('all')} className="mt-2 min-h-11 px-4 text-sm text-accent-hover underline underline-offset-4 cursor-pointer">
                      Browse all songs
                    </button>
                  )}
                </div>
              )
            ) : (
              <div>
                <div className="sticky z-10 bg-black/95 px-4 pb-2 space-y-2" style={{ top: 'calc(2.75rem + env(safe-area-inset-top))' }}>
                  <input
                    type="search"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder={index ? `Filter ${index.length} songs by title or artist` : 'Filter songs'}
                    aria-label="Filter songs"
                    className="w-full min-h-11 px-3 rounded-lg bg-surface-input border border-edge text-ink text-base placeholder-ink-mute focus:border-accent focus:outline-none"
                  />
                  {languages.length > 1 && (
                    <div className="flex gap-1.5 overflow-x-auto -mx-4 px-4 pb-1">
                      {['', ...languages].map((l) => (
                        <button
                          key={l || 'any'}
                          type="button"
                          onClick={() => setLanguage(l)}
                          aria-pressed={language === l}
                          className={`shrink-0 min-h-9 px-3 rounded-full border text-sm capitalize cursor-pointer ${
                            language === l ? 'bg-accent/15 border-accent/50 text-accent-hover' : 'border-edge text-ink-dim'
                          }`}
                        >
                          {l || 'All'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {indexError ? (
                  <p className="py-16 px-6 text-center text-danger text-sm">{indexError}</p>
                ) : !index ? (
                  <p className="py-24 text-center text-ink-mute">Loading…</p>
                ) : filtered.length === 0 ? (
                  <p className="py-16 px-6 text-center text-ink-mute">No songs match.</p>
                ) : (
                  <ul className="divide-y divide-edge">
                    {filtered.map((s) => (
                      <li key={s.id}>
                        <button
                          type="button"
                          onClick={() => openFrom('all', s.id)}
                          className="w-full min-h-14 flex flex-col justify-center px-4 py-2 text-left cursor-pointer active:bg-surface-hover"
                        >
                          <span className="block truncate">{s.title}</span>
                          <span className="block text-xs text-ink-mute capitalize truncate">
                            {[s.language, s.artist].filter(Boolean).join(' · ')}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom bar: one row, one-handed, ≥48px targets */}
      <div className={`${kb.typing ? 'hidden' : ''} fixed inset-x-0 bottom-0 z-30 bg-black/95 border-t border-edge px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]`}>
        <div className="flex gap-2">
          <button type="button" className={barBtn} onClick={() => handleStep(-1)} disabled={stepList.length === 0} aria-label="Previous song">
            ‹
          </button>
          <button type="button" className={barBtn} onClick={() => { setShowQueue(true); loadQueue(); }}>
            Queue
          </button>
          <button type="button" className={barBtn} onClick={() => setShowSearch(true)}>
            Search
          </button>
          <button type="button" className={barBtn} onClick={() => handleStep(1)} disabled={stepList.length === 0} aria-label="Next song">
            ›
          </button>
        </div>
      </div>

      <QueueSheet
        open={showQueue}
        onClose={() => setShowQueue(false)}
        queue={queue}
        readOnly={readOnly}
        onPick={(item) => openFrom('queue', item.song_id, item.song)}
        onChanged={loadQueue}
      />
      <SearchSheet
        open={showSearch}
        onClose={() => setShowSearch(false)}
        readOnly={readOnly}
        onPick={(s) => openFrom('all', s.id)}
        onQueued={loadQueue}
        queuedIds={new Set(queue.map((q) => q.song_id))}
      />
    </div>
  );
}
