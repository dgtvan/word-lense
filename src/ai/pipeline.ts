import type { Attempt, Cooldowns, Langs, LookupOutcome, LookupResult, Profile } from '../shared/types';
import { ProviderError, toProviderError, withTimeout } from './errors';

export interface LookupImages {
  /** Exactly the selected area (upscaled when small). */
  selection: Blob;
  /** Surrounding area with the selection outlined in red, for vision models. */
  contextMarked: Blob;
  /** Surrounding area without the outline, for OCR. */
  contextPlain: Blob;
}

export interface TextInput {
  text: string;
  context: string;
  /** The reader typed or corrected this text by hand, so it is exact and must not be "fixed". */
  corrected?: boolean;
}

/** What each profile type can do. Implementations live in ./providers. */
export interface Providers<I = LookupImages> {
  explainImage(profile: Profile, images: I, lang: Langs, signal: AbortSignal, targetText?: string): Promise<LookupResult>;
  ocr(profile: Profile, images: I, signal: AbortSignal): Promise<TextInput>;
  explainText(profile: Profile, input: TextInput, lang: Langs, signal: AbortSignal): Promise<LookupResult>;
}

export interface LookupRequest<I = LookupImages> {
  profiles: Profile[];
  cooldowns: Cooldowns;
  /** The captured images, or null when the screenshot is gone and only text can be explained. */
  images: I | null;
  lang: Langs;
  /** Text the reader typed or corrected: it replaces OCR as the target of the lookup. */
  targetText?: string;
  providers: Providers<I>;
  now?: () => number;
  onProgress?: (text: string) => void;
  timeouts?: Partial<Record<Profile['type'], number>>;
}

const DEFAULT_TIMEOUTS: Record<Profile['type'], number> = {
  gemini: 30_000,
  builtin: 90_000,
  ocr: 60_000,
};

const canReadImages = (p: Profile) => p.type === 'gemini' || p.type === 'builtin';
/** Failures that would happen again for a text request, so pass 2 doesn't retry the profile. */
const NOT_RETRIED = new Set(['quota', 'auth', 'network', 'config', 'not-in-browser']);
const canExplainText = (p: Profile) => p.type === 'gemini' || p.type === 'builtin';

export function quotaCooldownMs(err: ProviderError): number {
  if (err.retryAfterMs && err.retryAfterMs > 0) return err.retryAfterMs;
  return /per\s*day|daily|PerDay/i.test(err.message) ? 60 * 60_000 : 60_000;
}

function describe(err: ProviderError, now: number, cooldownUntil?: number): string {
  if (err.code === 'quota' && cooldownUntil) {
    const mins = Math.max(1, Math.round((cooldownUntil - now) / 60_000));
    return `Limit reached; skipped for about ${mins} min.`;
  }
  return err.message;
}

/**
 * Runs a lookup through the profiles in order.
 * Pass 1: each enabled profile that can read images is asked to read and explain the selection.
 * Pass 2 (only if pass 1 found no answer): the first working OCR profile reads the text, then each
 * profile that can explain text is tried; profiles that failed in pass 1 because of their key, quota,
 * network or settings are not retried.
 */
export async function runLookup<I>(req: LookupRequest<I>): Promise<{ outcome: LookupOutcome; cooldowns: Cooldowns }> {
  const now = req.now ?? Date.now;
  const timeouts = { ...DEFAULT_TIMEOUTS, ...req.timeouts };
  const cooldowns: Cooldowns = Object.fromEntries(Object.entries(req.cooldowns).filter(([, until]) => until > now()));
  const attempts: Attempt[] = [];
  const failed = new Set<string>();
  const enabled = req.profiles.filter((p) => p.enabled);

  const run = async <T>(profile: Profile, stage: Attempt['stage'], fn: (s: AbortSignal) => Promise<T>) => {
    const until = cooldowns[profile.id];
    if (until && until > now()) {
      attempts.push({
        profileId: profile.id,
        profileName: profile.name,
        stage,
        ok: false,
        code: 'quota',
        error: describe(new ProviderError('quota', ''), now(), until),
      });
      return undefined;
    }
    try {
      const value = await withTimeout(timeouts[profile.type], fn);
      attempts.push({ profileId: profile.id, profileName: profile.name, stage, ok: true });
      return value;
    } catch (e) {
      const err = toProviderError(e);
      if (err.code === 'quota') cooldowns[profile.id] = now() + quotaCooldownMs(err);
      if (NOT_RETRIED.has(err.code)) failed.add(profile.id);
      attempts.push({
        profileId: profile.id,
        profileName: profile.name,
        stage,
        ok: false,
        code: err.code,
        error: describe(err, now(), cooldowns[profile.id]),
      });
      return undefined;
    }
  };

  if (enabled.length === 0) {
    return { outcome: { ok: false, error: 'No AI profiles are turned on. Open Settings to add one.', attempts }, cooldowns };
  }

  const target = req.targetText?.trim();
  const images = req.images;

  if (images) {
    for (const p of enabled.filter(canReadImages)) {
      req.onProgress?.('Looking it up…');
      const result = await run(p, 'image', (s) => req.providers.explainImage(p, images, req.lang, s, target));
      if (result) return { outcome: { ok: true, result, via: p.name, attempts }, cooldowns };
    }
  }

  const ocrProfiles = enabled.filter((p) => p.type === 'ocr');
  const explainers = enabled.filter((p) => canExplainText(p) && !failed.has(p.id));
  const addGemini = enabled.some((p) => p.type === 'gemini')
    ? ''
    : ' To get explanations, add a Gemini profile with a free API key in Settings.';

  // The reader gave us the text, so there is nothing to read: go straight to the text explainers.
  if (target) {
    for (const p of explainers) {
      req.onProgress?.('Looking it up…');
      const input = { text: target, context: '', corrected: true };
      const result = await run(p, 'text', (s) => req.providers.explainText(p, input, req.lang, s));
      if (result) return { outcome: { ok: true, result, via: p.name, attempts }, cooldowns };
    }
    const error = enabled.some(canExplainText)
      ? `None of the AI profiles could explain it.${addGemini}`
      : `No AI profile can explain text.${addGemini || ' Turn on a Gemini or built-in AI profile.'}`;
    return { outcome: { ok: false, error, attempts, readText: target }, cooldowns };
  }

  if (!images) {
    return { outcome: { ok: false, error: 'The screenshot expired. Please select the area again.', attempts }, cooldowns };
  }

  if (ocrProfiles.length === 0) {
    return { outcome: { ok: false, error: `None of the AI profiles could answer.${addGemini}`, attempts }, cooldowns };
  }

  let ocr: TextInput | undefined;
  let ocrVia = '';
  for (const p of ocrProfiles) {
    req.onProgress?.('Reading the text…');
    ocr = await run(p, 'ocr', async (s) => {
      const r = await req.providers.ocr(p, images, s);
      if (!r.text.trim()) throw new ProviderError('no-text', 'No readable text found in the selected area.');
      return r;
    });
    if (ocr) {
      ocrVia = p.name;
      break;
    }
  }
  if (!ocr) {
    const noText = attempts.some((a) => a.code === 'no-text');
    return {
      outcome: {
        ok: false,
        error: noText ? 'No readable text found in the selected area.' : `None of the AI profiles could answer.${addGemini}`,
        attempts,
        ...(noText ? { noText: true } : {}),
      },
      cooldowns,
    };
  }

  for (const p of explainers) {
    req.onProgress?.('Looking it up…');
    const result = await run(p, 'text', (s) => req.providers.explainText(p, ocr!, req.lang, s));
    if (result) return { outcome: { ok: true, result, via: p.name, ocrVia, attempts }, cooldowns };
  }
  const error = enabled.some(canExplainText)
    ? `None of the AI profiles could explain it.${addGemini}`
    : `${ocrVia} only reads text.${addGemini || ' Turn on a Gemini or built-in AI profile to explain it.'}`;
  return { outcome: { ok: false, error, attempts, readText: ocr.text, ocrVia }, cooldowns };
}
