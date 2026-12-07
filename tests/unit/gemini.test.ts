import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUSY_RETRY_DELAYS_MS, geminiError, geminiExplainText, geminiListModels, toGeminiSchema } from '../../src/ai/providers/gemini';
import type { GeminiProfile } from '../../src/shared/types';

const profile: GeminiProfile = { id: 'g', type: 'gemini', name: 'g', enabled: true, apiKey: 'KEY', model: 'models/gemini-flash-latest' };
const LANGS = { explain: 'English', translate: 'Vietnamese' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('gemini', () => {
  it('upper-cases schema types', () => {
    expect(toGeminiSchema({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'array', items: { type: 'object' } } } })).toEqual({
      type: 'OBJECT', properties: { a: { type: 'STRING' }, b: { type: 'ARRAY', items: { type: 'OBJECT' } } },
    });
  });

  it('maps a 429 with RetryInfo to a quota error', async () => {
    const err = await geminiError(json(429, {
      error: {
        code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded',
        details: [
          { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '37s' },
        ],
      },
    }));
    expect(err.code).toBe('quota');
    expect(err.retryAfterMs).toBe(37_000);
    expect(err.message).toMatch(/PerDay/);
  });

  it('maps an invalid key to an auth error', async () => {
    const err = await geminiError(json(400, {
      error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid.', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] },
    }));
    expect(err.code).toBe('auth');
  });

  it('sends the key in a header and parses the answer', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      json(200, { candidates: [{ content: { parts: [{ text: '{"kind":"word","text":"chat","definition":"cat"}' }] } }] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const r = await geminiExplainText(profile, { text: 'chat', context: 'le chat dort' }, LANGS, new AbortController().signal);
    expect(r.definition).toBe('cat');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('KEY');
    expect(url).not.toContain('KEY');
    const body = JSON.parse(init.body as string);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.contents[0].parts[0].text).toContain('le chat dort');
  });

  it('retries when the model is busy, then answers', async () => {
    vi.useFakeTimers();
    const busy = () => json(503, { error: { code: 503, status: 'UNAVAILABLE', message: 'This model is currently experiencing high demand.' } });
    const ok = json(200, { candidates: [{ content: { parts: [{ text: '{"kind":"word","text":"chat","definition":"cat"}' }] } }] });
    const fetchMock = vi.fn().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(ok);
    vi.stubGlobal('fetch', fetchMock);
    const pending = geminiExplainText(profile, { text: 'chat', context: 'le chat dort' }, LANGS, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(BUSY_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0));
    expect((await pending).definition).toBe('cat');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('gives up on a busy model after the retries, and does not retry a rejected key', async () => {
    vi.useFakeTimers();
    const busy = vi.fn(async () => json(503, { error: { code: 503, status: 'UNAVAILABLE', message: 'high demand' } }));
    vi.stubGlobal('fetch', busy);
    const pending = geminiExplainText(profile, { text: 'chat', context: '' }, LANGS, new AbortController().signal).catch((e) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).code).toBe('unavailable');
    expect(busy).toHaveBeenCalledTimes(BUSY_RETRY_DELAYS_MS.length + 1);
    const rejected = vi.fn(async () => json(400, { error: { code: 400, message: 'API key not valid', details: [{ reason: 'API_KEY_INVALID' }] } }));
    vi.stubGlobal('fetch', rejected);
    expect((await geminiExplainText(profile, { text: 'chat', context: '' }, LANGS, new AbortController().signal).catch((e) => e)).code).toBe('auth');
    expect(rejected).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('lists only models that can answer lookups', async () => {
    const gen = ['generateContent'];
    vi.stubGlobal('fetch', vi.fn(async () => json(200, {
      models: [
        { name: 'models/gemini-flash-latest', supportedGenerationMethods: gen },
        { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: gen },
        { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: gen },
        { name: 'models/gemma-4-31b-it', supportedGenerationMethods: gen },
        { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: gen },
      ],
    })));
    expect(await geminiListModels(profile)).toEqual(['gemini-flash-latest', 'gemini-3.5-flash-lite']);
  });
});
