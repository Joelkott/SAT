'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { SongsPanelHandle } from '@/components/SongsPanel';
import type { BiblePanelHandle } from '@/components/bible/BiblePanel';
import { isGuest } from '@/lib/role';
import {
  remoteApi,
  getControlId,
  resetControlId,
  getLease,
  isHomeControlId,
  controlIdHeldElsewhere,
  announceControlId,
  httpStatus,
  RemoteCodeInfo,
  RemotePair,
  RemoteCommand,
  RemoteCommandType,
  PanelResult,
} from '@/lib/remote';

// Control-window side of phone remote control: one sequential long-poll loop
// per window that runs phone commands through the existing panel handles and
// acks the result back, plus the pairing state/actions for the PairPanel.

export interface RemoteToast { id: number; text: string; ok: boolean }

export interface RemoteControlState {
  available: boolean; // false until the first successful poll; false again on 404 (old backend)
  online: boolean; // last poll succeeded
  code: RemoteCodeInfo | null;
  pairs: RemotePair[];
  notice: string;
  error: string; // last pairing-action error (e.g. rate limited)
}

export interface UseRemoteControlOptions {
  enabled: boolean; // role is worship | media | admin
  songsRef: RefObject<SongsPanelHandle>;
  bibleRef: RefObject<BiblePanelHandle>;
}

export interface RemoteControl {
  state: RemoteControlState;
  toast: RemoteToast | null;
  requestCode: (rotate?: boolean) => Promise<void>;
  cancelCode: () => Promise<void>;
  unpairPhone: (pairId: number) => Promise<void>;
}

const EXEC_MAX_AGE_MS = 8000;
const COMMAND_CAP_MS = 4500;
const BACKOFF = [1000, 2000, 5000];
const POLL_WAIT_S = 20;
const TOAST_MS = 4000;
const EXEC_KEY = 'sat-remote-executed';
const EXEC_KEEP = 200;

const LABELS: Record<RemoteCommandType, string> = {
  'song.live': 'Send live',
  'song.next': 'Next song',
  'song.prev': 'Previous song',
  'song.clear': 'Clear to black',
  'queue.add': 'Add to queue',
  'queue.remove': 'Remove from queue',
  'bible.send': 'Send verse',
  'bible.step': 'Step verse',
  'bible.clear': 'Clear scripture',
  'display.scroll': 'Scroll',
  'display.zoom': 'Zoom',
  'display.split': 'Split screen',
};

const INITIAL_STATE: RemoteControlState = {
  available: false,
  online: false,
  code: null,
  pairs: [],
  notice: '',
  error: '',
};

// Resolves after ms, or early when the signal aborts.
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}

// Races p against a timer so one stuck command can't stall the queue.
function withCap(p: Promise<PanelResult>, ms: number): Promise<PanelResult> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const timer = new Promise<PanelResult>((resolve) => {
    t = setTimeout(() => resolve({ ok: false, message: 'Took too long' }), ms);
  });
  return Promise.race([p, timer]).finally(() => { if (t) clearTimeout(t); });
}

function loadExecuted(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = sessionStorage.getItem(EXEC_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').slice(-EXEC_KEEP) : [];
  } catch {
    return [];
  }
}

function saveExecuted(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try { sessionStorage.setItem(EXEC_KEY, JSON.stringify(ids)); } catch {}
}

export function useRemoteControl(opts: UseRemoteControlOptions): RemoteControl {
  const { enabled, songsRef, bibleRef } = opts;
  const [state, setState] = useState<RemoteControlState>(INITIAL_STATE);
  const [toast, setToast] = useState<RemoteToast | null>(null);
  const controlIdRef = useRef('');
  // Latest scrubber drag step applied (see display.scroll below).
  const scrubSeqRef = useRef<{ d: string; n: number }>({ d: '', n: 0 });
  const leaseRef = useRef('');
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ensureIds = useCallback(() => {
    if (!controlIdRef.current) controlIdRef.current = getControlId();
    if (!leaseRef.current) leaseRef.current = getLease();
  }, []);

  const showToast = useCallback((cmd: RemoteCommand, res: PanelResult) => {
    const label = LABELS[cmd.type] || cmd.type;
    setToast({
      id: Date.now(),
      text: `${cmd.from || 'Phone'}: ${label}${res.message ? ' — ' + res.message : ''}`,
      ok: res.ok,
    });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  const runCommand = useCallback(async (cmd: RemoteCommand): Promise<PanelResult> => {
    const args = (cmd.args && typeof cmd.args === 'object') ? cmd.args : {};
    const songs = songsRef.current;
    const bible = bibleRef.current;
    switch (cmd.type) {
      case 'song.live':
        if (!songs) return { ok: false, message: 'Not ready' };
        if (!args.song_id) return { ok: false, message: 'Missing song' };
        return songs.sendSongLive(String(args.song_id));
      case 'song.next':
        if (!songs) return { ok: false, message: 'Not ready' };
        return songs.queueStep(1);
      case 'song.prev':
        if (!songs) return { ok: false, message: 'Not ready' };
        return songs.queueStep(-1);
      case 'song.clear':
        if (!songs) return { ok: false, message: 'Not ready' };
        return songs.clearLive();
      case 'queue.add':
        if (!songs) return { ok: false, message: 'Not ready' };
        if (!args.song_id) return { ok: false, message: 'Missing song' };
        return songs.queueAdd(String(args.song_id));
      case 'queue.remove': {
        if (!songs) return { ok: false, message: 'Not ready' };
        const itemId = Number(args.queue_item_id);
        if (!Number.isFinite(itemId)) return { ok: false, message: 'Missing queue item' };
        return songs.queueRemove(itemId);
      }
      case 'bible.send': {
        if (!bible) return { ok: false, message: 'Not ready' };
        const reference = String(args.reference || '').trim();
        if (!reference) return { ok: false, message: 'Missing reference' };
        const target = args.target === 'wall' || args.target === 'display' ? args.target : 'auto';
        return bible.lookupAndSend(reference, target);
      }
      case 'bible.step':
        if (!bible) return { ok: false, message: 'Not ready' };
        return bible.step(args.dir === -1 ? -1 : 1, args.send !== false);
      case 'bible.clear':
        if (!bible) return { ok: false, message: 'Not ready' };
        return bible.clear();
      case 'display.scroll': {
        if (!songs) return { ok: false, message: 'Not ready' };
        // Which split-screen pane (0 = top); older phones send none.
        const pane = Number.isInteger(args.pane) && (args.pane as number) >= 0 && (args.pane as number) < 8 ? (args.pane as number) : 0;
        // Scrubber: absolute `to` (0–1), or `query` to read the position.
        if (args.query === true) return songs.scrollTo(null, pane);
        if (Number.isInteger(args.block) && (args.block as number) >= 0) return songs.scrollToSection(args.block as number, pane);
        if (typeof args.to === 'number' && Number.isFinite(args.to)) {
          // Scrubber drags pipeline two commands; drop one that arrives after
          // a newer one from the same drag (keeps the display on the latest).
          const d = typeof args.d === 'string' ? args.d : '';
          const n = typeof args.n === 'number' ? args.n : 0;
          if (d) {
            const last = scrubSeqRef.current;
            if (last.d === d && n <= last.n) return { ok: true, message: 'Superseded' };
            scrubSeqRef.current = { d, n };
          }
          return songs.scrollTo(args.to, pane);
        }
        return songs.scroll(args.dir === -1 ? -1 : 1, args.amount === 'page' ? 'page' : 'step', pane);
      }
      case 'display.split':
        if (!songs) return { ok: false, message: 'Not ready' };
        return songs.split(args.action === 'remove' ? 'remove' : 'add');
      case 'display.zoom':
        if (!songs) return { ok: false, message: 'Not ready' };
        return songs.zoom({
          delta: typeof args.delta === 'number' ? args.delta : undefined,
          value: typeof args.value === 'number' ? args.value : undefined,
        });
      default:
        return { ok: false, message: 'Unknown command' };
    }
  }, [songsRef, bibleRef]);

  // Executor loop: strictly sequential, promise-chained (no polling timer).
  useEffect(() => {
    if (!enabled || isGuest()) return;
    const ac = new AbortController();
    controlIdRef.current = getControlId();
    leaseRef.current = getLease(); // per tab, survives reloads (see lib/remote)
    // Answer duplicated tabs asking whether this id is taken.
    const stopAnnouncing = announceControlId(() => controlIdRef.current);

    const executedList = loadExecuted();
    const executed = new Set(executedList);
    const remember = (id: string) => {
      if (executed.has(id)) return;
      executed.add(id);
      executedList.push(id);
      while (executedList.length > EXEC_KEEP) executed.delete(executedList.shift() as string);
      saveExecuted(executedList);
    };

    // Retry waits end early when the page comes back into view (laptop woken,
    // window un-minimised): background tabs get their timers slowed, and
    // phones show "offline" for as long as this window isn't polling.
    let wake: (() => void) | null = null;
    const sleepOrWake = (ms: number) => new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      function done() { clearTimeout(t); wake = null; ac.signal.removeEventListener('abort', done); resolve(); }
      wake = done;
      ac.signal.addEventListener('abort', done, { once: true });
    });
    const onVisible = () => { if (document.visibilityState === 'visible') wake?.(); };
    const onOnline = () => wake?.();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);

    const run = async () => {
      // A duplicated tab carries this tab's id + lease: become independent.
      if (await controlIdHeldElsewhere(controlIdRef.current)) {
        controlIdRef.current = resetControlId();
        leaseRef.current = getLease();
      }
      if (ac.signal.aborted) return;
      let fails = 0;
      // A just-closed/reloaded page can hold the home id's lease for ~10s;
      // keep retrying it (so its phones stay paired) before giving up.
      let conflictSince = 0;
      let lastQueueVersion = -1;
      let republished = false;
      // The first poll returns at once so the Pair phone control appears
      // immediately instead of after a full long-poll wait.
      let first = true;
      while (!ac.signal.aborted) {
        try {
          const r = await remoteApi.poll(controlIdRef.current, leaseRef.current, first ? 0 : POLL_WAIT_S, ac.signal);
          first = false;
          if (ac.signal.aborted) break;
          fails = 0;
          conflictSince = 0;
          setState((s) => ({
            ...s,
            available: true,
            online: true,
            code: r.code,
            pairs: r.pairs || [],
            notice: r.notice || '',
          }));
          for (const cmd of r.commands || []) { // server returns them in seq order
            if (ac.signal.aborted) break;
            let res: PanelResult;
            if (executed.has(cmd.id)) {
              res = { ok: true, message: 'Already done' };
            } else if (cmd.age_ms > EXEC_MAX_AGE_MS) {
              res = { ok: false, message: 'Expired' };
            } else {
              res = await withCap(runCommand(cmd), COMMAND_CAP_MS)
                .catch((e: any) => ({ ok: false, message: String(e?.message || e) }));
              remember(cmd.id);
              // A position query (phone opening/switching song) changes nothing on screen.
              const isQuery = cmd.type === 'display.scroll' && (cmd.args as any)?.query === true;
              // (queries change nothing on screen, so no toast)
              if (!isQuery) showToast(cmd, res);
            }
            await remoteApi.ack(controlIdRef.current, leaseRef.current, cmd.seq, res.ok, res.message).catch(() => {});
          }
          if (lastQueueVersion !== -1 && r.queue_version !== lastQueueVersion) songsRef.current?.refreshQueue();
          lastQueueVersion = r.queue_version;
          // Backend restarted (live state lost): re-publish our live song once.
          if (r.live_updated_at === 0 && !republished) {
            songsRef.current?.republishLive();
            republished = true;
          }
          if (r.live_updated_at !== 0) republished = false;
        } catch (err) {
          if (ac.signal.aborted) break;
          const st = httpStatus(err);
          if (st === 409) {
            // Another lease holds this id. For the browser's home id that is
            // usually the page we replaced (reload / reopen) and it frees up
            // within ~10s, so wait for it — taking a new id would orphan every
            // paired phone. Otherwise (or if it never frees) become independent.
            const now = Date.now();
            if (!conflictSince) conflictSince = now;
            if (isHomeControlId(controlIdRef.current) && now - conflictSince < 20000) {
              setState((s) => ({ ...s, online: false }));
              await sleep(2000, ac.signal);
              continue;
            }
            conflictSince = 0;
            controlIdRef.current = resetControlId();
            leaseRef.current = getLease();
            setState((s) => ({ ...s, pairs: [], code: null }));
            continue;
          }
          if (st === 404) {
            // Old backend without /remote routes: stay quiet, check again later.
            setState((s) => ({ ...s, available: false, online: false }));
            await sleep(60000, ac.signal);
            continue;
          }
          if (st === 403) {
            setState((s) => ({ ...s, available: false }));
            break;
          }
          setState((s) => ({ ...s, online: false }));
          await sleepOrWake(BACKOFF[Math.min(fails++, BACKOFF.length - 1)]);
        }
      }
    };
    run();
    return () => {
      ac.abort();
      stopAnnouncing();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [enabled, runCommand, showToast, songsRef]);

  const requestCode = useCallback(async (rotate = false) => {
    if (isGuest()) return;
    ensureIds();
    try {
      const code = await remoteApi.issueCode(controlIdRef.current, leaseRef.current, rotate);
      setState((s) => ({ ...s, code, error: '', pairs: rotate ? [] : s.pairs }));
    } catch (err: any) {
      if (httpStatus(err) === 429) {
        const retry = Number(err?.response?.data?.retry_after) || 300;
        setState((s) => ({ ...s, error: `Too many wrong attempts — try again in ${Math.ceil(retry / 60)} min` }));
      } else {
        setState((s) => ({ ...s, error: 'Could not create a code' }));
      }
    }
  }, [ensureIds]);

  const cancelCode = useCallback(async () => {
    if (isGuest()) return;
    ensureIds();
    setState((s) => ({ ...s, code: null }));
    await remoteApi.cancelCode(controlIdRef.current, leaseRef.current).catch(() => {});
  }, [ensureIds]);

  const unpairPhone = useCallback(async (pairId: number) => {
    if (isGuest()) return;
    ensureIds();
    try {
      await remoteApi.unpairPhone(controlIdRef.current, leaseRef.current, pairId);
      setState((s) => ({ ...s, pairs: s.pairs.filter((p) => p.id !== pairId), error: '' }));
    } catch {
      setState((s) => ({ ...s, error: 'Could not unpair that phone' }));
    }
  }, [ensureIds]);

  return { state, toast, requestCode, cancelCode, unpairPhone };
}
