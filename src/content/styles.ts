export const CIRCLE_SIZE = 44;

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

export const SHADOW_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.root {
  position: absolute; inset: 0; pointer-events: none;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #0f172a;
}

.circle {
  position: absolute; width: ${CIRCLE_SIZE}px; height: ${CIRCLE_SIZE}px; border-radius: 50%;
  display: grid; place-items: center; padding: 0; margin: 0; cursor: pointer; pointer-events: auto;
  background: #ffffff; color: #2563eb; border: 2px solid #2563eb;
  box-shadow: 0 4px 14px rgba(15, 23, 42, .28); user-select: none; touch-action: none;
  transition: background .15s, color .15s, box-shadow .15s, transform .1s;
}
.circle:hover { transform: scale(1.06); }
.circle:focus-visible { outline: 3px solid #93c5fd; outline-offset: 2px; }
.circle.dragging { cursor: grabbing; transform: scale(1.1); box-shadow: 0 8px 22px rgba(15, 23, 42, .35); transition: none; }
.circle.active { background: #2563eb; color: #fff; border-color: #1d4ed8; animation: pulse 1.8s ease-out infinite; }
.circle.busy::after {
  content: ""; position: absolute; inset: -6px; border-radius: 50%;
  border: 3px solid transparent; border-top-color: #f59e0b; animation: spin .8s linear infinite;
}
@keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(37, 99, 235, .55), 0 4px 14px rgba(15,23,42,.28); }
  100% { box-shadow: 0 0 0 14px rgba(37, 99, 235, 0), 0 4px 14px rgba(15,23,42,.28); } }
@keyframes spin { to { transform: rotate(360deg); } }

.overlay { position: absolute; inset: 0; pointer-events: auto; cursor: crosshair; background: transparent; }
.overlay[hidden], .sel[hidden], .card[hidden], .hint[hidden] { display: none; }
.hint {
  position: absolute; top: 12px; left: 50%; transform: translateX(-50%); pointer-events: none;
  background: #0f172a; color: #fff; padding: 6px 12px; border-radius: 999px; font-size: 13px;
  box-shadow: 0 4px 14px rgba(15, 23, 42, .3); white-space: nowrap;
}
.sel {
  position: absolute; border: 2px solid #2563eb; background: rgba(37, 99, 235, .06);
  border-radius: 2px; pointer-events: none;
}

.card {
  position: absolute; width: 340px; max-height: min(70vh, 520px); overflow: auto; pointer-events: auto;
  background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; cursor: auto;
  box-shadow: 0 12px 32px rgba(15, 23, 42, .25); padding: 12px 14px 10px;
}
.head { display: flex; align-items: flex-start; gap: 8px; }
.title { flex: 1; min-width: 0; }
.word { font-size: 18px; font-weight: 650; word-break: break-word; }
.quote { font-size: 14px; font-weight: 500; color: #334155; font-style: italic; word-break: break-word; }
.quote::before { content: "“"; }
.quote::after { content: "”"; }
.ipa-row { display: flex; align-items: center; gap: 6px; color: #475569; margin-top: 2px; flex-wrap: wrap; }
.ipa { font-family: "Segoe UI", "Lucida Sans Unicode", "DejaVu Sans", sans-serif; }
.meta { color: #64748b; font-size: 12px; margin-top: 2px; }
.icon-btn {
  border: 0; background: transparent; color: #475569; cursor: pointer; padding: 3px; border-radius: 6px;
  display: inline-grid; place-items: center; font: inherit; line-height: 1;
}
.icon-btn:hover { background: #f1f5f9; color: #0f172a; }
.close { font-size: 18px; width: 26px; height: 26px; }
.section { margin-top: 10px; }
.label { font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: .04em; color: #64748b; margin-bottom: 2px; }
.example { color: #334155; }
.example .tr { color: #64748b; display: block; }
.kw { margin: 4px 0 0; padding-left: 0; list-style: none; }
.kw li { margin-bottom: 4px; }
.kw b { font-weight: 600; }
.row { display: flex; justify-content: flex-end; }
[hidden] { display: none !important; }
.read-text { font-size: 18px; font-weight: 650; color: #0f172a; }

/* Editable target text: looks like the heading until you hover or focus it. */
.editable {
  white-space: pre-wrap; outline: none; border-radius: 6px; padding: 1px 4px; margin: -1px -4px;
  border: 1px dashed transparent; cursor: text; min-width: 2em;
}
.editable:hover { border-color: #cbd5e1; background: #f8fafc; }
.editable:focus { border-style: solid; border-color: #93c5fd; background: #f8fafc; }
.editable:empty::before { content: attr(data-placeholder); color: #94a3b8; font-weight: 400; font-style: normal; }
.editable:empty::after { content: none; }
.head .working { display: none; width: 14px; height: 14px; border-width: 2px; margin-top: 4px; }
.card.busy .head .working { display: block; }
.card.busy .section, .card.busy .ipa-row, .card.busy .details { opacity: .45; transition: opacity .15s; }
.notice { color: #92400e; background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 6px 8px; font-size: 13px; }
.details { margin-top: 8px; font-size: 12px; color: #64748b; }
.details summary { cursor: pointer; }
.btn {
  border: 1px solid #cbd5e1; background: #fff; color: #0f172a; border-radius: 8px; padding: 4px 10px;
  cursor: pointer; font: inherit; font-size: 12px;
}
.btn:hover { background: #f8fafc; }
.loading { display: flex; align-items: center; gap: 10px; color: #334155; padding: 6px 0; }
.spinner { width: 18px; height: 18px; border-radius: 50%; border: 3px solid #dbeafe; border-top-color: #2563eb; animation: spin .8s linear infinite; flex: none; }
.error-title { font-weight: 650; color: #b91c1c; }
.attempts { margin: 6px 0 0; padding-left: 16px; color: #475569; font-size: 12px; }
.empty { color: #475569; }
`;
