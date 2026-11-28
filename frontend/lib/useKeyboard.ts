'use client';

import { useEffect, useState } from 'react';

export interface KeyboardState {
  /** px of the layout viewport the on-screen keyboard covers (iOS Safari,
   *  Android without resizes-content). 0 when the page was resized instead. */
  inset: number;
  /** Height of what's actually visible (visual viewport), px. */
  visibleHeight: number;
  /** A text field is focused on a touch device — the keyboard is (about to be) up. */
  typing: boolean;
}

const MIN_KEYBOARD_PX = 80; // ignore toolbar show/hide wobble

function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  const t = (el as HTMLInputElement).type;
  return !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(t);
}

/** Tracks the on-screen keyboard so bottom sheets can sit above it and fixed
 *  bars can step aside while the user types. */
export function useKeyboard(): KeyboardState {
  const [state, setState] = useState<KeyboardState>({ inset: 0, visibleHeight: 0, typing: false });

  useEffect(() => {
    const vv = window.visualViewport;
    const touch = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const update = () => {
      const visibleHeight = vv ? vv.height : window.innerHeight;
      const raw = vv ? window.innerHeight - vv.height - vv.offsetTop : 0;
      const inset = raw > MIN_KEYBOARD_PX ? Math.round(raw) : 0;
      const typing = touch && isTextField(document.activeElement);
      setState((s) =>
        s.inset === inset && s.visibleHeight === Math.round(visibleHeight) && s.typing === typing
          ? s
          : { inset, visibleHeight: Math.round(visibleHeight), typing }
      );
    };
    // focusout fires before focus lands elsewhere; re-check next frame.
    const later = () => requestAnimationFrame(update);
    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', later);
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', later);
    };
  }, []);

  return state;
}
