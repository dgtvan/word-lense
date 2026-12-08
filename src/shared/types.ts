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

export type Theme = 'dark' | 'light' | 'system';

/** How scan mode starts: holding a key combination (released = stop), or only by clicking the circle. */
export type ScanTrigger = 'hold' | 'click';

export interface Settings {
  /** Master switch: show the circle on web pages. */
  enabled: boolean;
  /** Hostnames where the circle is hidden. */
  hiddenSites: string[];
  /** Language code that explanations are written in. Only "en" in v1. */
  explainLanguage: string;
  /** Language code the Translation section translates into: the reader's most comfortable language. */
  translateLanguage: string;
  /** Show the Translation section on the card. */
  showTranslation: boolean;
  /** Colours of the circle and card. "system" follows the browser's light/dark setting. */
  theme: Theme;
  /** "hold": scan mode lasts while holdKeys are held (the circle still toggles it). "click": the circle only. */
  scanTrigger: ScanTrigger;
  /** The key combination held for scan mode; see shared/shortcut.ts for the key names. */
  holdKeys: string[];
  /**
   * Where the circle sits on each site: hostname -> centre as a fraction of the viewport (0..1).
   * A site with no entry of its own uses the default spot.
   */
  circlePositions: Record<string, Point>;
  /**
   * The largest the result card gets, in CSS pixels, as the reader last resized it; shared by all
   * sites. The card is smaller when its content is, and scrolls when the content is bigger. Null = default.
   */
  cardSize: { width: number; height: number } | null;
}

/** Language codes a lookup is written in. */
export interface Langs {
  /** Explanations, definitions and examples. */
  explain: string;
  /** The Translation field. */
  translate: string;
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
