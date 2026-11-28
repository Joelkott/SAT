// Song sections (Verse 1, Chorus, Bridge…) for the phone remote's section jump.
//
// Lyrics are blocks separated by blank lines (same split as LyricBlocks, so a
// block index here is the `data-block` index on the display). The library
// labels a section on the first line of its first block:
//   "1. Lord of eternity"   -> Verse 1        "Ch: Come with Your…" -> Chorus
//   "Ch 2: …" / "Br: …" / "Pre Ch: …" / "Tag: …" / "End: …" / "Intro: …"
// and, less often, a label line on its own: "Chorus", "(Chorus)", "[Verse 2]".
// A block with no label continues the section before it, so it isn't a target.

export interface Section {
  /** Block index in the lyrics (matches data-block on the display). */
  block: number;
  /** Short button label: V1, Ch, Ch2, Br, Pre, Tag… */
  short: string;
  /** Spoken name: "Verse 1", "Chorus 2"… */
  name: string;
  /** First words of the section, label removed (to tell repeats apart). */
  preview: string;
}

/** Must match LyricBlocks' split exactly, or block indexes drift. */
export const splitBlocks = (text?: string | null) => (text || '').split(/\n{2,}/);

const KINDS: Array<[RegExp, string, string]> = [
  [/^pre[\s-]*(?:ch|cho|chorus)$/, 'Pre', 'Pre-chorus'],
  [/^(?:ch|cho|chorus)$/, 'Ch', 'Chorus'],
  [/^(?:br|bridge)$/, 'Br', 'Bridge'],
  [/^(?:v|vs|verse)$/, 'V', 'Verse'],
  [/^tag$/, 'Tag', 'Tag'],
  [/^(?:end|ending)$/, 'End', 'Ending'],
  [/^intro$/, 'Intro', 'Intro'],
  [/^outro$/, 'Outro', 'Outro'],
  [/^interlude$/, 'Int', 'Interlude'],
  [/^(?:ref|refrain)$/, 'Ref', 'Refrain'],
  [/^coda$/, 'Coda', 'Coda'],
  [/^build$/, 'Build', 'Build'],
  [/^vamp$/, 'Vamp', 'Vamp'],
];

function kind(word: string): [string, string] | null {
  const w = word.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const [re, short, name] of KINDS) if (re.test(w)) return [short, name];
  return null;
}

// "1. text" / "12) text"
const NUMBERED = /^\s*(\d{1,2})\s*[.)](?=\s|$)\s*/;
// "Ch: text", "Ch 2: text", "Pre Ch. text", "(Chorus) text", "[Verse 1] text"
const PREFIX = /^\s*[[(]?\s*([A-Za-z][A-Za-z -]{0,11}?)\s*(\d{1,2})?\s*(?:[\])]\s*[:.]?|[:.])(?=\s|$)\s*/;
// A label alone on its line: "Chorus", "Verse 2", "(Bridge)"
const ALONE = /^\s*[[(]?\s*([A-Za-z][A-Za-z -]{0,11}?)\s*(\d{1,2})?\s*[\])]?\s*$/;

const stripBold = (s: string) => s.replace(/\*\*/g, '');

function labelOf(block: string): { short: string; name: string; rest: string } | null {
  const lines = stripBold(block).split('\n');
  const first = lines[0] || '';
  let m = NUMBERED.exec(first);
  if (m) return { short: `V${m[1]}`, name: `Verse ${m[1]}`, rest: first.slice(m[0].length) || lines[1] || '' };
  m = PREFIX.exec(first);
  if (m) {
    const k = kind(m[1]);
    if (k) return { short: k[0] + (m[2] || ''), name: k[1] + (m[2] ? ` ${m[2]}` : ''), rest: first.slice(m[0].length) || lines[1] || '' };
  }
  m = ALONE.exec(first);
  if (m && lines.length > 1) {
    const k = kind(m[1]);
    if (k) return { short: k[0] + (m[2] || ''), name: k[1] + (m[2] ? ` ${m[2]}` : ''), rest: lines[1] || '' };
  }
  return null;
}

function preview(rest: string): string {
  const words = rest.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 4).join(' ') + (words.length > 4 ? '…' : '');
}

/** Sections in song order (repeats included, like a ProPresenter arrangement).
 *  Empty when the song has no labels at all. */
export function parseSections(lyrics?: string | null): Section[] {
  const blocks = splitBlocks(lyrics);
  const out: Section[] = [];
  blocks.forEach((b, i) => {
    if (!b.trim()) return;
    const l = labelOf(b);
    if (l) out.push({ block: i, short: l.short, name: l.name, preview: preview(l.rest) });
  });
  if (!out.length) return out;
  // Unlabelled opening lines still deserve a button, or there's no way back to them.
  const firstText = blocks.findIndex((b) => b.trim());
  if (firstText >= 0 && out[0].block !== firstText) {
    const lines = stripBold(blocks[firstText]).split('\n');
    out.unshift({ block: firstText, short: 'Top', name: 'Start of song', preview: preview(lines[0] || '') });
  }
  return out;
}
