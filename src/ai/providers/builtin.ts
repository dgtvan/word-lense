import type { TextInput } from '../pipeline';
import type { Langs, LookupResult } from '../../shared/types';
import { ProviderError, toProviderError } from '../errors';
import { parseReply } from '../parse';
import { RESULT_SCHEMA, imagePrompt, systemPrompt, textPrompt } from '../prompt';

type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available';

interface LMSession {
  prompt(input: unknown, options?: { signal?: AbortSignal; responseConstraint?: unknown }): Promise<string>;
  clone(options?: { signal?: AbortSignal }): Promise<LMSession>;
  destroy(): void;
}

interface LMOptions {
  initialPrompts?: { role: 'system' | 'user' | 'assistant'; content: string }[];
  expectedInputs?: { type: 'text' | 'image'; languages?: string[] }[];
  expectedOutputs?: { type: 'text'; languages?: string[] }[];
  monitor?: (m: EventTarget) => void;
  signal?: AbortSignal;
}

interface LanguageModelStatic {
  availability(options?: LMOptions): Promise<Availability>;
  create(options?: LMOptions): Promise<LMSession>;
}

function api(): LanguageModelStatic | undefined {
  return (globalThis as unknown as { LanguageModel?: LanguageModelStatic }).LanguageModel;
}

function options(withImage: boolean, lang: string): LMOptions {
  return {
    expectedInputs: [{ type: 'text', languages: ['en'] }, ...(withImage ? [{ type: 'image' as const }] : [])],
    expectedOutputs: [{ type: 'text', languages: [lang] }],
  };
}

export interface BuiltinStatus {
  api: boolean;
  text: Availability | 'missing';
  image: Availability | 'missing';
}

export async function builtinStatus(lang = 'en'): Promise<BuiltinStatus> {
  const lm = api();
  if (!lm) return { api: false, text: 'missing', image: 'missing' };
  const check = async (withImage: boolean): Promise<Availability> => {
    try {
      return await lm.availability(options(withImage, lang));
    } catch {
      return 'unavailable';
    }
  };
  return { api: true, text: await check(false), image: await check(true) };
}

const sessions = new Map<string, Promise<LMSession>>();

/**
 * Returns a ready base session (cloned per lookup so history doesn't build up).
 * Creating a session for a model that still has to be downloaded needs a user click, so lookups
 * pass allowDownload=false and the Settings page's Test button passes true.
 */
async function baseSession(
  withImage: boolean,
  lang: string,
  allowDownload: boolean,
  onDownloadProgress?: (fraction: number) => void,
): Promise<LMSession> {
  const lm = api();
  if (!lm) throw new ProviderError('not-in-browser', 'This browser has no built-in AI for extensions.');
  const key = `${withImage}:${lang}`;
  const cached = sessions.get(key);
  if (cached) return cached;

  const availability = await lm.availability(options(withImage, lang)).catch(() => 'unavailable' as const);
  if (availability === 'unavailable') {
    // When text doesn't work either, say so now, so pass 2 doesn't ask this profile again.
    const textToo = withImage && (await lm.availability(options(false, lang)).catch(() => 'unavailable' as const)) === 'unavailable';
    throw withImage && !textToo
      ? new ProviderError('unsupported', 'Built-in AI here cannot read images.')
      : new ProviderError('not-in-browser', 'Built-in AI is not available on this device or browser.');
  }
  if (availability !== 'available' && !allowDownload) {
    throw new ProviderError(
      'unavailable',
      availability === 'downloading'
        ? 'The built-in AI model is still downloading.'
        : 'The built-in AI model is not downloaded yet. Open Word Lens settings and press Test on this profile.',
    );
  }
  const created = lm
    .create({
      ...options(withImage, lang),
      initialPrompts: [{ role: 'system', content: systemPrompt(lang === 'en' ? 'English' : lang) }],
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => onDownloadProgress?.((e as ProgressEvent).loaded));
      },
    })
    .catch((e: unknown) => {
      sessions.delete(key);
      throw toProviderError(e);
    });
  sessions.set(key, created);
  return created;
}

async function ask(session: LMSession, input: unknown, signal: AbortSignal): Promise<LookupResult> {
  const s = await session.clone({ signal });
  try {
    let reply: string;
    try {
      reply = await s.prompt(input, { signal, responseConstraint: RESULT_SCHEMA });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotSupportedError') {
        reply = await s.prompt(input, { signal });
      } else {
        throw e;
      }
    }
    return parseReply(reply);
  } catch (e) {
    throw toProviderError(e);
  } finally {
    s.destroy();
  }
}

export async function builtinExplainImage(
  images: { selection: Blob; contextMarked: Blob },
  langNames: Langs,
  langCode: string,
  signal: AbortSignal,
  allowDownload = false,
  targetText?: string,
): Promise<LookupResult> {
  const session = await baseSession(true, langCode, allowDownload);
  return ask(
    session,
    [
      {
        role: 'user',
        content: [
          { type: 'text', value: 'Image 1 (the selected area):' },
          { type: 'image', value: images.selection },
          { type: 'text', value: 'Image 2 (surrounding area, selection outlined in red):' },
          { type: 'image', value: images.contextMarked },
          { type: 'text', value: imagePrompt(langNames, targetText) },
        ],
      },
    ],
    signal,
  );
}

export async function builtinExplainText(
  input: TextInput,
  langNames: Langs,
  langCode: string,
  signal: AbortSignal,
  allowDownload = false,
): Promise<LookupResult> {
  const session = await baseSession(false, langCode, allowDownload);
  return ask(session, textPrompt(langNames, input.text, input.context, input.corrected), signal);
}

/** Creates (and if needed downloads) the model; must be called from a user click. */
export async function builtinPrepare(
  withImage: boolean,
  langCode: string,
  onDownloadProgress: (fraction: number) => void,
): Promise<void> {
  await baseSession(withImage, langCode, true, onDownloadProgress);
}
