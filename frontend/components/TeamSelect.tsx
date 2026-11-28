'use client';

import { KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { CheckIcon, ChevronDownIcon } from '@/components/icons';

export interface TeamOption {
  value: string;
  label: string;
  hint?: string;
}

interface TeamSelectProps {
  id?: string;
  /** id of the visible <label>, so screen readers announce "Team". */
  labelId?: string;
  value: string;
  options: TeamOption[];
  placeholder: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}

// A styled replacement for <select>: the native option list is drawn by the
// OS (square corners, small rows on desktop), so it can't be themed. This is
// a listbox with large rounded rows and full keyboard support
// (↑ ↓ Home End to move, Enter/Space to pick, Esc to close, type a letter to jump).
export default function TeamSelect({ id, labelId, value, options, placeholder, onChange, autoFocus }: TeamSelectProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;

  useEffect(() => { if (autoFocus) buttonRef.current?.focus(); }, [autoFocus]);

  // Close on a tap/click anywhere outside.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  useEffect(() => { if (open) listRef.current?.focus(); }, [open]);

  const openList = () => {
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };
  const pick = (i: number) => {
    onChange(options[i].value);
    setOpen(false);
    buttonRef.current?.focus();
  };

  const onButtonKey = (e: KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      openList();
    }
  };
  const onListKey = (e: KeyboardEvent) => {
    const last = options.length - 1;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(last, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(last); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(active); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); buttonRef.current?.focus(); }
    else if (e.key === 'Tab') setOpen(false);
    else if (/^[a-z]$/i.test(e.key)) {
      const i = options.findIndex((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase()));
      if (i >= 0) setActive(i);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={labelId ? `${labelId} ${id}` : undefined}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onButtonKey}
        className={`w-full min-h-12 pl-4 pr-3 flex items-center justify-between gap-3 bg-surface-input text-left border rounded-xl cursor-pointer transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40
          ${open ? 'border-accent' : 'border-edge hover:border-edge-strong focus:border-accent'}`}
      >
        <span className={selected ? 'text-ink' : 'text-ink-mute'}>{selected ? selected.label : placeholder}</span>
        <ChevronDownIcon className={`w-4 h-4 text-ink-mute shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={labelId ?? id}
          aria-activedescendant={`${listId}-${active}`}
          onKeyDown={onListKey}
          className="absolute z-30 left-0 right-0 mt-2 p-1.5 rounded-xl border border-edge bg-surface-raised shadow-xl shadow-black/40 focus:outline-none fade-swap"
        >
          {options.map((o, i) => {
            const isSel = o.value === value;
            const isAct = i === active;
            return (
              <li
                key={o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={isSel}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(i)}
                className={`min-h-12 px-3 py-2 rounded-lg flex items-center justify-between gap-3 cursor-pointer select-none transition-colors duration-100
                  ${isAct ? 'bg-surface-hover' : ''} ${isSel ? 'text-accent-hover font-semibold' : 'text-ink'}`}
              >
                <span className="min-w-0">
                  <span className="block">{o.label}</span>
                  {o.hint && <span className="block text-xs font-normal text-ink-mute mt-0.5">{o.hint}</span>}
                </span>
                {isSel && <CheckIcon className="w-4 h-4 shrink-0" />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
