import {
  circleTopLeft,
  contextRect,
  defaultCirclePosition,
  gripCorner,
  normalizeRect,
  placeCard,
  resizeFrom,
  type Corner,
} from '../shared/geometry';
import type { CaptureResponse, ContentRequest, TabMessage } from '../shared/messages';
import { dropReleasedModifiers, firesWhileTyping, isModifier, keyName, sameShortcut, shortcutLabel } from '../shared/shortcut';
import { circlePositionFor, DEFAULT_SETTINGS, isHiddenOn, saveCirclePosition, setSiteHidden, withDefaults } from '../shared/storage';
import type { LookupOutcome, Point, Rect, Settings } from '../shared/types';
import { el, normalizeText, renderOutcome, type CardActions, type CardView } from './card';
import { CIRCLE_SIZE, HOST_STYLE, LENS_ICON, RESIZE_ICON, SCAN_CURSOR, SHADOW_CSS, svgIcon } from './styles';

const HOST_TAG = 'word-lens-root';
const MIN_SELECTION = 5;
/** A right press that moves less than this is a click (opens the menu), not a drag. */
const DRAG_THRESHOLD = 5;
/** How long the reader has to stop typing before the edited text is looked up. */
const EDIT_DEBOUNCE_MS = 800;
/** In hold-key mode the hint waits this long, so a quick shortcut like Ctrl+C doesn't flash it. */
const HOLD_HINT_DELAY_MS = 400;

declare global {
  interface Window {
    __wordLens?: { destroy(): void };
  }
}

function nextPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 40))));
}

/**
 * False once the extension has been reloaded, updated or removed: this copy of the script is then
 * orphaned and its extension APIs are gone (chrome.storage is undefined).
 */
function extensionAlive(): boolean {
  try {
    return !!chrome.runtime?.id && !!chrome.storage?.local;
  } catch {
    return false;
  }
}

function isContextInvalidated(e: unknown): boolean {
  return /context invalidated|Extension context/i.test(String((e as Error)?.message ?? e));
}

class WordLens {
  private settings: Settings = DEFAULT_SETTINGS;
  private host: HTMLElement | null = null;
  private circle!: HTMLButtonElement;
  /** The circle's right-click menu. */
  private menu!: HTMLElement;
  private overlay!: HTMLElement;
  private hint!: HTMLElement;
  private sel!: HTMLElement;
  private card!: HTMLElement;
  /** The card's scrolling content; the card itself also holds the resize grip. */
  private cardBody!: HTMLElement;
  private resizeGrip!: HTMLButtonElement;
  private resizing: { pointerId: number; x: number; y: number; start: Rect; corner: Corner } | null = null;
  private root!: HTMLElement;
  private scanning = false;
  /** Scan mode was started by holding the key, so releasing it ends scan mode. */
  private scanByKey = false;
  /** Keys down right now, by shortcut key name. */
  private held = new Set<string>();
  /** The combination became part of another shortcut (Ctrl+C); ignore it until one of its keys is released. */
  private holdCancelled = false;
  /** A key was released mid-drag: leave scan mode once the drag ends. */
  private leaveAfterDrag = false;
  private hintTimer: ReturnType<typeof setTimeout> | undefined;
  private requestSeq = 0;
  private position: Point | null = null;
  private drag: { pointerId: number; dx: number; dy: number; start: Point; moved: boolean } | null = null;
  private selStart: (Point & { pointerId: number }) | null = null;
  /** The last captured area, kept so edited text is explained in the same page context. */
  private lastCapture: { captureId: string; selection: Rect; context: Rect; viewportWidth: number } | null = null;
  /** The text the card is showing in its editable field, and the typing timer. */
  private shownText = '';
  private editTimer: ReturnType<typeof setTimeout> | undefined;
  /** The result on the card, and the one from before the reader picked a single sentence. */
  private shown: { outcome: LookupOutcome; view: CardView } | null = null;
  private beforePick: { outcome: LookupOutcome; view: CardView } | null = null;
  private watchdog: ReturnType<typeof setInterval> | undefined;
  private destroyed = false;

  private readonly cardActions: CardActions = {
    close: () => {
      this.requestSeq++;
      this.hideCard();
      this.clearSelection();
    },
    openSettings: () => void this.send({ type: 'wl:open-options' }),
    editText: (text, immediate) => {
      clearTimeout(this.editTimer);
      if (!this.lastCapture || !text || text === normalizeText(this.shownText)) return;
      this.editTimer = setTimeout(() => void this.rerun(text), immediate ? 0 : EDIT_DEBOUNCE_MS);
    },
    pickSentence: (sentence) => {
      clearTimeout(this.editTimer);
      if (!this.lastCapture || !sentence) return;
      this.beforePick ??= this.shown;
      void this.rerun(sentence);
    },
    restoreAll: () => {
      const saved = this.beforePick;
      if (!saved) return;
      clearTimeout(this.editTimer);
      this.requestSeq++;
      this.beforePick = null;
      this.card.classList.remove('busy');
      this.circle.classList.remove('busy');
      this.present(saved.outcome, saved.view);
    },
  };

  async start(): Promise<void> {
    const { settings } = await chrome.storage.local.get('settings');
    // A second copy of this script may have been injected (e.g. on install) while we were waiting.
    if (this.destroyed) return;
    this.settings = withDefaults(settings);
    chrome.storage.onChanged.addListener(this.onStorage);
    chrome.runtime.onMessage.addListener(this.onMessage);
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onFocusLost);
    window.addEventListener('blur', this.closeMenu);
    window.addEventListener('pointerdown', this.onAnyPointerDown, true);
    document.addEventListener('visibilitychange', this.onFocusLost);
    window.addEventListener('scroll', this.onScroll, true);
    document.addEventListener('fullscreenchange', this.onPageToggle);
    document.addEventListener('toggle', this.onPageToggle, true);
    this.apply();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unmount();
    try {
      chrome.storage.onChanged.removeListener(this.onStorage);
      chrome.runtime.onMessage.removeListener(this.onMessage);
    } catch {
      // extension was reloaded; its APIs are gone
    }
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('blur', this.onFocusLost);
    window.removeEventListener('blur', this.closeMenu);
    window.removeEventListener('pointerdown', this.onAnyPointerDown, true);
    document.removeEventListener('visibilitychange', this.onFocusLost);
    window.removeEventListener('scroll', this.onScroll, true);
    document.removeEventListener('fullscreenchange', this.onPageToggle);
    document.removeEventListener('toggle', this.onPageToggle, true);
  }

  /** A page dialog or popover opened or closed; get back on top of it. */
  private onPageToggle = (e: Event): void => {
    if (e.target === this.host) return;
    const opened = e.type === 'fullscreenchange' || (e as ToggleEvent).newState === 'open';
    queueMicrotask(() => {
      this.placeHost();
      if (opened) this.promote();
    });
  };

  /**
   * Keeps the host in the page and on top. A modal dialog makes everything outside it inert (even
   * top-layer elements above it), so while one is open the host lives inside the topmost one.
   */
  private placeHost = (): void => {
    const host = this.host;
    if (!host) return;
    const modals = [...document.querySelectorAll('dialog')].filter((d) => d.matches(':modal'));
    const parent = modals.at(-1) ?? document.documentElement;
    if (host.parentElement === parent && host.matches(':popover-open, :not([popover])')) return;
    if (host.parentElement !== parent) parent.appendChild(host);
    this.promote();
  };

  private holdMode(): boolean {
    return this.settings.scanTrigger === 'hold';
  }

  private keyLabel(): string {
    return shortcutLabel(this.settings.holdKeys);
  }

  private circleTitle(): string {
    const start = this.holdMode() ? `hold ${this.keyLabel()} or click to scan` : 'click to scan';
    return `Word Lens: ${start}, right-drag to move, right-click for more`;
  }

  private shouldShow(): boolean {
    return this.settings.enabled && !isHiddenOn(this.settings, location.hostname);
  }

  private apply(): void {
    if (this.destroyed) return;
    if (this.shouldShow()) {
      this.mount();
      this.root.dataset.theme = this.settings.theme;
      this.circle.title = this.circleTitle();
      this.applyCardSize();
      this.position = circlePositionFor(this.settings, location.hostname);
      this.layoutCircle();
    } else {
      this.unmount();
    }
  }

  private mount(): void {
    if (this.host) return;
    for (const stale of document.querySelectorAll(HOST_TAG)) stale.remove();

    const host = document.createElement(HOST_TAG);
    // CSSOM writes and constructed style sheets are allowed even under a strict page CSP.
    host.style.cssText = HOST_STYLE;
    if ('showPopover' in host) host.setAttribute('popover', 'manual');
    const shadow = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(SHADOW_CSS);
    shadow.adoptedStyleSheets = [sheet];

    this.hint = el('div', 'hint');
    this.sel = el('div', 'sel');
    this.sel.hidden = true;
    this.overlay = el('div', 'overlay', this.hint, this.sel);
    this.overlay.hidden = true;
    this.cardBody = el('div', 'card-body');
    this.resizeGrip = el('button', 'resize', svgIcon(RESIZE_ICON)) as HTMLButtonElement;
    this.resizeGrip.type = 'button';
    this.resizeGrip.tabIndex = -1;
    this.resizeGrip.title = 'Drag to resize · double-click for the default size';
    this.resizeGrip.setAttribute('aria-label', 'Resize the card');
    this.resizeGrip.addEventListener('pointerdown', this.onResizeDown);
    this.resizeGrip.addEventListener('pointermove', this.onResizeMove);
    this.resizeGrip.addEventListener('pointerup', this.onResizeUp);
    this.resizeGrip.addEventListener('pointercancel', this.onResizeUp);
    this.resizeGrip.addEventListener('dblclick', () => this.saveCardSize(null));
    this.card = el('div', 'card', this.cardBody, this.resizeGrip);
    this.card.hidden = true;
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-label', 'Word Lens result');
    this.circle = el('button', 'circle', svgIcon(LENS_ICON)) as HTMLButtonElement;
    this.circle.type = 'button';
    this.circle.title = this.circleTitle();
    this.circle.setAttribute('aria-label', 'Word Lens: scan mode');
    const hide = el('button', '', 'Hide it from this website') as HTMLButtonElement;
    hide.type = 'button';
    hide.title = `Adds ${location.hostname} to the hidden sites. Remove it there, in Word Lens settings, to show the circle again.`;
    hide.setAttribute('role', 'menuitem');
    hide.addEventListener('click', this.hideOnThisSite);
    this.menu = el('div', 'menu', hide);
    this.menu.hidden = true;
    this.menu.setAttribute('role', 'menu');
    this.menu.setAttribute('aria-label', 'Word Lens');
    this.menu.addEventListener('contextmenu', (e) => e.preventDefault());
    const root = el('div', 'root', this.overlay, this.card, this.circle, this.menu);
    root.dataset.theme = this.settings.theme;
    const [hx, hy] = SCAN_CURSOR.hotspot;
    root.style.setProperty('--scan-cursor', `url("${chrome.runtime.getURL(SCAN_CURSOR.path)}") ${hx} ${hy}, default`);
    this.root = root;
    shadow.append(root);

    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
      root.addEventListener(type, (e) => e.stopPropagation());
    }
    this.circle.addEventListener('pointerdown', this.onCirclePointerDown);
    this.circle.addEventListener('pointermove', this.onCirclePointerMove);
    this.circle.addEventListener('pointerup', this.onCirclePointerUp);
    this.circle.addEventListener('pointercancel', this.onCirclePointerUp);
    this.circle.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      // The mouse opens the menu on release (see onCirclePointerUp); this is the keyboard's menu key.
      if (e.button !== 2) this.openMenu();
    });
    this.circle.addEventListener('click', (e) => {
      if (e.button === 0) this.toggleScan();
    });
    this.overlay.addEventListener('pointerdown', this.onOverlayPointerDown);
    this.overlay.addEventListener('pointermove', this.onOverlayPointerMove);
    this.overlay.addEventListener('pointerup', this.onOverlayPointerUp);
    this.overlay.addEventListener('pointercancel', this.onOverlayPointerUp);
    this.overlay.addEventListener('wheel', this.onWheel, { passive: false });

    this.host = host;
    this.placeHost();
    // Pages sometimes remove unknown nodes or close dialogs without events; check now and then.
    this.watchdog = setInterval(() => {
      if (!extensionAlive()) return this.destroy();
      if (this.host && (!this.host.isConnected || this.host.parentElement !== document.documentElement)) this.placeHost();
    }, 1500);
  }

  private unmount(): void {
    this.exitScan();
    clearInterval(this.watchdog);
    this.host?.remove();
    this.host = null;
  }

  /** Moves the host to the top of the browser's top layer, above page dialogs and fullscreen elements. */
  private promote = (): void => {
    const host = this.host as (HTMLElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!host?.isConnected || !host.showPopover) return;
    try {
      host.hidePopover?.();
    } catch {
      // wasn't open
    }
    try {
      host.showPopover();
    } catch {
      // popover not supported here; z-index still applies
    }
  };

  // ---- circle ---------------------------------------------------------------------------------

  private circleRect(): Rect {
    const pos = this.position ?? defaultCirclePosition(CIRCLE_SIZE, innerWidth, innerHeight);
    const tl = circleTopLeft(pos, CIRCLE_SIZE, innerWidth, innerHeight);
    return { x: tl.x, y: tl.y, width: CIRCLE_SIZE, height: CIRCLE_SIZE };
  }

  private layoutCircle(): void {
    if (!this.host) return;
    const r = this.circleRect();
    this.circle.style.left = `${r.x}px`;
    this.circle.style.top = `${r.y}px`;
    this.layoutMenu();
    this.layoutCard();
  }

  private onCirclePointerDown = (e: PointerEvent): void => {
    if (e.button !== 2) return;
    e.preventDefault();
    const r = this.circle.getBoundingClientRect();
    this.drag = { pointerId: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top, start: { x: e.clientX, y: e.clientY }, moved: false };
    this.circle.setPointerCapture(e.pointerId);
  };

  private onCirclePointerMove = (e: PointerEvent): void => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    if (!this.drag.moved) {
      const { start } = this.drag;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD) return;
      this.drag.moved = true;
      this.circle.classList.add('dragging');
    }
    const x = e.clientX - this.drag.dx + CIRCLE_SIZE / 2;
    const y = e.clientY - this.drag.dy + CIRCLE_SIZE / 2;
    this.position = {
      x: Math.min(1, Math.max(0, x / innerWidth)),
      y: Math.min(1, Math.max(0, y / innerHeight)),
    };
    this.layoutCircle();
  };

  private onCirclePointerUp = (e: PointerEvent): void => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    const { moved } = this.drag;
    this.drag = null;
    this.circle.classList.remove('dragging');
    if (this.circle.hasPointerCapture(e.pointerId)) this.circle.releasePointerCapture(e.pointerId);
    if (!moved) {
      if (e.type === 'pointerup') this.openMenu();
      return;
    }
    if (this.position) {
      const position = this.position;
      this.settings = {
        ...this.settings,
        circlePositions: { ...this.settings.circlePositions, [location.hostname]: position },
      };
      saveCirclePosition(location.hostname, position).catch(() => undefined);
    }
  };

  // ---- circle menu ----------------------------------------------------------------------------

  private openMenu(): void {
    if (!this.host) return;
    this.menu.hidden = false;
    this.layoutMenu();
    this.menu.querySelector('button')?.focus({ preventScroll: true });
  }

  private closeMenu = (): void => {
    if (this.host) this.menu.hidden = true;
  };

  private layoutMenu(): void {
    if (this.menu.hidden) return;
    const { width, height } = this.menu.getBoundingClientRect();
    const pos = placeCard(this.circleRect(), { width, height }, innerWidth, innerHeight, 8);
    this.menu.style.left = `${pos.x}px`;
    this.menu.style.top = `${pos.y}px`;
  }

  private onAnyPointerDown = (e: PointerEvent): void => {
    if (this.host && !e.composedPath().includes(this.menu)) this.closeMenu();
  };

  /** Adds the site to the hidden list; the storage change then removes the circle in every tab on it. */
  private hideOnThisSite = (): void => {
    this.closeMenu();
    setSiteHidden(location.hostname, true).catch(() => {
      if (!extensionAlive()) this.destroy();
    });
  };

  // ---- scan mode ------------------------------------------------------------------------------

  private toggleScan(): void {
    if (this.scanning) this.exitScan();
    else this.enterScan();
  }

  private enterScan(byKey = false): void {
    if (!this.host) return;
    this.scanning = true;
    this.scanByKey = byKey;
    this.overlay.hidden = false;
    this.hint.textContent = byKey
      ? `Scan mode · drag over any area · release ${this.keyLabel()} to stop`
      : 'Scan mode · drag over any area · Esc or click the circle to stop';
    clearTimeout(this.hintTimer);
    this.hint.hidden = byKey;
    if (byKey) {
      this.hintTimer = setTimeout(() => {
        if (this.scanByKey && !this.selStart) this.hint.hidden = false;
      }, HOLD_HINT_DELAY_MS);
    }
    this.circle.classList.add('active');
    this.circle.setAttribute('aria-pressed', 'true');
    this.placeHost();
  }

  /** Ends scan mode but keeps a lookup that is running and the card it shows. */
  private leaveScan(): void {
    this.scanning = false;
    this.scanByKey = false;
    this.leaveAfterDrag = false;
    this.selStart = null;
    clearTimeout(this.hintTimer);
    if (!this.host) return;
    this.overlay.hidden = true;
    this.overlay.classList.remove('has-sel');
    this.sel.hidden = true;
    this.circle.classList.remove('active');
    this.circle.setAttribute('aria-pressed', 'false');
  }

  /** Ends scan mode and drops the lookup and the card. */
  private exitScan(): void {
    this.leaveScan();
    this.requestSeq++;
    this.hideCard();
  }

  private onOverlayPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    this.selStart = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    this.overlay.setPointerCapture(e.pointerId);
    this.hint.hidden = true;
    this.drawSelection({ x: e.clientX, y: e.clientY, width: 0, height: 0 });
  };

  private onOverlayPointerMove = (e: PointerEvent): void => {
    if (!this.selStart || e.pointerId !== this.selStart.pointerId) return;
    this.drawSelection(normalizeRect(this.selStart, { x: e.clientX, y: e.clientY }));
  };

  private onOverlayPointerUp = (e: PointerEvent): void => {
    if (!this.selStart || e.pointerId !== this.selStart.pointerId) return;
    const rect = normalizeRect(this.selStart, { x: e.clientX, y: e.clientY });
    this.selStart = null;
    if (rect.width < MIN_SELECTION || rect.height < MIN_SELECTION || e.type === 'pointercancel') {
      this.clearSelection();
    } else {
      this.drawSelection(rect);
      void this.lookup(rect);
    }
    if (this.leaveAfterDrag) this.leaveScan();
  };

  private drawSelection(r: Rect): void {
    Object.assign(this.sel.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
    this.sel.hidden = false;
    this.overlay.classList.add('has-sel');
  }

  private clearSelection(): void {
    if (!this.host) return;
    this.sel.hidden = true;
    this.overlay.classList.remove('has-sel');
  }

  /** Forwards wheel scrolling through the overlay to whatever is scrollable underneath. */
  private onWheel = (e: WheelEvent): void => {
    // Ctrl+wheel is the browser's zoom; let it through (it matters most while Ctrl is held for scanning).
    if (e.ctrlKey) return;
    e.preventDefault();
    const factor = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1;
    const dx = e.deltaX * factor;
    const dy = e.deltaY * factor;
    const below = document.elementsFromPoint(e.clientX, e.clientY).find((n) => n !== this.host);
    let node: Element | null = below ?? null;
    while (node && node !== document.documentElement && node !== document.body) {
      const style = getComputedStyle(node);
      const canY = /(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
      const canX = /(auto|scroll|overlay)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
      if ((dy && canY) || (dx && canX)) break;
      node = node.parentElement;
    }
    const scroller = node && node !== document.documentElement && node !== document.body ? node : document.scrollingElement;
    scroller?.scrollBy({ left: dx, top: dy, behavior: 'instant' as ScrollBehavior });
  };

  private onScroll = (): void => {
    if (this.scanning && !this.selStart) this.clearSelection();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.host && !this.menu.hidden) {
      e.preventDefault();
      e.stopPropagation();
      this.closeMenu();
      this.circle.focus({ preventScroll: true });
      return;
    }
    // Esc inside the editable text undoes the edit; the field handles it.
    if (e.key === 'Escape' && this.activeEditable()) return;
    if (e.key === 'Escape' && this.scanning) {
      e.preventDefault();
      e.stopPropagation();
      this.exitScan();
      return;
    }
    if (e.key === 'Escape' && this.host && !this.card.hidden) {
      this.cardActions.close();
      return;
    }
    this.onShortcutKeyDown(e);
  };

  private onShortcutKeyDown(e: KeyboardEvent): void {
    const name = keyName(e);
    dropReleasedModifiers(this.held, e);
    this.held.add(name);
    if (!this.holdMode() || !this.host) return;
    const keys = this.settings.holdKeys;
    const inShortcut = keys.includes(name);
    const complete = sameShortcut(keys, this.held);
    if (this.scanByKey) {
      // Holding an ordinary key repeats it; don't let it type into the page while scanning.
      if (inShortcut && complete && !isModifier(name)) e.preventDefault();
      // Another key while the combination is down: it was a shortcut (Ctrl+C), not a scan.
      if (!inShortcut && !this.selStart) {
        this.holdCancelled = true;
        this.leaveScan();
      }
      return;
    }
    if (e.repeat || this.scanning || this.holdCancelled || !complete) return;
    if (firesWhileTyping(keys) && this.typingInField()) return;
    if (!isModifier(name)) e.preventDefault();
    this.enterScan(true);
  }

  private onKeyUp = (e: KeyboardEvent): void => {
    const name = keyName(e);
    this.held.delete(name);
    if (!this.settings.holdKeys.includes(name)) return;
    this.holdCancelled = false;
    if (!this.scanByKey) return;
    // A lone Alt press would otherwise move focus to the browser menu.
    if (name === 'Alt') e.preventDefault();
    if (this.selStart) this.leaveAfterDrag = true;
    else this.leaveScan();
  };

  /** The window lost focus while keys were held: their keyup won't reach the page. */
  private onFocusLost = (): void => {
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    this.held.clear();
    this.holdCancelled = false;
    if (this.scanByKey) this.leaveScan();
  };

  /** The reader is typing in a text field (the page's or the card's). */
  private typingInField(): boolean {
    let active: Element | null = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    if (active.isContentEditable || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) return true;
    return active instanceof HTMLInputElement && !/^(button|checkbox|radio|range|color|file|image|submit|reset)$/.test(active.type);
  }

  private onResize = (): void => this.layoutCircle();

  // ---- lookup ---------------------------------------------------------------------------------

  private async send<T>(msg: ContentRequest): Promise<T | undefined> {
    try {
      return (await chrome.runtime.sendMessage(msg)) as T;
    } catch (e) {
      if (isContextInvalidated(e)) this.destroy();
      throw e;
    }
  }

  private setCaptureHidden(hidden: boolean): void {
    this.host?.style.setProperty('visibility', hidden ? 'hidden' : 'visible', 'important');
  }

  private async lookup(selection: Rect): Promise<void> {
    const id = ++this.requestSeq;
    clearTimeout(this.editTimer);
    this.lastCapture = null;
    const context = contextRect(selection, innerWidth, innerHeight);
    let outcome: LookupOutcome;
    try {
      this.setCaptureHidden(true);
      await nextPaint();
      let cap: CaptureResponse | undefined;
      try {
        cap = await this.send<CaptureResponse>({ type: 'wl:capture' });
      } finally {
        this.setCaptureHidden(false);
      }
      if (id !== this.requestSeq) return;
      if (!cap?.ok || !cap.captureId) throw new Error(`Could not capture the screen. ${cap?.error ?? ''}`.trim());

      // A card left from an earlier lookup goes away; while working, only the circle shows progress.
      this.hideCard();
      this.circle.classList.add('busy');
      const capture = { captureId: cap.captureId, selection, context, viewportWidth: innerWidth };
      outcome = (await this.send<LookupOutcome>({ type: 'wl:lookup', requestId: id, ...capture })) ?? {
        ok: false,
        error: 'No answer from Word Lens.',
        attempts: [],
      };
      if (id === this.requestSeq) this.lastCapture = capture;
    } catch (e) {
      if (this.destroyed) return;
      outcome = {
        ok: false,
        error: isContextInvalidated(e)
          ? 'Word Lens was updated. Reload this page to keep using it.'
          : (e as Error).message || String(e),
        attempts: [],
      };
    }
    if (id !== this.requestSeq || !this.host) return;
    this.circle.classList.remove('busy');
    this.beforePick = null;
    this.present(outcome, { showTranslation: this.settings.showTranslation });
  }

  /**
   * Looks the reader's edited text up again, in the context of the same capture. The old result
   * stays on screen, dimmed, so the card doesn't jump while the reader is still typing.
   */
  private async rerun(text: string): Promise<void> {
    const capture = this.lastCapture;
    if (!capture || !this.host || this.card.hidden) return;
    const id = ++this.requestSeq;
    this.shownText = text;
    this.card.classList.add('busy');
    this.circle.classList.add('busy');
    let outcome: LookupOutcome;
    try {
      outcome = (await this.send<LookupOutcome>({ type: 'wl:lookup', requestId: id, ...capture, text })) ?? {
        ok: false,
        error: 'No answer from Word Lens.',
        attempts: [],
      };
    } catch (e) {
      if (this.destroyed) return;
      outcome = {
        ok: false,
        error: isContextInvalidated(e)
          ? 'Word Lens was updated. Reload this page to keep using it.'
          : (e as Error).message || String(e),
        attempts: [],
      };
    }
    if (id !== this.requestSeq || !this.host) return;
    this.card.classList.remove('busy');
    this.circle.classList.remove('busy');
    this.present(outcome, { editedText: text, showTranslation: this.settings.showTranslation }, true);
  }

  private present(outcome: LookupOutcome, view: CardView, keepEditing = false): void {
    this.shown = { outcome, view };
    this.showCard(renderOutcome(outcome, this.cardActions, { ...view, canRestore: !!this.beforePick }), keepEditing);
  }

  private onMessage = (msg: TabMessage): void => {
    if (msg.type === 'wl:toggle-scan') {
      if (this.host) this.toggleScan();
    }
  };

  private onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== 'local' || !changes.settings) return;
    this.settings = withDefaults(changes.settings.newValue);
    if (!this.drag) this.apply();
  };

  // ---- card -----------------------------------------------------------------------------------

  /** The editable text field, when the reader is typing in it. */
  private activeEditable(): HTMLElement | null {
    const active = this.host?.shadowRoot?.activeElement as HTMLElement | null;
    return active?.classList.contains('editable') ? active : null;
  }

  private shadowSelection(): Selection | null {
    const root = this.host?.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | undefined;
    return root?.getSelection?.() ?? document.getSelection();
  }

  /** Where the caret is in the editable text, or null when the reader isn't typing in it. */
  private caretOffset(): number | null {
    const field = this.activeEditable();
    if (!field) return null;
    const sel = this.shadowSelection();
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
    if (!range) return (field.textContent ?? '').length;
    const upToCaret = range.cloneRange();
    upToCaret.selectNodeContents(field);
    try {
      upToCaret.setEnd(range.endContainer, range.endOffset);
    } catch {
      return (field.textContent ?? '').length;
    }
    return upToCaret.toString().length;
  }

  private restoreCaret(offset: number): void {
    const field = this.card.querySelector('.editable') as HTMLElement | null;
    if (!field) return;
    field.focus();
    const range = document.createRange();
    range.selectNodeContents(field);
    range.collapse(false);
    // The text may be split into sentence spans: find the text node the offset falls in.
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
    let left = offset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const len = node.textContent?.length ?? 0;
      if (left <= len) {
        range.setStart(node, left);
        range.collapse(true);
        break;
      }
      left -= len;
    }
    const sel = this.shadowSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }

  private showCard(content: HTMLElement[], keepEditing = false): void {
    if (!this.host) return;
    const caret = keepEditing ? this.caretOffset() : null;
    const scroll = this.cardBody.scrollTop;
    this.cardBody.replaceChildren(...content);
    this.card.hidden = false;
    this.cardBody.scrollTop = keepEditing ? scroll : 0;
    this.shownText = (this.card.querySelector('.editable')?.textContent ?? '').trim();
    if (caret !== null) this.restoreCaret(caret);
    this.layoutCard();
  }

  private hideCard(): void {
    if (!this.host) return;
    clearTimeout(this.editTimer);
    this.lastCapture = null;
    this.shownText = '';
    this.shown = null;
    this.beforePick = null;
    this.card.hidden = true;
    this.card.classList.remove('busy');
    this.cardBody.replaceChildren();
    this.circle.classList.remove('busy');
  }

  private layoutCard(): void {
    if (!this.host || this.card.hidden || this.resizing) return;
    const size = this.card.getBoundingClientRect();
    const circle = this.circleRect();
    const pos = placeCard(circle, { width: size.width, height: size.height }, innerWidth, innerHeight);
    this.card.style.left = `${pos.x}px`;
    this.card.style.top = `${pos.y}px`;
    this.resizeGrip.dataset.corner = gripCorner({ ...pos, width: size.width, height: size.height }, circle);
  }

  // ---- card size ------------------------------------------------------------------------------

  private applyCardSize(): void {
    const size = this.settings.cardSize;
    for (const [prop, value] of [
      ['--card-w', size?.width],
      ['--card-h', size?.height],
    ] as const) {
      if (value) this.root.style.setProperty(prop, `${value}px`);
      else this.root.style.removeProperty(prop);
    }
  }

  private saveCardSize(size: { width: number; height: number } | null): void {
    this.settings = { ...this.settings, cardSize: size };
    this.applyCardSize();
    this.layoutCard();
    chrome.storage.local.set({ settings: this.settings }).catch(() => undefined);
  }

  /**
   * Dragging the grip shows the card at exactly the dragged size; on release that size becomes the
   * card's largest size and the card shrinks back to its content if that is smaller.
   */
  private onResizeDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const r = this.card.getBoundingClientRect();
    const corner = (this.resizeGrip.dataset.corner as Corner | undefined) ?? 'br';
    this.resizing = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, start: { x: r.left, y: r.top, width: r.width, height: r.height }, corner };
    this.resizeGrip.setPointerCapture(e.pointerId);
    this.card.classList.add('resizing');
    this.drawResize(this.resizing.start);
  };

  private onResizeMove = (e: PointerEvent): void => {
    const rs = this.resizing;
    if (!rs || e.pointerId !== rs.pointerId) return;
    this.drawResize(resizeFrom(rs.start, rs.corner, e.clientX - rs.x, e.clientY - rs.y, innerWidth, innerHeight));
  };

  private onResizeUp = (e: PointerEvent): void => {
    const rs = this.resizing;
    if (!rs || e.pointerId !== rs.pointerId) return;
    const box = resizeFrom(rs.start, rs.corner, e.clientX - rs.x, e.clientY - rs.y, innerWidth, innerHeight);
    this.resizing = null;
    if (this.resizeGrip.hasPointerCapture(e.pointerId)) this.resizeGrip.releasePointerCapture(e.pointerId);
    this.card.classList.remove('resizing');
    Object.assign(this.card.style, { width: '', height: '' });
    const moved = box.width !== Math.round(rs.start.width) || box.height !== Math.round(rs.start.height);
    if (moved && e.type === 'pointerup') this.saveCardSize({ width: box.width, height: box.height });
    else this.layoutCard();
  };

  private drawResize(box: Rect): void {
    Object.assign(this.card.style, {
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
  }
}

if (extensionAlive()) {
  window.__wordLens?.destroy();
  const instance = new WordLens();
  window.__wordLens = instance;
  instance.start().catch((e) => {
    // The extension was reloaded while starting: a fresh copy takes over, nothing to report.
    if (!extensionAlive() || isContextInvalidated(e)) return instance.destroy();
    console.warn('[Word Lens] failed to start', e);
  });
}
