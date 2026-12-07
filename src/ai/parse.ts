import type { KeyWord, LookupKind, LookupResult } from '../shared/types';
import { ProviderError } from './errors';

const KINDS: LookupKind[] = ['word', 'phrase', 'sentence', 'none'];

/** Pulls the first JSON object out of a model reply (tolerates code fences and stray text). */
export function extractJson(reply: string): unknown {
  const trimmed = reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        // fall through
      }
    }
  }
  throw new ProviderError('bad-response', 'The AI answer was not valid JSON.');
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** True when two strings differ only in case, spacing, quotes or end punctuation. */
function sameText(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[\s"'“”‘’«».,!?;:。！？…]+/g, ' ')
      .trim();
  return norm(a) === norm(b);
}

function inferKind(text: string): LookupKind {
  if (!text) return 'none';
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words <= 3) return 'word';
  return /[.!?。！？]\s*$/.test(text) ? 'sentence' : 'phrase';
}

export function normalizeResult(raw: unknown): LookupResult {
  if (!raw || typeof raw !== 'object') {
    throw new ProviderError('bad-response', 'The AI answer was empty.');
  }
  const o = raw as Record<string, unknown>;
  const text = str(o.text);
  const kind = KINDS.includes(o.kind as LookupKind) ? (o.kind as LookupKind) : inferKind(text);
  const keyWords: KeyWord[] = Array.isArray(o.keyWords)
    ? o.keyWords
        .filter((k): k is Record<string, unknown> => !!k && typeof k === 'object')
        .map((k) => ({
          word: str(k.word),
          pronunciation: str(k.pronunciation),
          partOfSpeech: str(k.partOfSpeech),
          definition: str(k.definition),
        }))
        .filter((k) => k.word && k.definition)
        .slice(0, 3)
    : [];
  const result: LookupResult = {
    kind: text ? kind : 'none',
    text,
    headword: str(o.headword),
    language: str(o.language),
    languageCode: str(o.languageCode),
    pronunciation: str(o.pronunciation),
    partOfSpeech: str(o.partOfSpeech),
    definition: str(o.definition),
    translation: str(o.translation),
    meaningInContext: str(o.meaningInContext),
    example: str(o.example),
    keyWords,
  };
  // When the text is already in the reader's language, models often echo it back as its own translation.
  if (sameText(result.translation, result.text)) result.translation = '';
  if (result.kind !== 'none' && !result.definition && !result.translation && !result.meaningInContext) {
    throw new ProviderError('bad-response', 'The AI answer had no explanation in it.');
  }
  return result;
}

export function parseReply(reply: string): LookupResult {
  return normalizeResult(extractJson(reply));
}
