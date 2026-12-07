import type { Point, Rect } from './types';

export function normalizeRect(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

export function clampRect(r: Rect, width: number, height: number): Rect {
  const x = Math.max(0, Math.min(r.x, width));
  const y = Math.max(0, Math.min(r.y, height));
  return {
    x,
    y,
    width: Math.max(0, Math.min(r.x + r.width, width) - x),
    height: Math.max(0, Math.min(r.y + r.height, height) - y),
  };
}

/**
 * The area captured around a selection so the AI sees the surrounding sentence/paragraph.
 * Lines of text run horizontally, so the margin is wide; a few lines above and below are included.
 */
export function contextRect(sel: Rect, viewportWidth: number, viewportHeight: number): Rect {
  const padX = Math.max(sel.width * 1.5, 240);
  const padY = Math.max(sel.height * 2, 90);
  return clampRect(
    { x: sel.x - padX, y: sel.y - padY, width: sel.width + padX * 2, height: sel.height + padY * 2 },
    viewportWidth,
    viewportHeight,
  );
}

/** Converts a CSS-pixel rect to whole device pixels inside an image of the given size. */
export function toImageRect(r: Rect, scale: number, imageWidth: number, imageHeight: number): Rect {
  const x = Math.floor(r.x * scale);
  const y = Math.floor(r.y * scale);
  return clampRect(
    { x, y, width: Math.ceil((r.x + r.width) * scale) - x, height: Math.ceil((r.y + r.height) * scale) - y },
    imageWidth,
    imageHeight,
  );
}

/** Top-left corner for a circle whose centre is stored as a viewport fraction, kept fully on screen. */
export function circleTopLeft(pos: Point, size: number, vw: number, vh: number, margin = 4): Point {
  const cx = pos.x * vw;
  const cy = pos.y * vh;
  return {
    x: Math.round(Math.max(margin, Math.min(cx - size / 2, vw - size - margin))),
    y: Math.round(Math.max(margin, Math.min(cy - size / 2, vh - size - margin))),
  };
}

export function defaultCirclePosition(size: number, vw: number, vh: number): Point {
  return { x: (vw - 28 - size / 2) / vw, y: (vh - 140 - size / 2) / vh };
}

/**
 * Places a card next to the circle on the side with the most room, then keeps it inside the viewport.
 */
export function placeCard(
  circle: Rect,
  card: { width: number; height: number },
  vw: number,
  vh: number,
  gap = 12,
  margin = 8,
): Point {
  const roomRight = vw - (circle.x + circle.width) - gap - margin;
  const roomLeft = circle.x - gap - margin;
  const roomBelow = vh - (circle.y + circle.height) - gap - margin;
  const roomAbove = circle.y - gap - margin;
  const centreY = circle.y + circle.height / 2 - card.height / 2;
  const centreX = circle.x + circle.width / 2 - card.width / 2;

  const candidates: { fits: boolean; room: number; pos: Point }[] = [
    { fits: roomLeft >= card.width, room: roomLeft, pos: { x: circle.x - gap - card.width, y: centreY } },
    { fits: roomRight >= card.width, room: roomRight, pos: { x: circle.x + circle.width + gap, y: centreY } },
    { fits: roomAbove >= card.height, room: roomAbove, pos: { x: centreX, y: circle.y - gap - card.height } },
    { fits: roomBelow >= card.height, room: roomBelow, pos: { x: centreX, y: circle.y + circle.height + gap } },
  ];
  const fitting = candidates.filter((c) => c.fits);
  const best = (fitting.length ? fitting : candidates).reduce((a, b) => (b.room > a.room ? b : a));
  return {
    x: Math.round(Math.max(margin, Math.min(best.pos.x, vw - card.width - margin))),
    y: Math.round(Math.max(margin, Math.min(best.pos.y, vh - card.height - margin))),
  };
}

/** A card corner: t/b (top, bottom) + l/r (left, right). */
export type Corner = 'tl' | 'tr' | 'bl' | 'br';

export const CARD_MIN_SIZE = { width: 220, height: 120 };

/** The card corner farthest from the circle, where its resize grip goes. */
export function gripCorner(card: Rect, circle: Rect): Corner {
  const above = card.y + card.height <= circle.y;
  const left = card.x + card.width / 2 < circle.x + circle.width / 2;
  return `${above ? 't' : 'b'}${left ? 'l' : 'r'}` as Corner;
}

/**
 * The card's box while its `corner` is dragged by (dx, dy): the opposite corner stays put and the
 * size stays between the minimum and the viewport (less a margin on each side).
 */
export function resizeFrom(start: Rect, corner: Corner, dx: number, dy: number, vw: number, vh: number, margin = 8): Rect {
  const left = corner.endsWith('l');
  const top = corner.startsWith('t');
  const maxW = Math.max(CARD_MIN_SIZE.width, (left ? start.x + start.width : vw - start.x) - margin);
  const maxH = Math.max(CARD_MIN_SIZE.height, (top ? start.y + start.height : vh - start.y) - margin);
  const width = Math.round(Math.min(maxW, Math.max(CARD_MIN_SIZE.width, start.width + (left ? -dx : dx))));
  const height = Math.round(Math.min(maxH, Math.max(CARD_MIN_SIZE.height, start.height + (top ? -dy : dy))));
  return {
    x: left ? start.x + start.width - width : start.x,
    y: top ? start.y + start.height - height : start.y,
    width,
    height,
  };
}
