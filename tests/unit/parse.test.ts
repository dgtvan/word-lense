import { describe, expect, it } from 'vitest';
import { extractJson, normalizeResult, parseReply } from '../../src/ai/parse';

describe('parse', () => {
  it('reads JSON wrapped in a code fence', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('finds JSON inside other text', () => {
    expect(extractJson('Sure! {"a": {"b": 2}} hope it helps')).toEqual({ a: { b: 2 } });
  });

  it('rejects text with no JSON', () => {
    expect(() => extractJson('no json here')).toThrow(/not valid JSON/);
  });

  it('fills missing fields and trims keyWords', () => {
    const r = normalizeResult({
      kind: 'sentence',
      text: 'Il pleut des cordes.',
      translation: "It's raining cats and dogs.",
      keyWords: [{ word: 'a', definition: 'x' }, { word: 'b', definition: 'y' }, { word: 'c', definition: 'z' }, { word: 'd', definition: 'w' }, { word: '' }],
    });
    expect(r.kind).toBe('sentence');
    expect(r.definition).toBe('');
    expect(r.keyWords).toHaveLength(3);
  });

  it('infers the kind when the model gives an unknown one', () => {
    expect(normalizeResult({ kind: 'idiom', text: 'chat', definition: 'cat' }).kind).toBe('word');
  });

  it('treats an empty text as no text', () => {
    expect(parseReply('{"kind":"word","text":""}').kind).toBe('none');
  });

  it('rejects an answer without any explanation', () => {
    expect(() => parseReply('{"kind":"word","text":"chat"}')).toThrow(/no explanation/);
  });

  it('drops a translation that only repeats the text', () => {
    const r = normalizeResult({
      kind: 'word',
      text: 'volunteer',
      definition: 'a person who offers to do something',
      translation: 'Volunteer',
      example: 'The stage hypnotist invited a volunteer from the audience.',
    });
    expect(r.translation).toBe('');
    expect(r.example).toBe('The stage hypnotist invited a volunteer from the audience.');
  });

  it('shows the example without a translation, even if the AI sends one', () => {
    const r = normalizeResult({
      kind: 'word',
      text: 'chat',
      definition: 'cat',
      example: 'Le chat dort.',
      exampleTranslation: 'The cat is sleeping.',
    });
    expect(r.example).toBe('Le chat dort.');
    expect(r).not.toHaveProperty('exampleTranslation');
  });
});
