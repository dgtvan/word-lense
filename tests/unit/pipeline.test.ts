import { describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../../src/ai/errors';
import { runLookup, type Providers } from '../../src/ai/pipeline';
import type { LookupResult, Profile } from '../../src/shared/types';

const result = (text: string): LookupResult => ({
  kind: 'word', text, headword: text, language: 'French', languageCode: 'fr', pronunciation: '', partOfSpeech: 'noun',
  definition: `def of ${text}`, translation: '', meaningInContext: '', example: '', keyWords: [],
});

const gemini = (id: string, enabled = true): Profile => ({ id, type: 'gemini', name: id, enabled, apiKey: 'k', model: 'm' });
const builtin = (id = 'builtin'): Profile => ({ id, type: 'builtin', name: id, enabled: true });
const ocr = (id = 'ocr'): Profile => ({ id, type: 'ocr', name: id, enabled: true, languages: ['eng'] });

type Behaviour = Partial<Record<string, { image?: () => LookupResult; text?: () => LookupResult; ocr?: () => string }>>;

function fakeProviders(b: Behaviour) {
  const calls: string[] = [];
  const providers: Providers<string> = {
    async explainImage(p, _images, _lang, _signal, targetText) {
      calls.push(`image:${p.id}${targetText ? `:${targetText}` : ''}`);
      const f = b[p.id]?.image;
      if (!f) throw new ProviderError('unavailable', 'no image');
      return f();
    },
    async ocr(p) {
      calls.push(`ocr:${p.id}`);
      const f = b[p.id]?.ocr;
      if (!f) throw new ProviderError('unavailable', 'ocr broke');
      return { text: f(), context: 'ctx' };
    },
    async explainText(p, o) {
      calls.push(`text:${p.id}:${o.text}${o.corrected ? ':corrected' : ''}`);
      const f = b[p.id]?.text;
      if (!f) throw new ProviderError('unavailable', 'no text');
      return f();
    },
  };
  return { providers, calls };
}

const base = { cooldowns: {}, images: 'img', lang: { explain: 'en', translate: 'vi' }, now: () => 1_000_000 };

describe('runLookup', () => {
  it('uses the first image profile that works', async () => {
    const { providers, calls } = fakeProviders({ g2: { image: () => result('a') } });
    const { outcome } = await runLookup({ ...base, providers, profiles: [gemini('g1'), gemini('g2'), ocr()] });
    expect(outcome.ok && outcome.via).toBe('g2');
    expect(calls).toEqual(['image:g1', 'image:g2']);
  });

  it('skips disabled profiles', async () => {
    const { providers, calls } = fakeProviders({ g1: { image: () => result('a') }, g2: { image: () => result('b') } });
    const { outcome } = await runLookup({ ...base, providers, profiles: [gemini('g1', false), gemini('g2')] });
    expect(outcome.ok && outcome.via).toBe('g2');
    expect(calls).toEqual(['image:g2']);
  });

  it('falls back to OCR then a text explainer that could not read images', async () => {
    const { providers, calls } = fakeProviders({
      builtin: { image: () => { throw new ProviderError('unsupported', 'no images'); }, text: () => result('mot') },
      ocr: { ocr: () => 'mot' },
    });
    const { outcome } = await runLookup({ ...base, providers, profiles: [gemini('g1'), builtin(), ocr()] });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.via).toBe('builtin');
      expect(outcome.ocrVia).toBe('ocr');
    }
    // g1's failure ("unavailable") may be image-specific, so it gets a text try in pass 2.
    expect(calls).toEqual(['image:g1', 'image:builtin', 'ocr:ocr', 'text:g1:mot', 'text:builtin:mot']);
  });

  it('does not retry a profile in pass 2 after a key or quota failure', async () => {
    const { providers, calls } = fakeProviders({
      g1: { image: () => { throw new ProviderError('auth', 'bad key'); }, text: () => result('x') },
      builtin: { image: () => { throw new ProviderError('unsupported', 'no images'); }, text: () => result('mot') },
      ocr: { ocr: () => 'mot' },
    });
    const { outcome } = await runLookup({ ...base, providers, profiles: [gemini('g1'), builtin(), ocr()] });
    expect(outcome.ok && outcome.via).toBe('builtin');
    expect(calls).toEqual(['image:g1', 'image:builtin', 'ocr:ocr', 'text:builtin:mot']);
  });

  it('puts a profile that hit its quota on cooldown and skips it next time', async () => {
    const { providers } = fakeProviders({
      g1: { image: () => { throw new ProviderError('quota', 'Quota exceeded', 30_000); } },
      g2: { image: () => result('b') },
    });
    const first = await runLookup({ ...base, providers, profiles: [gemini('g1'), gemini('g2')] });
    expect(first.cooldowns.g1).toBe(1_000_000 + 30_000);

    const spy = vi.fn(providers.explainImage);
    const second = await runLookup({
      ...base, cooldowns: first.cooldowns, providers: { ...providers, explainImage: spy }, profiles: [gemini('g1'), gemini('g2')],
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(second.outcome.attempts[0]).toMatchObject({ profileId: 'g1', ok: false, code: 'quota' });
  });

  it('forgets cooldowns that have expired', async () => {
    const { providers, calls } = fakeProviders({ g1: { image: () => result('a') } });
    await runLookup({ ...base, cooldowns: { g1: 999_999 }, providers, profiles: [gemini('g1')] });
    expect(calls).toEqual(['image:g1']);
  });

  it('reports no text when OCR finds nothing', async () => {
    const { providers } = fakeProviders({
      builtin: { image: () => { throw new ProviderError('unsupported', 'no images'); }, text: () => result('x') },
      ocr: { ocr: () => '  ' },
    });
    const { outcome } = await runLookup({ ...base, providers, profiles: [builtin(), ocr()] });
    expect(outcome).toMatchObject({ ok: false, noText: true, error: 'No readable text found in the selected area.' });
  });

  it('with only an OCR profile, returns the text it read and says to add Gemini', async () => {
    const { providers } = fakeProviders({ ocr: { ocr: () => 'word' } });
    const { outcome } = await runLookup({ ...base, providers, profiles: [ocr()] });
    expect(outcome).toMatchObject({ ok: false, readText: 'word', ocrVia: 'ocr' });
    if (!outcome.ok) expect(outcome.error).toMatch(/only reads text.*add a Gemini profile/);
  });

  it('asks a browser without built-in AI only once, and keeps the OCR text (default profiles in Edge)', async () => {
    const noApi = () => { throw new ProviderError('not-in-browser', 'This browser has no built-in AI for extensions.'); };
    const { providers, calls } = fakeProviders({ builtin: { image: noApi, text: noApi }, ocr: { ocr: () => 'your' } });
    const { outcome } = await runLookup({ ...base, providers, profiles: [builtin(), ocr()] });
    expect(calls).toEqual(['image:builtin', 'ocr:ocr']);
    expect(outcome).toMatchObject({ ok: false, readText: 'your' });
    if (!outcome.ok) {
      expect(outcome.error).toMatch(/None of the AI profiles could explain it.*Gemini/);
      expect(outcome.attempts.filter((a) => !a.ok)).toHaveLength(1);
    }
  });

  it('times out a slow profile and moves on', async () => {
    const providers: Providers<string> = {
      explainImage: (p, _i, _l, signal) =>
        p.id === 'slow'
          ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('a', 'AbortError'))))
          : Promise.resolve(result('fast')),
      ocr: async () => ({ text: '', context: '' }),
      explainText: async () => result('t'),
    };
    const { outcome } = await runLookup({
      ...base, providers, profiles: [gemini('slow'), gemini('fast')], timeouts: { gemini: 20 },
    });
    expect(outcome.ok && outcome.via).toBe('fast');
    expect(outcome.attempts[0]).toMatchObject({ profileId: 'slow', code: 'timeout' });
  });

  it('says so when no profile is enabled', async () => {
    const { providers } = fakeProviders({});
    const { outcome } = await runLookup({ ...base, providers, profiles: [gemini('g1', false)] });
    expect(outcome.ok).toBe(false);
  });

  describe('text the reader edited', () => {
    it('explains the edited text with the same images and never runs OCR', async () => {
      const { providers, calls } = fakeProviders({ g1: { image: () => result('serendipity') } });
      const { outcome } = await runLookup({
        ...base,
        providers,
        profiles: [gemini('g1'), ocr()],
        targetText: '  serendipity  ',
      });
      expect(outcome.ok && outcome.via).toBe('g1');
      expect(calls).toEqual(['image:g1:serendipity']);
    });

    it('explains it as text when the screenshot is gone', async () => {
      const { providers, calls } = fakeProviders({ g1: { text: () => result('serendipity') } });
      const { outcome } = await runLookup({
        ...base,
        images: null,
        providers,
        profiles: [gemini('g1'), ocr()],
        targetText: 'serendipity',
      });
      expect(outcome.ok && outcome.via).toBe('g1');
      expect(calls).toEqual(['text:g1:serendipity:corrected']);
    });

    it('keeps the edited text on the card when nothing can explain it', async () => {
      const { providers } = fakeProviders({});
      const { outcome } = await runLookup({ ...base, providers, profiles: [gemini('g1')], targetText: 'serendipity' });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.readText).toBe('serendipity');
    });

    it('says so when there is no screenshot and no text to explain', async () => {
      const { providers } = fakeProviders({});
      const { outcome } = await runLookup({ ...base, images: null, providers, profiles: [gemini('g1'), ocr()] });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error).toMatch(/screenshot expired/i);
    });
  });

});
