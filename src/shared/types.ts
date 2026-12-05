export type ProfileType = 'gemini' | 'builtin' | 'ocr';

interface BaseProfile {
  id: string;
  name: string;
  enabled: boolean;
}

export interface GeminiProfile extends BaseProfile {
  type: 'gemini';
  apiKey: string;
  model: string;
  /** Overrides the Gemini API base URL (proxies, tests). Empty means Google's endpoint. */
  endpoint?: string;
}

export interface BuiltinProfile extends BaseProfile {
  type: 'builtin';
}

export interface OcrProfile extends BaseProfile {
  type: 'ocr';
  /** Tesseract language codes, e.g. ["eng"], ["eng", "fra"]. */
  languages: string[];
}

export type Profile = GeminiProfile | BuiltinProfile | OcrProfile;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Settings {
  /** Master switch: show the circle on web pages. */
  enabled: boolean;
  /** Hostnames where the circle is hidden. */
  hiddenSites: string[];
  /** Language code that explanations are written in. Only "en" in v1. */
  explainLanguage: string;
  /** Circle centre as a fraction of the viewport (0..1), shared by all sites. Null = default spot. */
  circlePosition: Point | null;
}

export type LookupKind = 'word' | 'phrase' | 'sentence' | 'none';

export interface KeyWord {
  word: string;
  pronunciation: string;
  partOfSpeech: string;
  definition: string;
}

export interface LookupResult {
  kind: LookupKind;
  text: string;
  headword: string;
  language: string;
  languageCode: string;
  pronunciation: string;
  partOfSpeech: string;
  definition: string;
  translation: string;
  meaningInContext: string;
  example: string;
  exampleTranslation: string;
  keyWords: KeyWord[];
}

export type Stage = 'image' | 'ocr' | 'text';

export interface Attempt {
  profileId: string;
  profileName: string;
  stage: Stage;
  ok: boolean;
  error?: string;
  code?: string;
}

export type LookupOutcome =
  | { ok: true; result: LookupResult; via: string; ocrVia?: string; attempts: Attempt[] }
  | {
      ok: false;
      error: string;
      attempts: Attempt[];
      /** Text the OCR profile read, when it worked but nothing could explain it. */
      readText?: string;
      ocrVia?: string;
      /** OCR ran and found no text: a result for the user, not a failure. */
      noText?: boolean;
    };

/** Profile id -> epoch ms until which the profile is skipped (e.g. after a quota error). */
export type Cooldowns = Record<string, number>;
