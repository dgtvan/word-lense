import { describe, expect, it } from 'vitest';
import { splitSentences } from '../../src/content/card';

describe('splitSentences', () => {
  it('keeps one sentence whole', () => {
    expect(splitSentences('The market fell sharply this morning.')).toEqual(['The market fell sharply this morning.']);
  });

  it('splits several sentences and joins back to the same text', () => {
    const text = 'is quite easy to do in today’s world. You start to survive on the conceptual level. And then';
    const parts = splitSentences(text);
    expect(parts.map((p) => p.trim())).toEqual([
      'is quite easy to do in today’s world.',
      'You start to survive on the conceptual level.',
      'And then',
    ]);
    expect(parts.join('')).toBe(text);
  });

  it('keeps a closing quote or bracket with its sentence', () => {
    const parts = splitSentences('He said “stop.” Then he left!');
    expect(parts.map((p) => p.trim())).toEqual(['He said “stop.”', 'Then he left!']);
  });

  it('does not make a sentence of punctuation alone', () => {
    const parts = splitSentences('First one. — Second one.');
    expect(parts.every((p) => /\p{L}/u.test(p))).toBe(true);
  });
});
