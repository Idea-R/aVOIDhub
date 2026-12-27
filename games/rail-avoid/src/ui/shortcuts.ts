/** Shared command convention: C continues, Enter activates focus, Escape backs out.
 * Letter shortcuts never consume browser combinations, typing, or auto-repeat. */
import { el, isTypingTarget, setAttr } from './dom';
import './shortcuts.css';

export function commandKey(e: KeyboardEvent): string | null {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return null;
  return e.key.toLowerCase();
}

export function withHotkey(button: HTMLButtonElement, key: string): HTMLButtonElement {
  button.setAttribute('aria-keyshortcuts', key);
  // the tooltip only adds the key, so on touch there is none
  worded(button, 'title', `${button.getAttribute('data-keys-aria-label') ?? button.getAttribute('aria-label') ?? button.textContent} (${key})`, '');
  button.append(el('kbd', { class: 'rv-command-key', text: key, 'aria-hidden': 'true' }));
  return button;
}

/** An instruction in both wordings; CSS shows the one that suits the primary pointer, so a tablet that gains a
 * keyboard and trackpad switches live. Key handlers never depend on it. */
export function hint(keys: string, touch: string): HTMLElement {
  return el('span', { class: 'rv-input-hint' }, el('span', { class: 'rv-for-keys', text: keys }), el('span', { class: 'rv-for-touch', text: touch }));
}

/** The same choice for text that is rewritten as the game updates. */
export function say(keys: string, touch: string): string {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? touch : keys;
}

/** The same choice for an accessible name or tooltip, which CSS cannot switch; '' leaves the attribute off. Both wordings
 * stay on the element, so one listener can switch whatever is on the page and removed elements leave nothing behind. */
export function worded<T extends Element>(node: T, attr: 'aria-label' | 'title', keys: string, touch: string): T {
  setAttr(node, `data-keys-${attr}`, keys);
  setAttr(node, `data-touch-${attr}`, touch);
  setAttr(node, attr, say(keys, touch) || null);
  return node;
}
const coarse = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
coarse?.addEventListener?.('change', () => {
  for (const attr of ['aria-label', 'title'] as const) {
    for (const n of document.querySelectorAll(`[data-keys-${attr}]`)) worded(n, attr, n.getAttribute(`data-keys-${attr}`) ?? '', n.getAttribute(`data-touch-${attr}`) ?? '');
  }
});

/** Touch version of an instruction written for mouse and keyboard (the tutorial tips come from the simulation). */
export function touchWording(text: string): string {
  return text
    .replace(/Press D to detach the rear car/, 'Tap the rear car, then Detach from here,')
    .replace('press Space on impact', 'tap again on impact').replace('X departs', 'Depart now leaves').replace('rear cars (D)', 'rear cars')
    .replace(/\bClick\b/g, 'Tap').replace(/\bclick\b/g, 'tap');
}
