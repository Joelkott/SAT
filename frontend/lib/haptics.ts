'use client';

// Subtle haptic ticks, best effort. Order of preference:
//   1. A native wrapper bridge, if the page runs inside one (Capacitor Haptics,
//      a WKWebView `haptics` message handler, or a custom window.SATHaptics).
//   2. navigator.vibrate — Android Chrome/Firefox/Samsung Internet.
//   3. iOS Safari 18+: toggling a hidden <input type="checkbox" switch> plays
//      the system "selection" haptic. iOS has no vibrate API, so this is the
//      only web route; it may not fire outside a direct touch.
// Every path fails silently: haptics are a nicety, never required.

export type HapticStrength = 'light' | 'medium';

interface NativeBridge {
  tick?: (strength: HapticStrength) => void;
}

let iosSwitch: HTMLLabelElement | null = null;
let lastTick = 0;
const MIN_GAP_MS = 35; // the motor can't render ticks closer than this anyway

function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function iosTick() {
  if (!iosSwitch) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    label.appendChild(input);
    label.setAttribute('aria-hidden', 'true');
    label.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;left:-10px;top:0';
    document.body.appendChild(label);
    iosSwitch = label;
  }
  iosSwitch.click();
}

export function hapticTick(strength: HapticStrength = 'light') {
  if (typeof window === 'undefined') return;
  const now = performance.now();
  if (now - lastTick < MIN_GAP_MS) return;
  lastTick = now;
  try {
    const w = window as any;
    const bridge: NativeBridge | undefined = w.SATHaptics;
    if (bridge?.tick) { bridge.tick(strength); return; }
    const cap = w.Capacitor?.Plugins?.Haptics;
    if (cap?.impact) { cap.impact({ style: strength === 'light' ? 'LIGHT' : 'MEDIUM' }); return; }
    const wk = w.webkit?.messageHandlers?.haptics;
    if (wk) { wk.postMessage({ strength }); return; }
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(strength === 'light' ? 6 : 14);
      return;
    }
    if (isIOS()) iosTick();
  } catch {
    // Never let haptics break a gesture.
  }
}
