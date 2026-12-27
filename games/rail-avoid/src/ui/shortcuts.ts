/** Shared command convention: C continues, Enter activates focus, Escape backs out.
 * Letter shortcuts never consume browser combinations, typing, or auto-repeat. */
import { el, isTypingTarget } from './dom';
import './shortcuts.css';

export function commandKey(e: KeyboardEvent): string | null {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return null;
  return e.key.toLowerCase();
}

export function withHotkey(button: HTMLButtonElement, key: string): HTMLButtonElement {
  button.setAttribute('aria-keyshortcuts', key);
  button.title = `${button.getAttribute('aria-label') ?? button.textContent} (${key})`;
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

/** Touch version of an instruction written for mouse and keyboard (the tutorial tips come from the simulation). */
export function touchWording(text: string): string {
  return text
    .replace(/Press D to detach the rear car/, 'Tap the rear car, then Detach from here,')
    .replace('press Space on impact', 'tap again on impact').replace('X departs', 'Depart now leaves').replace('rear cars (D)', 'rear cars')
    .replace(/\bClick\b/g, 'Tap').replace(/\bclick\b/g, 'tap');
}
