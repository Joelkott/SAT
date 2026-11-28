import api from '@/lib/api';

// Shared frontend contract for phone pairing / remote control and the
// published live song. The control window (laptop) holds a lease and long-polls
// for commands; a paired phone submits commands with its X-Pair-Token.

// ===== Types =====

export type RemoteCommandType =
  | 'song.live' | 'song.next' | 'song.prev' | 'song.clear'
  | 'queue.add' | 'queue.remove'
  | 'bible.send' | 'bible.step' | 'bible.clear'
  | 'display.scroll' | 'display.zoom' | 'display.split';

export interface RemoteCommand { seq: number; id: string; type: RemoteCommandType; args: any; age_ms: number; from: string }
export interface RemotePair { id: number; label: string; username: string; role: string; created_at: string; last_seen_at: string }
export interface RemoteCodeInfo { code: string; expires_at: number }
export interface ControlPollResponse { commands: RemoteCommand[]; pairs: RemotePair[]; code: RemoteCodeInfo | null; notice: string; queue_version: number; live_updated_at: number }
export interface RemoteCapabilities { songs: boolean; display: boolean; wall: boolean }
export interface PairStatus { paired: boolean; control_online: boolean; control_label: string; capabilities: RemoteCapabilities }
export interface ClaimResponse { pair_token: string; control_label: string; capabilities: RemoteCapabilities }
export type CommandStatus = 'done' | 'error' | 'offline' | 'timeout';
export interface CommandResult { status: CommandStatus; message?: string }
export interface LiveSongInfo { id: string; title: string; language: string }
export interface LiveBibleColumn { abbreviation: string; reference: string; text: string }
/** Scripture on screen (or earlier, in bible_history). target: which output. */
export interface LiveBible { reference: string; target: 'display' | 'wall'; columns: LiveBibleColumn[] | null; at: number }
export interface LiveSongState {
  version: number; song: LiveSongInfo | null; cleared: boolean; source: { role: string; username: string } | null; updated_at: number; queue_version: number;
  /** Scripture on screen now (null = none) and the passages before it, newest first. */
  bible?: LiveBible | null; bible_history?: LiveBible[] | null;
}
export interface PanelResult { ok: boolean; message?: string }
// Empty object ({}) when there is no fresh ping for this account.
export interface SongPing { id?: string; song_id?: string; title?: string; from_role?: string; from_user?: string; created_at?: number }

// ===== Id helpers =====

// Backend validates ids against ^[A-Za-z0-9_-]{16,64}$.
function randomId(prefix: string, bytes = 16): string {
  const buf = new Uint8Array(bytes);
  const c: Crypto | undefined = typeof crypto !== 'undefined' ? crypto : undefined;
  if (c?.getRandomValues) {
    c.getRandomValues(buf);
  } else {
    for (let i = 0; i < bytes; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  let hex = '';
  for (let i = 0; i < buf.length; i++) hex += buf[i].toString(16).padStart(2, '0');
  return `${prefix}${hex}`;
}

// Control window identity. Phones pair to a control id, so it must outlive
// reloads, back/forward navigation and closing + reopening the page — or every
// paired phone is orphaned ("control window offline" forever).
//  - sessionStorage: this tab's id + lease (survive reload / back-forward).
//  - localStorage:   the browser's "home" id, reclaimed by a new tab once the
//                    old one is gone, so reopening the page keeps its phones.
const CONTROL_ID_KEY = 'sat-control-id';
const HOME_CONTROL_ID_KEY = 'sat-control-home';
const LEASE_KEY = 'sat-control-lease';
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** A fresh id (and lease) for this tab only — e.g. a duplicated tab. */
export function resetControlId(): string {
  const id = randomId('ctl_');
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.setItem(CONTROL_ID_KEY, id);
      sessionStorage.setItem(LEASE_KEY, randomId('lease_'));
    } catch {}
  }
  return id;
}

export function getControlId(): string {
  if (typeof window !== 'undefined') {
    try {
      const mine = sessionStorage.getItem(CONTROL_ID_KEY);
      if (mine && ID_RE.test(mine)) return mine;
      let home = localStorage.getItem(HOME_CONTROL_ID_KEY);
      if (!home || !ID_RE.test(home)) {
        home = randomId('ctl_');
        localStorage.setItem(HOME_CONTROL_ID_KEY, home);
      }
      sessionStorage.setItem(CONTROL_ID_KEY, home);
      return home;
    } catch {}
  }
  return randomId('ctl_');
}

/** True when this tab is using the browser's long-lived control id. */
export function isHomeControlId(id: string): boolean {
  try { return typeof window !== 'undefined' && localStorage.getItem(HOME_CONTROL_ID_KEY) === id; } catch { return false; }
}

/** This tab's lease: kept across reloads so a reload isn't a "second window". */
export function getLease(): string {
  if (typeof window !== 'undefined') {
    try {
      const l = sessionStorage.getItem(LEASE_KEY);
      if (l && ID_RE.test(l)) return l;
      const n = randomId('lease_');
      sessionStorage.setItem(LEASE_KEY, n);
      return n;
    } catch {}
  }
  return randomId('lease_');
}

/** "Duplicate tab" copies sessionStorage, so two live tabs could share an id
 *  and lease. Ask the other tabs; if one already holds `id`, the caller must
 *  take a fresh one. Resolves within ~200ms. */
export function controlIdHeldElsewhere(id: string): Promise<boolean> {
  if (typeof BroadcastChannel === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    const ch = new BroadcastChannel('sat-control-ids');
    const done = (v: boolean) => { clearTimeout(t); ch.close(); resolve(v); };
    ch.onmessage = (e) => { if (e.data?.held === id) done(true); };
    const t = setTimeout(() => done(false), 200);
    ch.postMessage({ who: id });
  });
}

/** Answer other tabs' controlIdHeldElsewhere() for the id this tab holds. */
export function announceControlId(getId: () => string): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const ch = new BroadcastChannel('sat-control-ids');
  ch.onmessage = (e) => { if (e.data?.who && e.data.who === getId()) ch.postMessage({ held: e.data.who }); };
  return () => ch.close();
}

export function newLease(): string {
  return randomId('lease_');
}

export function newCommandId(): string {
  const c: Crypto | undefined = typeof crypto !== 'undefined' ? crypto : undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return randomId('cmd_', 12);
}

// ===== Pair token (phone side, localStorage) =====

export const PAIR_KEY = 'sat-pair';

export function getPairToken(): string | null {
  if (typeof window === 'undefined') return null;
  try { return localStorage.getItem(PAIR_KEY); } catch { return null; }
}

export function setPairToken(t: string): void {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(PAIR_KEY, t); } catch {}
}

export function clearPairToken(): void {
  if (typeof window === 'undefined') return;
  try { localStorage.removeItem(PAIR_KEY); } catch {}
}

function pairHeaders(token: string) {
  return { 'X-Pair-Token': token };
}

// ===== Error helpers =====

export function errorCode(err: any): string | undefined {
  return err?.response?.data?.code;
}

export function httpStatus(err: any): number | undefined {
  return err?.response?.status;
}

// ===== API clients =====

const LONG_POLL_TIMEOUT = 25000;
const SUBMIT_TIMEOUT = 9000;

export const remoteApi = {
  issueCode: async (controlId: string, lease: string, rotate = false): Promise<RemoteCodeInfo> => {
    const response = await api.post<RemoteCodeInfo>('/remote/control/code', { control_id: controlId, lease, rotate });
    return response.data;
  },

  cancelCode: async (controlId: string, lease: string): Promise<void> => {
    await api.delete('/remote/control/code', { params: { control_id: controlId, lease } });
  },

  poll: async (controlId: string, lease: string, wait: number, signal?: AbortSignal): Promise<ControlPollResponse> => {
    const response = await api.get<ControlPollResponse>('/remote/control/poll', {
      params: { control_id: controlId, lease, wait },
      timeout: LONG_POLL_TIMEOUT,
      signal,
    });
    return response.data;
  },

  ack: async (controlId: string, lease: string, seq: number, ok: boolean, message?: string): Promise<void> => {
    await api.post('/remote/control/ack', { control_id: controlId, lease, seq, ok, message });
  },

  unpairPhone: async (controlId: string, lease: string, pairId: number): Promise<void> => {
    await api.delete(`/remote/control/pairs/${pairId}`, { params: { control_id: controlId, lease } });
  },

  claim: async (code: string, label?: string): Promise<ClaimResponse> => {
    const response = await api.post<ClaimResponse>('/remote/pair', { code, label });
    return response.data;
  },

  unpair: async (token: string): Promise<void> => {
    await api.delete('/remote/pair', { headers: pairHeaders(token) });
  },

  status: async (token: string, signal?: AbortSignal): Promise<PairStatus> => {
    const response = await api.get<PairStatus>('/remote/pair/status', { headers: pairHeaders(token), signal });
    return response.data;
  },

  submit: async (token: string, cmd: { id: string; type: RemoteCommandType; args?: any }): Promise<CommandResult> => {
    const response = await api.post<CommandResult>('/remote/commands', cmd, {
      headers: pairHeaders(token),
      timeout: SUBMIT_TIMEOUT,
    });
    return response.data;
  },
};

export const liveSongApi = {
  publish: async (
    body: { song_id: string; title: string; language: string } | { cleared: true }
  ): Promise<LiveSongState> => {
    const response = await api.post<LiveSongState>('/live/song', body);
    return response.data;
  },

  /** Report the scripture now on screen (or cleared) so phones can show it. */
  publishBible: async (
    body: { reference: string; target: 'display' | 'wall'; columns: LiveBibleColumn[] } | { cleared: true }
  ): Promise<void> => {
    await api.post('/live/bible', body);
  },

  state: async (since: number, wait: number, signal?: AbortSignal): Promise<LiveSongState> => {
    const response = await api.get<LiveSongState>('/live/state', {
      params: { since, wait },
      timeout: LONG_POLL_TIMEOUT,
      signal,
    });
    return response.data;
  },
};

// Phone viewer -> other accounts' control windows: "look at this song".
export const songPingApi = {
  send: async (songId: string, title: string): Promise<SongPing> =>
    (await api.post<SongPing>('/live/song-ping', { song_id: songId, title })).data,
  latest: async (): Promise<SongPing> => (await api.get<SongPing>('/live/song-ping')).data,
};
