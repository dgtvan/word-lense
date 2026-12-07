import type { TextInput } from '../pipeline';
import type { GeminiProfile, Langs, LookupResult } from '../../shared/types';
import { ProviderError, toProviderError } from '../errors';
import { parseReply } from '../parse';
import { RESULT_SCHEMA, imagePrompt, systemPrompt, textPrompt } from '../prompt';

export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com';

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

function baseUrl(profile: Pick<GeminiProfile, 'endpoint'>): string {
  return (profile.endpoint?.trim() || GEMINI_ENDPOINT).replace(/\/+$/, '');
}

function modelId(model: string): string {
  return model.trim().replace(/^models\//, '');
}

/** Gemini's responseSchema uses the OpenAPI subset with upper-case type names. */
export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    out[k] = k === 'type' && typeof v === 'string' ? v.toUpperCase() : toGeminiSchema(v);
  }
  return out;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function parseDuration(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined;
  const m = /^(\d+(?:\.\d+)?)s$/.exec(s.trim());
  return m ? Math.ceil(parseFloat(m[1]) * 1000) : undefined;
}

/** Maps a failed Gemini HTTP response to a ProviderError. */
export async function geminiError(res: Response): Promise<ProviderError> {
  let message = `Gemini returned HTTP ${res.status}.`;
  let status = '';
  let retryAfterMs: number | undefined;
  let reasons: string[] = [];
  try {
    const body = (await res.json()) as {
      error?: { message?: string; status?: string; details?: Record<string, unknown>[] };
    };
    if (body.error?.message) message = body.error.message;
    status = body.error?.status ?? '';
    for (const d of body.error?.details ?? []) {
      if (typeof d['@type'] === 'string' && d['@type'].endsWith('RetryInfo')) retryAfterMs = parseDuration(d.retryDelay);
      if (typeof d.reason === 'string') reasons.push(d.reason);
      const violations = d.violations as { quotaId?: string }[] | undefined;
      if (Array.isArray(violations)) reasons = reasons.concat(violations.map((v) => v.quotaId ?? ''));
    }
  } catch {
    // body wasn't JSON
  }
  const detail = [message, ...reasons.filter(Boolean)].join(' ');
  if (res.status === 429 || status === 'RESOURCE_EXHAUSTED') return new ProviderError('quota', detail, retryAfterMs);
  if (res.status === 401 || res.status === 403 || reasons.includes('API_KEY_INVALID')) {
    return new ProviderError('auth', `API key rejected: ${message}`);
  }
  if (res.status === 404) return new ProviderError('config', `Model not found: ${message}`);
  if (res.status === 400) return new ProviderError('config', message);
  return new ProviderError('unavailable', message);
}

/** Delays before retrying a request the model was too busy for (HTTP 503, "high demand"). */
export const BUSY_RETRY_DELAYS_MS = [1000, 2500];

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });
}

async function generate(profile: GeminiProfile, parts: Part[], lang: Langs, signal: AbortSignal): Promise<string> {
  if (!profile.apiKey.trim()) throw new ProviderError('auth', 'No API key set for this profile.');
  if (!profile.model.trim()) throw new ProviderError('config', 'No model set for this profile.');
  for (let attempt = 0; ; attempt++) {
    try {
      return await generateOnce(profile, parts, lang, signal);
    } catch (e) {
      const busy = e instanceof ProviderError && e.code === 'unavailable';
      if (!busy || attempt >= BUSY_RETRY_DELAYS_MS.length || signal.aborted) throw e;
      await sleep(BUSY_RETRY_DELAYS_MS[attempt], signal);
    }
  }
}

async function generateOnce(profile: GeminiProfile, parts: Part[], lang: Langs, signal: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl(profile)}/v1beta/models/${encodeURIComponent(modelId(profile.model))}:generateContent`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': profile.apiKey.trim() },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt(lang.explain) }] },
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: toGeminiSchema(RESULT_SCHEMA),
        },
      }),
    });
  } catch (e) {
    throw toProviderError(e);
  }
  if (!res.ok) throw await geminiError(res);
  const body = (await res.json()) as {
    promptFeedback?: { blockReason?: string };
    candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  if (body.promptFeedback?.blockReason) {
    throw new ProviderError('blocked', `Gemini refused the request (${body.promptFeedback.blockReason}).`);
  }
  const candidate = body.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('');
  if (!text) {
    throw new ProviderError(
      candidate?.finishReason === 'SAFETY' ? 'blocked' : 'bad-response',
      `Gemini returned no answer${candidate?.finishReason ? ` (${candidate.finishReason})` : ''}.`,
    );
  }
  return text;
}

export async function geminiExplainImage(
  profile: GeminiProfile,
  images: { selection: Blob; contextMarked: Blob },
  lang: Langs,
  signal: AbortSignal,
  targetText?: string,
): Promise<LookupResult> {
  const parts: Part[] = [
    { text: 'Image 1 (the selected area):' },
    { inlineData: { mimeType: images.selection.type || 'image/png', data: await blobToBase64(images.selection) } },
    { text: 'Image 2 (surrounding area, selection outlined in red):' },
    { inlineData: { mimeType: images.contextMarked.type || 'image/png', data: await blobToBase64(images.contextMarked) } },
    { text: imagePrompt(lang, targetText) },
  ];
  return parseReply(await generate(profile, parts, lang, signal));
}

export async function geminiExplainText(
  profile: GeminiProfile,
  input: TextInput,
  lang: Langs,
  signal: AbortSignal,
): Promise<LookupResult> {
  const prompt = textPrompt(lang, input.text, input.context, input.corrected);
  return parseReply(await generate(profile, [{ text: prompt }], lang, signal));
}

/** Models that can't answer Word Lens requests (audio, image generation, agents) or don't accept a system instruction (Gemma). */
const UNSUITABLE_MODEL = /tts|image|banana|lyria|robotics|computer-use|transcribe|deep-research|antigravity|customtools|embedding|aqa|^gemma/i;

/** Lists the models this key can use for lookups, e.g. ["gemini-flash-latest", ...]. */
export async function geminiListModels(profile: Pick<GeminiProfile, 'apiKey' | 'endpoint'>): Promise<string[]> {
  const names: string[] = [];
  let pageToken = '';
  do {
    const url = `${baseUrl(profile)}/v1beta/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    let res: Response;
    try {
      res = await fetch(url, { headers: { 'x-goog-api-key': profile.apiKey.trim() } });
    } catch (e) {
      throw toProviderError(e);
    }
    if (!res.ok) throw await geminiError(res);
    const body = (await res.json()) as {
      models?: { name: string; supportedGenerationMethods?: string[] }[];
      nextPageToken?: string;
    };
    for (const m of body.models ?? []) {
      const id = modelId(m.name);
      if (m.supportedGenerationMethods?.includes('generateContent') && !UNSUITABLE_MODEL.test(id)) names.push(id);
    }
    pageToken = body.nextPageToken ?? '';
  } while (pageToken);
  return names;
}
