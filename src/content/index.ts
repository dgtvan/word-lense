import { circleTopLeft, contextRect, defaultCirclePosition, normalizeRect, placeCard } from '../shared/geometry';
import type { CaptureResponse, ContentRequest, TabMessage } from '../shared/messages';
import { DEFAULT_SETTINGS, isHiddenOn } from '../shared/storage';
import type { LookupOutcome, Point, Rect, Settings } from '../shared/types';
import { el, normalizeText, renderLoading, renderOutcome, type CardActions } from './card';
import { CIRCLE_SIZE, HOST_STYLE, LENS_ICON, SHADOW_CSS, svgIcon } from './styles';

const HOST_TAG = 'word-lens-root';
const MIN_SELECTION = 5;
/** How long the reader has to stop typing before the edited text is looked up. */
const EDIT_DEBOUNCE_MS = 800;

declare global {
  interface Window {
    __wordLens?: { destroy(): void };
  }
}

function nextPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 40))));
}

function isContextInvalidated(e: unknown): boolean {
  return /context invalidated|Extension context/i.test(String((e as Error)?.message ?? e));
}

class WordLens {
  private settings: Settings = DEFAULT_SETTINGS;
  private host: HTMLElement | null = null;
  private circle!: HTMLButtonElement;
  private overlay!: HTMLElement;
  private hint!: HTMLElement;
  private sel!: HTMLElement;
  private card!: HTMLElement;
  private scanning = false;
  private requestSeq = 0;
  private position: Point | null = null;
  private drag: { pointerId: number; dx: number; dy: number } | null = null;
  private selStart: (Point & { pointerId: number }) | null = null;
  /** The last captured area, kept so edited text is explained in the same page context. */
  private lastCapture: { captureId: string; selection: Rect; context: Rect; viewportWidth: number } | null = null;
  /** The text the card is showing in its editable field, and the typing timer. */
  private shownText = '';
  private editTimer: ReturnType<typeof setTimeout> | undefined;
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
  };

  async start(): Promise<void> {
    const { settings } = await chrome.storage.local.get('settings');
    // A second copy of this script may have been injected (e.g. on install) while we were waiting.
    if (this.destroyed) return;
    this.settings = { ...DEFAULT_SETTINGS, ...(settings as Partial<Settings> | undefined) };
    chrome.storage.onChanged.addListener(this.onStorage);
    chrome.runtime.onMessage.addListener(this.onMessage);
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown, true);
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

  private shouldShow(): boolean {
    return this.settings.enabled && !isHiddenOn(this.settings, location.hostname);
  }

  private apply(): void {
    if (this.destroyed) return;
    if (this.shouldShow()) {
      this.mount();
      this.position = this.settings.circlePosition;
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

    this.hint = el('div', 'hint', 'Scan mode · drag over any area · Esc or click the circle to stop');
    this.sel = el('div', 'sel');
    this.sel.hidden = true;
    this.overlay = el('div', 'overlay', this.hint, this.sel);
    this.overlay.hidden = true;
    this.card = el('div', 'card');
    this.card.hidden = true;
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-label', 'Word Lens result');
    this.circle = el('button', 'circle', svgIcon(LENS_ICON)) as HTMLButtonElement;
    this.circle.type = 'button';
    this.circle.title = 'Word Lens: click to scan, right-drag to move';
    this.circle.setAttribute('aria-label', 'Word Lens: scan mode');
    const root = el('div', 'root', this.overlay, this.card, this.circle);
    shadow.append(root);

    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
      root.addEventListener(type, (e) => e.stopPropagation());
    }
    this.circle.addEventListener('pointerdown', this.onCirclePointerDown);
    this.circle.addEventListener('pointermove', this.onCirclePointerMove);
    this.circle.addEventListener('pointerup', this.onCirclePointerUp);
    this.circle.addEventListener('pointercancel', this.onCirclePointerUp);
    this.circle.addEventListener('contextmenu', (e) => e.preventDefault());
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
    this.layoutCard();
  }

  private onCirclePointerDown = (e: PointerEvent): void => {
    if (e.button !== 2) return;
    e.preventDefault();
    const r = this.circle.getBoundingClientRect();
    this.drag = { pointerId: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    this.circle.setPointerCapture(e.pointerId);
    this.circle.classList.add('dragging');
  };

  private onCirclePointerMove = (e: PointerEvent): void => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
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
    this.drag = null;
    this.circle.classList.remove('dragging');
    if (this.circle.hasPointerCapture(e.pointerId)) this.circle.releasePointerCapture(e.pointerId);
    if (this.position) {
      this.settings = { ...this.settings, circlePosition: this.position };
      chrome.storage.local.set({ settings: this.settings }).catch(() => undefined);
    }
  };

  // ---- scan mode ------------------------------------------------------------------------------

  private toggleScan(): void {
    if (this.scanning) this.exitScan();
    else this.enterScan();
  }

  private enterScan(): void {
    if (!this.host) return;
    this.scanning = true;
    this.overlay.hidden = false;
    this.hint.hidden = false;
    this.circle.classList.add('active');
    this.circle.setAttribute('aria-pressed', 'true');
    this.placeHost();
  }

  private exitScan(): void {
    this.scanning = false;
    this.requestSeq++;
    this.selStart = null;
    if (!this.host) return;
    this.overlay.hidden = true;
    this.overlay.classList.remove('has-sel');
    this.sel.hidden = true;
    this.circle.classList.remove('active', 'busy');
    this.circle.setAttribute('aria-pressed', 'false');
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
      return;
    }
    this.drawSelection(rect);
    void this.lookup(rect);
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
    // Esc inside the editable text undoes the edit; the field handles it.
    if (e.key === 'Escape' && this.activeEditable()) return;
    if (e.key === 'Escape' && this.scanning) {
      e.preventDefault();
      e.stopPropagation();
      this.exitScan();
    }
  };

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

      this.circle.classList.add('busy');
      this.showCard(renderLoading('Reading the selected area…', this.cardActions));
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
    this.showCard(renderOutcome(outcome, this.cardActions));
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
    this.showCard(renderOutcome(outcome, this.cardActions, { editedText: text }), true);
  }

  private onMessage = (msg: TabMessage): void => {
    if (msg.type === 'wl:toggle-scan') {
      if (this.host) this.toggleScan();
    } else if (msg.type === 'wl:progress' && msg.requestId === this.requestSeq && this.host && !this.card.hidden) {
      const status = this.card.querySelector('.status');
      if (status) status.textContent = msg.text;
    }
  };

  private onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== 'local' || !changes.settings) return;
    this.settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue as Partial<Settings> | undefined) };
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
    const node = field.firstChild;
    const range = document.createRange();
    if (node?.nodeType === Node.TEXT_NODE) {
      range.setStart(node, Math.min(offset, node.textContent?.length ?? 0));
      range.collapse(true);
    } else {
      range.selectNodeContents(field);
      range.collapse(false);
    }
    const sel = this.shadowSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }

  private showCard(content: HTMLElement[], keepEditing = false): void {
    if (!this.host) return;
    const caret = keepEditing ? this.caretOffset() : null;
    const scroll = this.card.scrollTop;
    this.card.replaceChildren(...content);
    this.card.hidden = false;
    this.card.scrollTop = keepEditing ? scroll : 0;
    this.shownText = (this.card.querySelector('.editable')?.textContent ?? '').trim();
    if (caret !== null) this.restoreCaret(caret);
    this.layoutCard();
  }

  private hideCard(): void {
    if (!this.host) return;
    clearTimeout(this.editTimer);
    this.lastCapture = null;
    this.shownText = '';
    this.card.hidden = true;
    this.card.classList.remove('busy');
    this.card.replaceChildren();
    this.circle.classList.remove('busy');
  }

  private layoutCard(): void {
    if (!this.host || this.card.hidden) return;
    const size = this.card.getBoundingClientRect();
    const pos = placeCard(this.circleRect(), { width: size.width, height: size.height }, innerWidth, innerHeight);
    this.card.style.left = `${pos.x}px`;
    this.card.style.top = `${pos.y}px`;
  }
}

window.__wordLens?.destroy();
const instance = new WordLens();
window.__wordLens = instance;
instance.start().catch((e) => console.warn('[Word Lens] failed to start', e));
