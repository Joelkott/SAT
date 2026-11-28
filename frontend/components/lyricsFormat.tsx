'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { displayConfigApi } from '@/lib/api';
import { parseSections } from '@/lib/sections';

// Lyrics support one inline format: **bold**. Stored as plain text markers so
// the backend, search, and ProPresenter pipelines stay untouched.

const BOLD_RE = /(\*\*[^*][\s\S]*?\*\*)/g;

/** Render lyric text with **bold** segments as <strong>. */
export function FormattedLyrics({ text }: { text?: string | null }) {
  const parts = (text || '').split(BOLD_RE);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('**') && p.endsWith('**') && p.length > 4 ? (
          <strong key={i} className="font-bold">
            {p.slice(2, -2)}
          </strong>
        ) : (
          p
        )
      )}
    </>
  );
}

/** Remove bold markers (for snippets, search previews). */
export function stripBold(text?: string | null): string {
  return (text || '').replace(/\*\*([^*][\s\S]*?)\*\*/g, '$1');
}

/** Toggle **bold** around the selection of a textarea value. With no
 *  selection, inserts a marker pair and puts the caret inside so subsequent
 *  typing is bold. Returns the new value and selection range. */
export function toggleBold(value: string, start: number, end: number): { value: string; start: number; end: number } {
  const sel = value.slice(start, end);
  if (sel) {
    if (sel.startsWith('**') && sel.endsWith('**') && sel.length >= 4) {
      const inner = sel.slice(2, -2);
      return { value: value.slice(0, start) + inner + value.slice(end), start, end: start + inner.length };
    }
    if (value.slice(Math.max(0, start - 2), start) === '**' && value.slice(end, end + 2) === '**') {
      return { value: value.slice(0, start - 2) + sel + value.slice(end + 2), start: start - 2, end: start - 2 + sel.length };
    }
    return { value: value.slice(0, start) + '**' + sel + '**' + value.slice(end), start, end: end + 4 };
  }
  return { value: value.slice(0, start) + '****' + value.slice(start), start: start + 2, end: start + 2 };
}

/** Apply a bold toggle directly to a textarea element and return its new value. */
export function toggleBoldInTextarea(el: HTMLTextAreaElement): string {
  const r = toggleBold(el.value, el.selectionStart ?? 0, el.selectionEnd ?? 0);
  el.value = r.value;
  el.setSelectionRange(r.start, r.end);
  return r.value;
}

/** Site-wide lyric spacing (server-stored, polled so every machine follows
 *  changes within seconds). Indic scripts get +0.3 line-height for conjuncts. */
export function useLyricSpacing(): { line: number; paragraph: number } {
  const [spacing, setSpacing] = useState({ line: 1.6, paragraph: 1.0 });
  useEffect(() => {
    let alive = true;
    const tick = () =>
      displayConfigApi
        .get()
        .then((c) => {
          if (!alive) return;
          setSpacing({
            line: c.line_spacing || 1.6,
            paragraph: c.paragraph_spacing ?? 1.0,
          });
        })
        .catch(() => {});
    tick();
    const id = setInterval(tick, 10000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return spacing;
}

export const INDIC_EXTRA = 0.3;

/** Background behind a highlighted section (display + laptop preview).
 *  White text on this stays far above WCAG AAA contrast (~17:1). */
export const SECTION_HIGHLIGHT_BG = 'rgba(255, 255, 255, 0.09)';
const HL_PAD_EM = 0.3; // breathing room around the highlighted text

/** Render lyrics as section blocks so the gap between sections (blank lines in
 *  the source) is controlled by paragraphSpacing instead of a literal blank
 *  line. paragraph = 1 reproduces the old single-blank-line look; 0 is flush.
 *
 *  highlightBlock: a section's first block (lib/sections). That section — up
 *  to the next labelled section — gets a soft lighter background. Padding is
 *  offset by equal negative margins, so the text never moves. */
export function LyricBlocks({
  text,
  lineHeight,
  paragraphSpacing,
  highlightBlock = null,
}: {
  text?: string | null;
  lineHeight: number;
  paragraphSpacing: number;
  highlightBlock?: number | null;
}) {
  // Same split as lib/sections.splitBlocks: data-block is the section-jump target.
  const blocks = (text || '').split(/\n{2,}/);
  let hlStart = -1;
  let hlEnd = -1; // exclusive
  if (highlightBlock !== null && highlightBlock >= 0) {
    const secs = parseSections(text);
    const k = secs.findIndex((s) => s.block === highlightBlock);
    if (k >= 0) {
      hlStart = highlightBlock;
      hlEnd = k + 1 < secs.length ? secs[k + 1].block : blocks.length;
    }
  }
  return (
    <>
      {blocks.map((block, i) => {
        const on = i >= hlStart && i < hlEnd;
        const first = i === hlStart;
        const last = i === hlEnd - 1;
        const gap = i === 0 ? 0 : paragraphSpacing;
        const style: CSSProperties = {
          lineHeight,
          marginTop: `${gap}em`,
          // Always present so the highlight fades in/out instead of popping.
          transition: 'background-color 300ms ease',
          backgroundColor: on ? SECTION_HIGHLIGHT_BG : 'transparent',
        };
        if (on) {
          style.marginLeft = style.marginRight = `-${HL_PAD_EM}em`;
          style.paddingLeft = style.paddingRight = `${HL_PAD_EM}em`;
          if (first) {
            style.paddingTop = `${HL_PAD_EM}em`;
            style.marginTop = `${gap - HL_PAD_EM}em`;
          } else {
            // Inner gaps are filled with padding instead of margin so the
            // section reads as one continuous region.
            style.marginTop = 0;
            style.paddingTop = `${gap}em`;
          }
          if (last) {
            style.paddingBottom = `${HL_PAD_EM}em`;
            style.marginBottom = `-${HL_PAD_EM}em`;
          }
          const r = '0.35em';
          style.borderTopLeftRadius = style.borderTopRightRadius = first ? r : 0;
          style.borderBottomLeftRadius = style.borderBottomRightRadius = last ? r : 0;
        }
        return (
          <div key={i} data-block={i} data-highlight={on || undefined} style={style}>
            <FormattedLyrics text={block} />
          </div>
        );
      })}
    </>
  );
}
