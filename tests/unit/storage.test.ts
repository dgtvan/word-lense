import { describe, expect, it } from 'vitest';
import { circlePositionFor, DEFAULT_SETTINGS, siteFromInput, withDefaults } from '../../src/shared/storage';

describe('withDefaults', () => {
  it('starts with no saved circle positions', () => {
    expect(withDefaults(undefined).circlePositions).toEqual({});
  });

  it('drops the shared position v1 stored', () => {
    const s = withDefaults({ circlePosition: { x: 0.7, y: 0.2 } });
    expect(s.circlePositions).toEqual({});
    expect('circlePosition' in s).toBe(false);
  });

  it('keeps usable per-site positions and drops broken ones', () => {
    const s = withDefaults({
      circlePositions: { 'a.com': { x: 0.5, y: 0.5 }, 'b.com': { x: null }, 'c.com': 'nope' },
    });
    expect(s.circlePositions).toEqual({ 'a.com': { x: 0.5, y: 0.5 } });
  });
});

describe('siteFromInput', () => {
  it('takes the hostname from a hostname, host:port or full address', () => {
    expect(siteFromInput(' Mail.Example.com ')).toBe('mail.example.com');
    expect(siteFromInput('localhost:3000')).toBe('localhost');
    expect(siteFromInput('example.com/inbox?a=1')).toBe('example.com');
    expect(siteFromInput('http://example.com:8080/x')).toBe('example.com');
  });

  it('gives nothing for text that is not a site', () => {
    expect(siteFromInput('')).toBe('');
    expect(siteFromInput('not a site')).toBe('');
  });
});

describe('circlePositionFor', () => {
  it('gives each site its own spot and null for sites with none', () => {
    const settings = { ...DEFAULT_SETTINGS, circlePositions: { 'a.com': { x: 0.1, y: 0.2 } } };
    expect(circlePositionFor(settings, 'a.com')).toEqual({ x: 0.1, y: 0.2 });
    expect(circlePositionFor(settings, 'b.com')).toBeNull();
  });
});
