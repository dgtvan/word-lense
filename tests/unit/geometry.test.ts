import { describe, expect, it } from 'vitest';
import { circleTopLeft, contextRect, gripCorner, normalizeRect, placeCard, resizeFrom, toImageRect } from '../../src/shared/geometry';

describe('geometry', () => {
  it('normalizes a rect dragged up and left', () => {
    expect(normalizeRect({ x: 50, y: 40 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, width: 40, height: 20 });
  });

  it('expands the context around the selection and stays in the viewport', () => {
    const c = contextRect({ x: 10, y: 10, width: 100, height: 20 }, 800, 600);
    expect(c.x).toBe(0);
    expect(c.y).toBe(0);
    expect(c.width).toBeGreaterThan(100);
    expect(c.x + c.width).toBeLessThanOrEqual(800);
    expect(c.height).toBeGreaterThanOrEqual(30 + 90);
  });

  it('scales CSS pixels to device pixels', () => {
    expect(toImageRect({ x: 10.5, y: 20, width: 100, height: 30 }, 2, 2000, 2000)).toEqual({ x: 21, y: 40, width: 200, height: 60 });
  });

  it('keeps the circle on screen', () => {
    expect(circleTopLeft({ x: 1, y: 1 }, 44, 800, 600)).toEqual({ x: 752, y: 552 });
    expect(circleTopLeft({ x: 0, y: 0 }, 44, 800, 600)).toEqual({ x: 4, y: 4 });
  });

  it('puts the card left of a circle on the right edge', () => {
    const p = placeCard({ x: 740, y: 300, width: 44, height: 44 }, { width: 340, height: 200 }, 800, 600);
    expect(p.x + 340).toBeLessThanOrEqual(740);
    expect(p.y).toBeGreaterThanOrEqual(8);
  });

  it('puts the card right of a circle on the left edge', () => {
    const p = placeCard({ x: 10, y: 300, width: 44, height: 44 }, { width: 340, height: 200 }, 800, 600);
    expect(p.x).toBeGreaterThanOrEqual(54);
  });

  it('puts the card above or below when there is no room at the sides', () => {
    const p = placeCard({ x: 180, y: 500, width: 44, height: 44 }, { width: 340, height: 200 }, 400, 800);
    expect(p.y + 200).toBeLessThanOrEqual(500);
  });
});

describe('card resizing', () => {
  const circle = { x: 1200, y: 600, width: 44, height: 44 };

  it('puts the grip on the corner away from the circle', () => {
    expect(gripCorner({ x: 840, y: 400, width: 340, height: 400 }, circle)).toBe('bl');
    expect(gripCorner({ x: 1260, y: 400, width: 340, height: 400 }, circle)).toBe('br');
    expect(gripCorner({ x: 1000, y: 100, width: 340, height: 400 }, circle)).toBe('tl');
  });

  it('keeps the opposite corner in place', () => {
    const start = { x: 840, y: 400, width: 340, height: 300 };
    expect(resizeFrom(start, 'bl', -60, 50, 1280, 800)).toEqual({ x: 780, y: 400, width: 400, height: 350 });
    expect(resizeFrom(start, 'br', 20, 0, 1280, 800)).toEqual({ x: 840, y: 400, width: 360, height: 300 });
    expect(resizeFrom(start, 'tl', 0, -100, 1280, 800)).toEqual({ x: 840, y: 300, width: 340, height: 400 });
  });

  it('stays between the minimum size and the viewport', () => {
    const start = { x: 840, y: 400, width: 340, height: 300 };
    expect(resizeFrom(start, 'bl', 500, -500, 1280, 800)).toMatchObject({ width: 220, height: 120 });
    expect(resizeFrom(start, 'bl', -2000, 2000, 1280, 800)).toEqual({ x: 8, y: 400, width: 1172, height: 392 });
  });
});
