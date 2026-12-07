import type { Langs } from './types';

/**
 * Languages Word Lens can write explanations in. v1 ships English only; adding a language here
 * makes it selectable in Settings and is passed through to every prompt.
 */
export const EXPLAIN_LANGUAGES: { code: string; name: string }[] = [{ code: 'en', name: 'English' }];

/** Languages the Translation section can translate into. */
export const TRANSLATE_LANGUAGES: { code: string; name: string }[] = [
  { code: 'vi', name: 'Vietnamese' },
  { code: 'en', name: 'English' },
  { code: 'zh', name: 'Chinese (Simplified)' },
  { code: 'zh-TW', name: 'Chinese (Traditional)' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'th', name: 'Thai' },
  { code: 'id', name: 'Indonesian' },
  { code: 'hi', name: 'Hindi' },
  { code: 'ar', name: 'Arabic' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'es', name: 'Spanish' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'it', name: 'Italian' },
  { code: 'ru', name: 'Russian' },
];

export function explainLanguageName(code: string): string {
  return EXPLAIN_LANGUAGES.find((l) => l.code === code)?.name ?? 'English';
}

export function translateLanguageName(code: string): string {
  return TRANSLATE_LANGUAGES.find((l) => l.code === code)?.name ?? 'Vietnamese';
}

/** Language names for the prompts. */
export function langNames(langs: Langs): Langs {
  return { explain: explainLanguageName(langs.explain), translate: translateLanguageName(langs.translate) };
}
