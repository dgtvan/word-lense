import { toImageRect } from '../shared/geometry';
import type { Rect } from '../shared/types';
import type { LookupImages } from './pipeline';

const MAX_CONTEXT_SIDE = 1600;
const MIN_SELECTION_HEIGHT = 120;
const MAX_SELECTION_UPSCALE = 3;

function canvas(w: number, h: number): OffscreenCanvas {
  return new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
}

function ctx2d(c: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available.');
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

/**
 * Cuts the screenshot into the three images a lookup needs. Rects are in CSS pixels of a viewport
 * viewportWidth wide; the screenshot is in device pixels.
 */
export async function prepareImages(
  screenshot: Blob,
  selection: Rect,
  context: Rect,
  viewportWidth: number,
): Promise<LookupImages> {
  const bitmap = await createImageBitmap(screenshot);
  try {
    const scale = bitmap.width / viewportWidth;
    const sel = toImageRect(selection, scale, bitmap.width, bitmap.height);
    const ctxRect = toImageRect(context, scale, bitmap.width, bitmap.height);
    if (sel.width < 2 || sel.height < 2) throw new Error('The selected area is empty.');

    const up = Math.min(MAX_SELECTION_UPSCALE, Math.max(1, MIN_SELECTION_HEIGHT / sel.height));
    const selCanvas = canvas(sel.width * up, sel.height * up);
    const sc = ctx2d(selCanvas);
    sc.fillStyle = '#fff';
    sc.fillRect(0, 0, selCanvas.width, selCanvas.height);
    sc.drawImage(bitmap, sel.x, sel.y, sel.width, sel.height, 0, 0, selCanvas.width, selCanvas.height);

    const down = Math.min(1, MAX_CONTEXT_SIDE / Math.max(ctxRect.width, ctxRect.height));
    const plainCanvas = canvas(ctxRect.width * down, ctxRect.height * down);
    ctx2d(plainCanvas).drawImage(
      bitmap,
      ctxRect.x,
      ctxRect.y,
      ctxRect.width,
      ctxRect.height,
      0,
      0,
      plainCanvas.width,
      plainCanvas.height,
    );

    const markedCanvas = canvas(plainCanvas.width, plainCanvas.height);
    const mc = ctx2d(markedCanvas);
    mc.drawImage(plainCanvas, 0, 0);
    const line = Math.max(2, Math.round(3 * down * scale));
    mc.strokeStyle = '#ff0000';
    mc.lineWidth = line;
    mc.strokeRect(
      (sel.x - ctxRect.x) * down - line / 2,
      (sel.y - ctxRect.y) * down - line / 2,
      sel.width * down + line,
      sel.height * down + line,
    );

    const [s, m, p] = await Promise.all([
      selCanvas.convertToBlob({ type: 'image/png' }),
      markedCanvas.convertToBlob({ type: 'image/png' }),
      plainCanvas.convertToBlob({ type: 'image/png' }),
    ]);
    return { selection: s, contextMarked: m, contextPlain: p };
  } finally {
    bitmap.close();
  }
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}
