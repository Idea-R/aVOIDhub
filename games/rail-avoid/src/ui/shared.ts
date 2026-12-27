/** Shared UI context: panel registry/stack, toasts, confirm dialog, selection, safe state access. */
import type { AppContext, ViewApi, AudioApi } from '../app';
import type { SimApi } from '../sim/api';
import type { SimState, Settings } from '../core/types';
import { el, btn, focusables, show } from './dom';
import { gsap, D, isReduced, popIn, rowsIn } from './motion';
import { isCramped, type Room } from './layout';

export type PanelName = 'title' | 'settings' | 'howto' | 'pause' | 'shop' | 'event' | 'results' | 'confirm' | 'inspector' | 'gamepad' | 'relic' | 'crewpick' | 'expedition';

export interface PanelDef {
  el: HTMLElement;
  /** Modal panels block gameplay keys (Space etc.) and stack; Esc closes the top one when `escClosable`. */
  modal: boolean;
  escClosable?: boolean;
  /** Presentation kind. Modal/side/fade now fade in place; 'none' skips motion. */
  anim?: 'modal' | 'side' | 'fade' | 'none';
  onOpen?: () => void;
  onClose?: () => void;
}

export interface ConfirmOpts { title: string; text: string; yes?: string; no?: string; danger?: boolean }

/** Extra methods the concrete audio engine exposes beyond AudioApi (optional at the call site). */
export interface AudioExtras {
  setVoidProximity(p: number): void;
  setBoardingAlert(on: boolean): void;
  /** Named one-shot cues for the expedition / relic / bounty UI (see audio/index.ts). */
  cue(name: AudioCue): void;
}

export type AudioCue = 'windup' | 'perfect' | 'good' | 'miss' | 'block' | 'block_perfect' | 'stun' | 'down' | 'rally'
  | 'relic_offer' | 'relic_take' | 'bounty_new' | 'bounty_done' | 'bounty_failed' | 'marks' | 'exp_start' | 'exp_won' | 'exp_lost' | 'foe_windup' | 'heal'
  // opening cinematic stingers (see ui/cinematic.ts)
  | 'open_whistle' | 'open_ticks' | 'open_ticks_stop' | 'open_tone1' | 'open_tone2' | 'open_tone3' | 'open_drone' | 'open_sting' | 'open_stop';

export type NotifyKind = 'info' | 'warn' | 'good' | 'bad';
interface Toast { el: HTMLElement; text: HTMLElement; w?: Warning; /** Who goes first where room is short: warnings, then bad news, then the rest. */ rank: number; left: number; until: number; timer: number; waiting: boolean }

/** A warning the player must get the chance to read. `current` is asked again before every showing, so it never arrives stale. */
export interface Warning {
  /** One warning per key: a repeat replaces the earlier one. */
  key: string;
  text: string;
  kind: 'warn' | 'bad';
  current: () => boolean;
  ttl?: number;
  /** Given once per run: the last to be dropped when too many are waiting. */
  once?: boolean;
}

export class UiShared {
  readonly isDev: boolean;
  runActiveFlag = false;
  private panels = new Map<PanelName, PanelDef>();
  private stack: PanelName[] = [];
  private closing = new Set<PanelName>();
  private focusReturn: HTMLElement | null = null;
  private selected = -1;
  private selectListeners: Array<(i: number) => void> = [];
  private toastsEl: HTMLElement;
  readonly noticeRail: HTMLElement;
  private confirmEl: HTMLElement;
  private confirmResolve: ((v: boolean) => void) | null = null;
  private pausedByMenu = false;

  constructor(public readonly app: AppContext, public readonly root: HTMLElement) {
    let dev = false;
    try { dev = location.search.includes('dev') || !!(window as unknown as { __RAIL_DEV?: boolean }).__RAIL_DEV; } catch { dev = false; }
    this.isDev = dev;
    this.toastsEl = el('div', { class: 'rv-toasts', role: 'status', 'aria-live': 'polite' });
    this.noticeRail = el('div', { class: 'rv-notice-rail' }, this.toastsEl);
    root.appendChild(this.noticeRail);
    this.confirmEl = el('div', { class: 'rv-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Confirm' });
    this.confirmEl.hidden = true;
    root.appendChild(this.confirmEl);
    this.registerPanel('confirm', { el: this.confirmEl, modal: true, escClosable: true, onClose: () => this.finishConfirm(false) });
  }

  // ---- safe accessors ----
  sim(): SimApi | null {
    try { return this.app.sim ?? null; } catch { return null; }
  }
  state(): SimState | null {
    try {
      const s = this.app.sim?.state;
      if (!s || !s.train || !s.train.cars) return null;
      return s;
    } catch { return null; }
  }
  view(): ViewApi | null { return this.app.view ?? null; }
  audio(): AudioApi & Partial<AudioExtras> { return this.app.audio as AudioApi & Partial<AudioExtras>; }
  settings(): Settings { return this.app.settings.get(); }
  reducedMotion(): boolean { return !!this.settings().reducedMotion; }
  runActive(): boolean { return this.runActiveFlag; }

  // ---- panels ----
  registerPanel(name: PanelName, def: PanelDef): void {
    this.panels.set(name, def);
    def.el.hidden = true;
  }
  isOpen(name: PanelName): boolean {
    const p = this.panels.get(name);
    return !!p && !p.el.hidden && !this.closing.has(name);
  }
  open(name: PanelName): void {
    const p = this.panels.get(name);
    if (!p) return;
    if (this.closing.has(name)) { this.closing.delete(name); p.el.classList.remove('rv-closing'); }
    else if (!p.el.hidden) { p.onOpen?.(); return; }
    if (p.modal) {
      if (this.stack.length === 0) this.focusReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.stack = this.stack.filter(n => n !== name);
      this.stack.push(name);
    }
    show(p.el, true);
    // the same card is used again: start at its top, not where the last one was left
    if (p.modal) for (const n of [p.el, ...p.el.querySelectorAll('*')]) if (n.scrollTop) n.scrollTop = 0;
    this.syncLayoutClasses();
    this.animateIn(p);
    p.onOpen?.();
    if (p.modal) this.focusFirst(p.el);
    this.app.view?.resize();
  }
  close(name: PanelName): void {
    const p = this.panels.get(name);
    if (!p || p.el.hidden || this.closing.has(name)) return;
    this.closing.add(name);
    p.el.classList.add('rv-closing');
    this.stack = this.stack.filter(n => n !== name);
    this.syncLayoutClasses();
    p.onClose?.();
    if (p.modal) {
      const top = this.topModal();
      if (top) this.focusFirst(this.panels.get(top)!.el);
      else if (this.focusReturn && this.focusReturn.isConnected) { try { this.focusReturn.focus(); } catch { /* ignore */ } }
    }
    const finish = () => { this.closing.delete(name); p.el.classList.remove('rv-closing'); show(p.el, false); this.syncLayoutClasses(); this.app.view?.resize(); };
    if (!this.animateOut(p, finish)) finish();
  }
  // ---- panel motion ----
  private animTargets(p: PanelDef): { box: HTMLElement; overlay: HTMLElement | null } {
    const isOverlay = p.el.classList.contains('rv-overlay');
    const box = (isOverlay ? p.el.querySelector<HTMLElement>('.rv-modal') : null) ?? p.el;
    return { box, overlay: isOverlay ? p.el : null };
  }
  private animateIn(p: PanelDef): void {
    const kind = p.anim ?? (p.modal ? 'modal' : 'fade');
    if (kind === 'none') return;
    const { box, overlay } = this.animTargets(p);
    gsap.killTweensOf(box);
    if (overlay) gsap.fromTo(overlay, { backgroundColor: 'rgba(4,6,14,0)' }, { backgroundColor: 'rgba(4,6,14,0.55)', duration: D(0.3), clearProps: 'backgroundColor' });
    if (kind === 'fade') { gsap.fromTo(box, { opacity: 0 }, { opacity: 1, duration: D(0.25), clearProps: 'opacity' }); return; }
    if (kind === 'side') popIn(box, { x: 56, y: 0, scale: 1 }, { duration: D(0.45) });
    else popIn(box, { scale: 0.92, y: 24 });
    const rows = Array.from(box.querySelectorAll<HTMLElement>(':scope > :not(.rv-rows), :scope .rv-rows > *'));
    if (rows.length && rows.length < 80) rowsIn(rows, { delay: D(0.06) });
  }
  /** Returns true when an out-animation is running (finish() fires when it ends). */
  private animateOut(p: PanelDef, finish: () => void): boolean {
    const kind = p.anim ?? (p.modal ? 'modal' : 'fade');
    if (kind === 'none' || isReduced()) return false;
    const { box, overlay } = this.animTargets(p);
    gsap.killTweensOf(box);
    if (overlay) gsap.to(overlay, { backgroundColor: 'rgba(4,6,14,0)', duration: 0.18, clearProps: 'backgroundColor' });
    gsap.to(box, { opacity: 0, duration: 0.18, ease: 'power1.in',
      onComplete: () => { gsap.set(box, { clearProps: 'transform,opacity' }); finish(); } });
    return true;
  }
  toggle(name: PanelName): void { if (this.isOpen(name)) this.close(name); else this.open(name); }
  /** Mirror side-panel state onto #ui so layout can make room (toasts, speed controls, inspector next to shop). */
  private syncLayoutClasses(): void {
    this.root.classList.toggle('rv-inspector-open', this.isOpen('inspector'));
    this.root.classList.toggle('rv-shop-open', this.isOpen('shop'));
    this.root.classList.toggle('rv-modal-open', this.stack.length > 0);
  }
  topModal(): PanelName | null { return this.stack.length ? this.stack[this.stack.length - 1] : null; }
  anyModal(): boolean { return this.stack.length > 0; }
  /** Close the top-most modal if it is Esc-closable. Returns true when something closed. */
  closeTop(): boolean {
    const top = this.topModal();
    if (!top) return false;
    const p = this.panels.get(top);
    if (!p || p.escClosable === false) return false;
    this.close(top);
    return true;
  }
  closeAll(): void {
    for (const name of Array.from(this.panels.keys())) this.close(name);
  }
  focusFirst(container: HTMLElement): void {
    const f = focusables(container);
    const target = f.find(e => e.dataset.autofocus !== undefined) ?? f[0];
    if (target) { try { target.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }

  // ---- pause bookkeeping ----
  pauseForMenu(): void {
    const s = this.state();
    if (s && s.phase === 'running') {
      this.sim()?.pause();
      this.pausedByMenu = true;
    }
  }
  resumeFromMenu(): void {
    if (this.pausedByMenu) {
      this.pausedByMenu = false;
      const s = this.state();
      if (s && s.phase === 'paused') this.sim()?.resume();
    }
  }

  // ---- selection ----
  selectedCar(): number { return this.selected; }
  selectCar(i: number, openInspector = true): void {
    const s = this.state();
    if (s && (i < 0 || i >= s.train.cars.length)) i = -1;
    this.selected = i;
    try { this.app.view?.selectCar(i); } catch { /* view may be booting */ }
    for (const l of this.selectListeners) l(i);
    if (openInspector && i >= 0) {
      if (this.root.classList.contains('rv-map-first')) this.root.classList.remove('rv-train-open');
      this.open('inspector');
    }
    if (i < 0) this.close('inspector');
  }
  onSelectCar(l: (i: number) => void): void { this.selectListeners.push(l); }

  // ---- toasts ----
  private toastGroups = new Map<string, { t: Toast; at: number }>();
  /** Every toast on the page, oldest first. On a small screen some may be waiting for room, with their time stopped. */
  private toasts: Toast[] = [];
  private toastRev = 0;
  private placedSig = '';
  /**
   * Quiet toasts: at most 3 visible; a `group` key coalesces follow-ups (e.g. everything that happens at one
   * settlement) into extra lines of the toast created within the last 2.5 s instead of a new card.
   */
  notify(text: string, kind: NotifyKind = 'info', ttl = 4200, group?: string): void {
    const now = performance.now();
    if (group) {
      const g = this.toastGroups.get(group);
      // the narrow slot over the supply figures has no room for a toast that grows: there each line is its own
      if (g && g.t.el.isConnected && now - g.at < 2500 && !this.noticeRail.classList.contains('rv-on-deck')) {
        g.t.text.appendChild(el('span', { class: 'rv-toast-more rv-k-' + kind, text }));
        g.t.left = ttl; this.toastRev++;
        if (!g.t.waiting) this.runToast(g.t);
        if (!isReduced()) gsap.fromTo(g.t.text.lastElementChild, { opacity: 0 }, { opacity: 1, duration: 0.2 });
        return;
      }
    }
    const t = this.addToast(text, kind, ttl);
    if (group) this.toastGroups.set(group, { t, at: now });
  }
  private addToast(text: string, kind: NotifyKind, ttl: number, w?: Warning): Toast {
    const ICON: Record<NotifyKind, string> = { info: 'ℹ', warn: '⚠', good: '✓', bad: '✕' };
    const textEl = el('span', { class: 'rv-toast-text', text });
    const box = el('div', { class: 'rv-toast rv-panel rv-k-' + kind }, el('span', { class: 'rv-toast-ico', 'aria-hidden': 'true', text: ICON[kind] }), textEl);
    const t: Toast = { el: box, text: textEl, w, rank: w ? 2 : kind === 'warn' || kind === 'bad' ? 1 : 0, left: ttl, until: 0, timer: 0, waiting: false };
    this.toastsEl.appendChild(box);
    this.toasts = this.toasts.filter(x => x.el.isConnected);
    // Oldest first, but small news makes way before a warning does. Where toasts take turns, more of them may be in line.
    const max = isCramped() ? 6 : 3;
    while (this.toasts.length >= max) {
      const plain = this.toasts.filter(x => !x.w);
      this.dropToast(plain.find(x => !x.waiting) ?? plain[0] ?? this.toasts[0]);
    }
    this.toasts.push(t); this.toastRev++;
    this.root.classList.add('rv-has-toasts');
    gsap.fromTo(box, { opacity: 0 }, { opacity: 1, duration: D(0.2), clearProps: 'opacity' });
    this.runToast(t);
    return t;
  }
  private dropToast(t: Toast): void {
    window.clearTimeout(t.timer);
    gsap.killTweensOf(t.el);
    t.el.remove();
    this.toasts = this.toasts.filter(x => x !== t); this.toastRev++;
    if (this.toastsEl.children.length) return;
    this.root.classList.remove('rv-has-toasts');
    // the lane is a banner's again
    this.noticeRail.classList.remove('rv-on-deck');
    Object.assign(this.noticeRail.style, { top: '', right: '', width: '' });
  }
  private runToast(t: Toast): void {
    window.clearTimeout(t.timer);
    t.until = performance.now() + t.left;
    t.timer = window.setTimeout(() => {
      if (!t.el.isConnected) return;
      if (isReduced()) this.dropToast(t);
      else gsap.to(t.el, { opacity: 0, duration: 0.2, onComplete: () => this.dropToast(t) });
    }, t.left);
  }
  /**
   * Told every frame where a small screen has room (null on a large one). Toasts keep off open drawers, the train and the
   * Depart bar: they use the free lane, or failing that lie over the supply figures. Those that do not fit wait their turn
   * with their time stopped, warnings first.
   */
  placeNotices(measure: () => Room | null): void {
    if (!this.toasts.length || this.noticesCovered) return;
    const room = measure(), rail = this.noticeRail, banner = rail.querySelector<HTMLElement>('.rv-announce-layer')?.offsetHeight ?? 0;
    const sig = room ? [this.toastRev, banner, ...Object.values(room.lane ?? {}), ...Object.values(room.deck)].map(Math.round).join() : 'large' + this.toastRev; // turned on its side, a tablet may still have some waiting
    if (sig === this.placedSig) return;
    this.placedSig = sig;
    const lie = (deck: boolean): void => {
      rail.classList.toggle('rv-on-deck', deck);
      const box = !room ? null : deck ? room.deck : room.lane;
      const width = box ? box.right - box.left : 0;
      Object.assign(rail.style, {
        top: deck && box ? box.top + 'px' : '',
        right: deck && box ? window.innerWidth - box.right + 'px' : '',
        width: box && (deck || room?.drawer) ? Math.min(window.innerWidth > 600 ? 400 : width, width) + 'px' : '',
      });
    };
    const line = [...this.toasts].sort((a, b) => b.rank - a.rank);
    const height = (t: Toast) => t.el.offsetHeight + 6;
    lie(false);
    let free = Infinity;
    if (room) {
      free = room.lane ? room.lane.bottom - this.toastsEl.getBoundingClientRect().top : 0;
      if (height(line[0]) > free && !banner) { lie(true); free = room.deck.bottom - room.deck.top + 6; }
    }
    let fits = true;
    line.forEach((t, i) => {
      free -= height(t);
      fits = i === 0 || (fits && i < 3 && free >= 0);
      if (fits === !t.waiting) return;
      t.waiting = !fits;
      t.el.classList.toggle('rv-waiting', t.waiting);
      if (t.waiting) { window.clearTimeout(t.timer); t.left = Math.max(2500, t.until - performance.now()); }
      else if (t.w && !t.w.current()) this.dropToast(t);
      else this.runToast(t);
    });
  }

  // ---- warnings that wait to be seen ----
  private noticesCovered = false;
  private waitingWarnings: Warning[] = [];
  private shownWarnings = new Map<string, Toast>();
  /** Shown now if the notice lane is in view, otherwise as soon as it is and only if still true. */
  warn(w: Warning): void {
    this.takeDownWarning(w.key);
    this.waitingWarnings = this.waitingWarnings.filter(x => x.key !== w.key);
    if (this.noticesCovered) this.queueWarning(w); else this.showWarning(w);
  }
  /** Told every frame whether a panel or the route chooser hides the notice lane. */
  coverNotices(on: boolean): void {
    if (this.noticesCovered === on) return;
    this.noticesCovered = on;
    if (on) {
      for (const [key, t] of Array.from(this.shownWarnings)) {
        // one that a crowd pushed off the page still has its time to come
        const left = t.waiting ? t.left : t.until - performance.now();
        this.takeDownWarning(key);
        if (left > 1000) this.queueWarning({ ...t.w!, ttl: Math.max(3000, left) }); // interrupted mid-read
      }
      return;
    }
    for (const w of this.waitingWarnings.splice(0)) if (w.current()) this.showWarning(w);
  }
  clearWarnings(): void {
    this.waitingWarnings = [];
    for (const key of Array.from(this.shownWarnings.keys())) this.takeDownWarning(key);
  }
  private queueWarning(w: Warning): void {
    this.waitingWarnings = this.waitingWarnings.filter(x => x.current());
    this.waitingWarnings.push(w);
    while (this.waitingWarnings.length > 3) {
      const i = this.waitingWarnings.findIndex(x => !x.once);
      this.waitingWarnings.splice(Math.max(0, i), 1);
    }
  }
  private showWarning(w: Warning): void {
    this.shownWarnings.set(w.key, this.addToast(w.text, w.kind, w.ttl ?? 6000, w));
  }
  private takeDownWarning(key: string): void {
    const shown = this.shownWarnings.get(key);
    if (!shown) return;
    this.shownWarnings.delete(key);
    this.dropToast(shown);
  }

  // ---- confirm ----
  confirm(opts: ConfirmOpts): Promise<boolean> {
    this.finishConfirm(false);
    return new Promise<boolean>((resolve) => {
      this.confirmResolve = resolve;
      this.confirmEl.replaceChildren(
        el('div', { class: 'rv-panel rv-modal rv-confirm' },
          el('h2', { text: opts.title }),
          el('p', { text: opts.text }),
          el('div', { class: 'rv-actions' },
            btn(opts.yes ?? 'Confirm', () => { this.audio().ui('confirm'); this.finishConfirm(true); }, { class: opts.danger ? 'rv-danger' : 'rv-primary' }),
            btn(opts.no ?? 'Cancel', () => { this.audio().ui('close'); this.finishConfirm(false); }),
          ),
        ),
      );
      this.open('confirm');
    });
  }
  private finishConfirm(v: boolean): void {
    const r = this.confirmResolve;
    this.confirmResolve = null;
    if (this.isOpen('confirm')) this.close('confirm');
    if (r) r(v);
  }
}
