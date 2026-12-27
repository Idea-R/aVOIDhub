/** Tutorial coach-marks: compact cards with a progress-dot row, anchored to HUD elements but always inside the free zone. */
import { el, btn, setText } from './dom';
import { hint, touchWording } from './shortcuts';
import type { UiShared } from './shared';
import type { Rect, Room } from './layout';
import { popIn } from './motion';

export interface Anchor { el: HTMLElement | null; side: 'below' | 'above' }
export interface Tutorial { el: HTMLElement; show(step: number, text: string): void; hide(): void; reposition(): void; visible(): boolean; /** Each frame: step aside while a route choice is open, then resume. */ update(): void }

export const TUTORIAL_STEPS = 10;
/** The junction tip. The route chooser carries the same instruction itself, so this card is never stacked on it. */
const JUNCTION_STEP = 7;

export function createTutorial(ui: UiShared, anchorFor: (step: number) => Anchor, zone: () => Rect | null, room: () => Room | null, choosingRoute: () => boolean, total = TUTORIAL_STEPS): Tutorial {
  const stepEl = el('div', { class: 'rv-coach-step', text: 'Tutorial' });
  const textEl = el('div', { class: 'rv-coach-text' });
  const dots: HTMLElement[] = [];
  const dotsEl = el('div', { class: 'rv-coach-dots', role: 'progressbar', 'aria-valuemin': '1', 'aria-valuemax': String(total) });
  for (let i = 0; i < total; i++) { const d = el('i'); dots.push(d); dotsEl.appendChild(d); }
  const card = el('div', { class: 'rv-coach rv-panel', role: 'note', 'aria-live': 'polite' },
    el('div', { class: 'rv-coach-head' }, stepEl, dotsEl),
    textEl,
    el('div', { class: 'rv-actions' },
      btn('Skip', () => { ui.audio().ui('close'); ui.app.settings.set({ showTutorial: false }); hide(); }, { class: 'rv-small', aria: 'Skip the tutorial' }),
      btn('Got it', () => { ui.audio().ui('click'); dismiss(); }, { class: 'rv-small rv-primary' }),
    ),
  );
  const layer = el('div', { class: 'rv-tutorial-layer' }, card);
  layer.hidden = true;
  let current = -1, currentText = '', fitSig = '';
  /** Tips that arrived while the route chooser was open, shown one at a time afterwards. */
  let waiting: Array<{ step: number; text: string }> = [];

  function show(step: number, text: string): void {
    if (!ui.settings().showTutorial) return;
    if (choosingRoute()) {
      if (step !== JUNCTION_STEP && !waiting.some(w => w.step === step)) waiting = [...waiting, { step, text }].sort((a, b) => a.step - b.step);
      return;
    }
    current = step; currentText = text;
    setText(stepEl, `Tutorial ${Math.min(total, step + 1)} / ${total}`);
    textEl.replaceChildren(hint(text, touchWording(text)));
    dots.forEach((d, i) => { d.classList.toggle('rv-done', i < step); d.classList.toggle('rv-cur', i === step); });
    dotsEl.setAttribute('aria-valuenow', String(step + 1));
    layer.hidden = false; fitSig = '';
    reposition();
    const below = anchorFor(step).side === 'below';
    card.style.transformOrigin = below ? '24px 0' : '24px 100%';
    popIn(card, { scale: 0.8, y: below ? -14 : 14 }, { ease: 'back.out(1.8)', duration: 0.5 });
  }
  function hide(): void { layer.hidden = true; current = -1; waiting = []; }
  function dismiss(): void {
    layer.hidden = true; current = -1;
    const next = waiting.shift();
    if (next) show(next.step, next.text);
  }
  function update(): void {
    if (choosingRoute()) {
      if (layer.hidden) return;
      const held = { step: current, text: currentText };
      layer.hidden = true; current = -1;
      show(held.step, held.text);
    } else if (layer.hidden && waiting.length) dismiss();
  }
  const aside = (on: boolean): void => { layer.classList.toggle('rv-aside', on); };
  function setSmall(on: boolean): void {
    if (layer.classList.contains('rv-small-screen') === on) return;
    layer.classList.toggle('rv-small-screen', on); fitSig = '';
    if (!on) { aside(false); layer.classList.remove('rv-on-deck', 'rv-wide'); card.style.maxHeight = ''; }
  }
  const noticeOver = (x: number, y: number, w: number, h: number): boolean => Array.from(ui.noticeRail.querySelectorAll('.rv-toast:not(.rv-waiting)')).some(n => {
    const b = n.getBoundingClientRect();
    return b.left < x + w && b.right > x && b.top < y + h && b.bottom > y;
  });
  function visible(): boolean { return !layer.hidden; }

  function reposition(): void {
    if (layer.hidden) return;
    const a = anchorFor(current);
    const vw = window.innerWidth, vh = window.innerHeight;
    let z = zone() ?? { left: 8, top: 60, right: vw - 8, bottom: vh - 8 };
    const r = room();
    setSmall(!!r);
    if (r?.lane) z = { ...r.lane, top: r.lane.top + 8, bottom: r.lane.bottom - 4 };
    // a phone's free zone is narrower than the card's preferred width; never push its buttons off screen
    const fit = Math.max(200, Math.floor(z.right - z.left)) + 'px';
    if (card.style.maxWidth !== fit) card.style.maxWidth = fit;
    if (r) {
      // Short screen: spread over the supply figures, then let the words scroll. With no room even for that, step aside
      // until the player closes what they opened.
      const sig = [current, currentText, ui.settings().largeText, ...Object.values(z), r.deck.top].join();
      if (sig !== fitSig) { // only on a change: fitting afresh loses the player's place in the text
        fitSig = sig;
        card.style.maxHeight = '';
        layer.classList.remove('rv-on-deck', 'rv-wide');
        const deck = card.offsetHeight > z.bottom - z.top;
        layer.classList.toggle('rv-on-deck', deck);
        layer.classList.toggle('rv-wide', deck && z.right - z.left >= 380); // a phone on its side: buttons beside the words
        const tall = Math.floor(z.bottom - (deck ? r.deck.top : z.top));
        if (card.offsetHeight > tall) card.style.maxHeight = tall + 'px';
      }
      if (layer.classList.contains('rv-on-deck')) z = { ...z, top: r.deck.top };
      textEl.classList.toggle('rv-more', textEl.scrollTop + textEl.clientHeight < textEl.scrollHeight - 2);
      aside(!r.lane || z.bottom - z.top < 84);
    }
    const cw = card.offsetWidth || 260, ch = card.offsetHeight || 90;
    let left = (z.left + z.right - cw) / 2, top = z.top;
    card.classList.remove('rv-arrow-bottom', 'rv-arrow-none');
    let arrowX = 24;
    if (a.el && a.el.isConnected && !a.el.hidden) {
      const r = a.el.getBoundingClientRect();
      if (r.width > 0) {
        left = r.left;
        if (a.side === 'below') top = Math.max(r.bottom + 12, z.top);
        else { top = Math.min(r.top - ch - 12, z.bottom - ch); card.classList.add('rv-arrow-bottom'); }
        // keep the card inside the free zone (never over the top bar, dock, rails or panels)
        left = Math.max(z.left, Math.min(z.right - cw, left));
        top = Math.max(z.top, Math.min(z.bottom - ch, top));
        arrowX = Math.max(14, Math.min(cw - 24, r.left + Math.min(r.width / 2, 40) - left));
      } else card.classList.add('rv-arrow-none');
    } else card.classList.add('rv-arrow-none');
    const l = Math.round(left) + 'px', t = Math.round(top) + 'px';
    if (card.style.left !== l) card.style.left = l;
    if (card.style.top !== t) card.style.top = t;
    card.style.setProperty('--arrow-x', Math.round(arrowX) + 'px');
    // a notice has the same spot for a few seconds; the card is back when it goes
    if (r && !layer.classList.contains('rv-aside') && noticeOver(left, top, cw, ch)) aside(true);
  }

  return { el: layer, show, hide, reposition, visible, update };
}
