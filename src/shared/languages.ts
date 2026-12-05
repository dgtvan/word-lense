/**
 * Languages Word Lens can write explanations in. v1 ships English only; adding a language here
 * makes it selectable in Settings and is passed through to every prompt.
 */
export const EXPLAIN_LANGUAGES: { code: string; name: string }[] = [{ code: 'en', name: 'English' }];

export function explainLanguageName(code: string): string {
  return EXPLAIN_LANGUAGES.find((l) => l.code === code)?.name ?? 'English';
}
