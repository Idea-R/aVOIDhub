/**
 * Safe-zone layout controller. The HUD is a fixed grid of zones: top bar, left rail, right rail (inspector or shop),
 * bottom dock (wave banner → stop pill → train strip). This module measures the live zone sizes and publishes them as
 * CSS custom properties on #ui (--rv-top-h, --rv-dock-h) plus state classes (rv-compact, rv-log-on, rv-rail-collapsed),
 * and exposes freeZone() — the rectangle nothing anchored (tooltips, tutorial cards, event modal) may leave.
 */
import type { UiShared } from './shared';
import type { SimState } from '../core/types';

export interface Rect { left: number; top: number; right: number; bottom: number }

/** Where notices and cards may go on a small screen without lying on anything the player opened or needs to press. */
export interface Room { lane: Rect | null; /** The supply figures: nothing to press there. */ deck: Rect; drawer: boolean }
/** Phones and upright tablets: notices, cards, drawers and the train strip compete for the same space. */
export const isCramped = (): boolean => window.innerWidth <= 900 || window.innerHeight <= 500;

export interface Layout {
  /** Called every UI tick with the current state (null on the title screen). */
  update(s: SimState | null): void;
  /** Viewport minus top bar, dock, left column and any open right panel. */
  freeZone(): Rect;
  /** The same for notices and the tutorial card on a small screen, measured live; null on a large one. */
  room(): Room | null;
  /** Force a re-measure (after panels open/close, resize). */
  measure(): void;
  destroy(): void;
}

export const COMPACT_BELOW = 1366;

export function createLayout(ui: UiShared, zones: { top: HTMLElement; dock: HTMLElement; left: HTMLElement }): Layout {
  const root = ui.root;
  let topH = 56, dockH = 150, leftW = 64;
  let ro: ResizeObserver | null = null;

  function setVar(name: string, px: number): void {
    const v = Math.round(px) + 'px';
    if (root.style.getPropertyValue(name) !== v) root.style.setProperty(name, v);
  }
  function measure(): void {
    applyClasses();
    const th = zones.top.hidden ? 0 : zones.top.offsetHeight;
    const dh = zones.dock.hidden ? 0 : zones.dock.offsetHeight;
    if (th > 0) topH = th;
    dockH = dh;
    leftW = zones.left.hidden ? 0 : zones.left.offsetWidth;
    setVar('--rv-top-h', topH);
    setVar('--rv-dock-h', dockH);
  }
  function applyClasses(): void {
    const s = ui.settings();
    const compact = !!s.compactHud || window.innerWidth < COMPACT_BELOW;
    root.classList.toggle('rv-map-first', !!s.compactHud || window.innerWidth <= 1536 || window.innerHeight <= 850);
    if (root.classList.contains('rv-compact') !== compact) root.classList.toggle('rv-compact', compact);
    const log = !!s.showLog;
    if (root.classList.contains('rv-log-on') !== log) root.classList.toggle('rv-log-on', log);
  }

  // measure on the next frame: writing --rv-top-h inside the observer callback resizes the observed left rail
  // (its top edge follows the top bar), which would otherwise trip "ResizeObserver loop" errors
  let roRaf = 0;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => { if (!roRaf) roRaf = requestAnimationFrame(() => { roRaf = 0; measure(); }); });
    ro.observe(zones.top); ro.observe(zones.dock); ro.observe(zones.left);
  }
  const onResize = () => measure();
  window.addEventListener('resize', onResize);
  const unsub = ui.app.settings.onChange(() => measure());
  measure();

  function update(s: SimState | null): void {
    // the route rail collapses to an icon strip while the plan is fine; it stays open when the player must act
    let need = true;
    if (s) {
      const t = s.train;
      const ahead = Math.max(0, s.route.path.length - 1 - t.routeIndex);
      const noRoute = t.stopped && (t.stopReason === 'no_route' || t.stopReason === 'junction' || t.stopReason === 'derailed');
      need = noRoute || !!s.route.blocked || !!t.reversing || (ahead === 0 && s.phase === 'running' && !t.stopped && t.stopReason !== 'settlement');
    }
    // Small screens use an explicit Route drawer, never a hover-expanded rail.
    const collapsed = !root.classList.contains('rv-map-first') && !need;
    if (root.classList.contains('rv-rail-collapsed') !== collapsed) { root.classList.toggle('rv-rail-collapsed', collapsed); measure(); }
  }

  function freeZone(): Rect {
    const vw = window.innerWidth, vh = window.innerHeight;
    let right = vw;
    for (const side of Array.from(root.querySelectorAll<HTMLElement>(':scope > .rv-side'))) {
      if (side.hidden || side.classList.contains('rv-closing')) continue;
      const r = side.getBoundingClientRect();
      if (r.width > 0) right = Math.min(right, r.left);
    }
    const dockTop = dockH > 0 ? vh - 10 - dockH : vh;
    return { left: Math.min(leftW, vw * 0.3) + 8, top: topH + 8, right: right - 8, bottom: dockTop - 8 };
  }

  function room(): Room | null {
    if (!isCramped()) return null;
    const top = zones.top.getBoundingClientRect(), dock = zones.dock.getBoundingClientRect(), side = zones.left.getBoundingClientRect();
    const deck = root.querySelector('.rv-chips')?.getBoundingClientRect() ?? top;
    const lane = { left: side.right, top: top.bottom, right: freeZone().right, bottom: (dock.height ? dock.top : window.innerHeight) - 4 };
    return {
      lane: lane.right - lane.left >= 200 && lane.bottom > lane.top ? lane : null,
      deck: { left: deck.left, top: deck.top, right: deck.right, bottom: top.bottom },
      drawer: root.classList.contains('rv-route-open') || root.classList.contains('rv-bounties-open'),
    };
  }

  return {
    update, freeZone, room, measure,
    destroy() { ro?.disconnect(); if (roRaf) cancelAnimationFrame(roRaf); window.removeEventListener('resize', onResize); unsub(); },
  };
}
