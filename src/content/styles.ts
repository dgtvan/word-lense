export const CIRCLE_SIZE = 44;

/**
 * Scan-mode cursor: the user's Windows pointer (96 px accessibility arrow) with a small magnifier;
 * the click point is the arrow tip. Served from the extension, so a page's CSP can't block it.
 * Browsers fall back to the normal arrow where a cursor over 32 px would cover the browser UI.
 */
export const SCAN_CURSOR = { path: 'cursors/scan.png', hotspot: [2, 0] } as const;

type SvgSpec = { size: number; shapes: [tag: string, attrs: Record<string, string>][] };

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Builds an icon with DOM calls: innerHTML is blocked on pages that enforce Trusted Types. */
export function svgIcon(spec: SvgSpec): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(spec.size));
  svg.setAttribute('height', String(spec.size));
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of spec.shapes) {
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    svg.append(shape);
  }
  return svg;
}

export const LENS_ICON: SvgSpec = {
  size: 22,
  shapes: [
    ['circle', { cx: '10.5', cy: '10.5', r: '6', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.4' }],
    ['path', { d: 'M15 15l5 5', stroke: 'currentColor', 'stroke-width': '2.8', 'stroke-linecap': 'round' }],
  ],
};

export const SPEAKER_ICON: SvgSpec = {
  size: 16,
  shapes: [
    ['path', { d: 'M4 9v6h4l5 4V5L8 9H4z', fill: 'currentColor' }],
    [
      'path',
      {
        d: 'M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.8',
        'stroke-linecap': 'round',
      },
    ],
  ],
};

export const RESIZE_ICON: SvgSpec = {
  size: 16,
  shapes: [
    ['path', { d: 'M21 11L11 21M21 16.5L16.5 21', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round' }],
  ],
};

/** Inline style for the host element in the page. Everything is !important so page CSS can't move it. */
export const HOST_STYLE = [
  'all: initial',
  'position: fixed',
  'inset: 0',
  'width: auto',
  'height: auto',
  'max-width: none',
  'max-height: none',
  'margin: 0',
  'padding: 0',
  'border: 0',
  'background: transparent',
  'overflow: visible',
  'pointer-events: none',
  'z-index: 2147483647',
  'display: block',
  'visibility: visible',
  'opacity: 1',
  'transform: none',
  'filter: none',
  'contain: none',
  'color-scheme: light',
]
  .map((d) => `${d} !important`)
  .join('; ');

const LIGHT_THEME = `
  color-scheme: light;
  --fg: #0f172a; --fg-2: #334155; --fg-3: #475569; --muted: #64748b; --faint: #94a3b8;
  --surface: #ffffff; --surface-2: #f8fafc; --hover: #f1f5f9;
  --border: #e2e8f0; --border-2: #cbd5e1;
  --accent: #2563eb; --accent-strong: #1d4ed8; --focus: #93c5fd; --spinner-track: #dbeafe;
  --circle-bg: #ffffff; --circle-fg: #2563eb; --circle-border: #2563eb;
  --shadow: rgba(15, 23, 42, .25); --shadow-strong: rgba(15, 23, 42, .35);
  --hint-bg: #0f172a; --hint-fg: #ffffff; --hint-border: transparent;
  --error: #b91c1c; --notice-fg: #92400e; --notice-bg: #fffbeb; --notice-border: #fde68a;
`;

const DARK_THEME = `
  color-scheme: dark;
  --fg: #f1f5f9; --fg-2: #cbd5e1; --fg-3: #94a3b8; --muted: #94a3b8; --faint: #64748b;
  --surface: #1e293b; --surface-2: #0f172a; --hover: #334155;
  --border: #334155; --border-2: #475569;
  --accent: #3b82f6; --accent-strong: #2563eb; --focus: #60a5fa; --spinner-track: #1e3a8a;
  --circle-bg: #1e293b; --circle-fg: #93c5fd; --circle-border: #3b82f6;
  --shadow: rgba(0, 0, 0, .5); --shadow-strong: rgba(0, 0, 0, .6);
  --hint-bg: #1e293b; --hint-fg: #f1f5f9; --hint-border: #475569;
  --error: #f87171; --notice-fg: #fcd34d; --notice-bg: rgba(245, 158, 11, .12); --notice-border: rgba(245, 158, 11, .35);
`;

export const SHADOW_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.root {
  position: absolute; inset: 0; pointer-events: none;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--fg);
  ${LIGHT_THEME}
}
.root[data-theme="dark"] { ${DARK_THEME} }
@media (prefers-color-scheme: dark) { .root[data-theme="system"] { ${DARK_THEME} } }

.circle {
  position: absolute; width: ${CIRCLE_SIZE}px; height: ${CIRCLE_SIZE}px; border-radius: 50%;
  display: grid; place-items: center; padding: 0; margin: 0; cursor: pointer; pointer-events: auto;
  background: var(--circle-bg); color: var(--circle-fg); border: 2px solid var(--circle-border);
  box-shadow: 0 4px 14px var(--shadow); user-select: none; touch-action: none;
  transition: background .15s, color .15s, box-shadow .15s, transform .1s;
}
.circle:hover { transform: scale(1.06); }
.circle:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.circle.dragging { cursor: grabbing; transform: scale(1.1); box-shadow: 0 8px 22px var(--shadow-strong); transition: none; }
.circle.active { background: var(--accent); color: #fff; border-color: var(--accent-strong); animation: pulse 1.8s ease-out infinite; }
.circle.busy::after {
  content: ""; position: absolute; inset: -6px; border-radius: 50%;
  border: 3px solid transparent; border-top-color: #f59e0b; animation: spin .8s linear infinite;
}
@keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(37, 99, 235, .55), 0 4px 14px var(--shadow); }
  100% { box-shadow: 0 0 0 14px rgba(37, 99, 235, 0), 0 4px 14px var(--shadow); } }
@keyframes spin { to { transform: rotate(360deg); } }

.menu {
  position: absolute; pointer-events: auto; padding: 4px; white-space: nowrap;
  background: var(--surface); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 8px 24px var(--shadow);
}
.menu button {
  display: block; width: 100%; padding: 7px 12px; border: 0; border-radius: 7px; background: transparent; color: var(--fg);
  font: inherit; font-size: 13px; text-align: left; cursor: pointer;
}
.menu button:hover, .menu button:focus-visible { background: var(--hover); outline: none; }

.overlay { position: absolute; inset: 0; pointer-events: auto; cursor: var(--scan-cursor, default); background: transparent; }
.overlay[hidden], .sel[hidden], .card[hidden], .hint[hidden] { display: none; }
.hint {
  position: absolute; top: 12px; left: 50%; transform: translateX(-50%); pointer-events: none;
  background: var(--hint-bg); color: var(--hint-fg); border: 1px solid var(--hint-border);
  padding: 6px 12px; border-radius: 999px; font-size: 13px;
  box-shadow: 0 4px 14px var(--shadow); white-space: nowrap;
}
.sel {
  position: absolute; border: 2px solid #2563eb; background: rgba(37, 99, 235, .06);
  border-radius: 2px; pointer-events: none;
}

.card {
  /* --card-w / --card-h: the largest the card gets (set when the reader resizes it). It shrinks to its content. */
  position: absolute; display: flex; flex-direction: column; box-sizing: border-box; pointer-events: auto;
  width: max-content; min-width: 220px; max-width: min(var(--card-w, 340px), calc(100vw - 16px));
  min-height: 0; max-height: min(var(--card-h, min(70vh, 520px)), calc(100vh - 16px));
  background: var(--surface); color: var(--fg); border: 1px solid var(--border); border-radius: 12px; cursor: auto;
  box-shadow: 0 12px 32px var(--shadow);
}
.card.resizing { max-width: none; max-height: none; outline: 2px dashed var(--accent); outline-offset: 2px; user-select: none; }
.card-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px 14px 10px; border-radius: inherit; }
.resize {
  position: absolute; width: 16px; height: 16px; padding: 0; border: 0; background: transparent; color: var(--fg-3);
  touch-action: none; z-index: 1; opacity: .9;
}
.resize:hover, .card.resizing .resize { opacity: 1; color: var(--accent); }
.resize svg { width: 100%; height: 100%; display: block; }
.resize[data-corner="br"] { right: 1px; bottom: 1px; cursor: nwse-resize; }
.resize[data-corner="bl"] { left: 1px; bottom: 1px; cursor: nesw-resize; transform: scaleX(-1); }
.resize[data-corner="tr"] { right: 1px; top: 1px; cursor: nesw-resize; transform: scaleY(-1); }
.resize[data-corner="tl"] { left: 1px; top: 1px; cursor: nwse-resize; transform: scale(-1); }
.head { display: flex; align-items: flex-start; gap: 8px; }
.title { flex: 1; min-width: 0; }
.word { font-size: 18px; font-weight: 650; word-break: break-word; }
.quote { font-size: 14px; font-weight: 500; color: var(--fg-2); font-style: italic; word-break: break-word; }
.quote::before { content: "“"; }
.quote::after { content: "”"; }
.ipa-row { display: flex; align-items: center; gap: 6px; color: var(--fg-3); margin-top: 2px; flex-wrap: wrap; }
.ipa { font-family: "Segoe UI", "Lucida Sans Unicode", "DejaVu Sans", sans-serif; }
.meta { color: var(--muted); font-size: 12px; margin-top: 2px; }
.icon-btn {
  border: 0; background: transparent; color: var(--fg-3); cursor: pointer; padding: 3px; border-radius: 6px;
  display: inline-grid; place-items: center; font: inherit; line-height: 1;
}
.icon-btn:hover { background: var(--hover); color: var(--fg); }
.close { font-size: 18px; width: 26px; height: 26px; }
.section { margin-top: 10px; }
.label { font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin-bottom: 2px; }
.example { color: var(--fg-2); }
.kw { margin: 4px 0 0; padding-left: 0; list-style: none; }
.kw li { margin-bottom: 4px; }
.kw b { font-weight: 600; }
.row { display: flex; justify-content: flex-end; }
[hidden] { display: none !important; }
.read-text { font-size: 18px; font-weight: 650; color: var(--fg); }

/* Editable target text: looks like the heading until you hover or focus it. */
.editable {
  white-space: pre-wrap; outline: none; border-radius: 6px; padding: 1px 4px; margin: -1px -4px;
  border: 1px dashed transparent; cursor: text; min-width: 2em;
}
.editable:hover { border-color: var(--border-2); background: var(--surface-2); }
.editable:focus { border-style: solid; border-color: var(--focus); background: var(--surface-2); }
.editable:empty::before { content: attr(data-placeholder); color: var(--faint); font-weight: 400; font-style: normal; }
.editable:empty::after { content: none; }
/* Several sentences: hovering one lights it up and fades the rest; a click keeps only it. */
.editable.pickable:not(:focus) { cursor: default; }
.editable.pickable:not(:focus):hover { border-color: transparent; background: transparent; }
.editable.pickable:not(:focus) .sent {
  cursor: pointer; border-radius: 4px; transition: opacity .12s, background-color .12s;
  -webkit-box-decoration-break: clone; box-decoration-break: clone;
}
.editable.pickable:not(:focus):has(.sent:hover) .sent:not(:hover) { opacity: .4; }
.editable.pickable:not(:focus) .sent:hover {
  background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--fg);
  text-decoration: underline 2px var(--accent); text-underline-offset: 3px;
}
.restore {
  border: 0; background: transparent; color: var(--accent); cursor: pointer; font: inherit; font-size: 12px;
  padding: 2px 0; margin-top: 2px; display: block;
}
.restore:hover { text-decoration: underline; }
.head .working { display: none; width: 14px; height: 14px; border-width: 2px; margin-top: 4px; }
.card.busy .head .working { display: block; }
.card.busy .section, .card.busy .ipa-row, .card.busy .details { opacity: .45; transition: opacity .15s; }
.notice { color: var(--notice-fg); background: var(--notice-bg); border: 1px solid var(--notice-border); border-radius: 8px; padding: 6px 8px; font-size: 13px; }
.details { margin-top: 8px; font-size: 12px; color: var(--muted); }
.details summary { cursor: pointer; }
.btn {
  border: 1px solid var(--border-2); background: var(--surface); color: var(--fg); border-radius: 8px; padding: 4px 10px;
  cursor: pointer; font: inherit; font-size: 12px;
}
.btn:hover { background: var(--hover); }
.spinner { width: 18px; height: 18px; border-radius: 50%; border: 3px solid var(--spinner-track); border-top-color: var(--accent); animation: spin .8s linear infinite; flex: none; }
.error-title { font-weight: 650; color: var(--error); }
.attempts { margin: 6px 0 0; padding-left: 16px; color: var(--fg-3); font-size: 12px; }
.empty { color: var(--fg-3); }
`;
