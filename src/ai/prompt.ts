import type { Langs } from '../shared/types';

/** JSON Schema of the answer every AI profile must return. */
export const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['word', 'phrase', 'sentence', 'none'] },
    text: { type: 'string' },
    headword: { type: 'string' },
    language: { type: 'string' },
    languageCode: { type: 'string' },
    pronunciation: { type: 'string' },
    partOfSpeech: { type: 'string' },
    definition: { type: 'string' },
    translation: { type: 'string' },
    meaningInContext: { type: 'string' },
    example: { type: 'string' },
    keyWords: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          word: { type: 'string' },
          pronunciation: { type: 'string' },
          partOfSpeech: { type: 'string' },
          definition: { type: 'string' },
        },
        required: ['word', 'pronunciation', 'partOfSpeech', 'definition'],
      },
    },
  },
  required: [
    'kind',
    'text',
    'headword',
    'language',
    'languageCode',
    'pronunciation',
    'partOfSpeech',
    'definition',
    'translation',
    'meaningInContext',
    'example',
    'keyWords',
  ],
} as const;

export function systemPrompt(lang: string): string {
  return [
    'You are Word Lens, a reading assistant for people reading web pages in a language that is not their first language.',
    `You explain words and sentences in ${lang}, simply and accurately, like a good learner's dictionary.`,
    'Always answer with one JSON object that matches the requested fields. No markdown, no text outside the JSON.',
  ].join(' ');
}

/** `langs` holds language names (e.g. "English", "Vietnamese"), not codes. */
function fieldRules(langs: Langs): string {
  const lang = langs.explain;
  const to = langs.translate;
  return `Fill the JSON fields like this (write explanations in ${lang}):
- text: the target text exactly as written (fix obvious recognition errors).
- kind: "word" for one word or one fixed expression (phrasal verb, idiom, compound of up to about 4 words); "phrase" for a longer group of words that is not a full sentence; "sentence" for one or more sentences; "none" if there is no readable text.
- language: English name of the target's language. languageCode: its BCP-47 code (e.g. "fr", "de", "vi", "ja").
- headword: for "word", its dictionary form (e.g. the infinitive of a verb); otherwise "".
- pronunciation: IPA of the target as spoken in its language, between slashes. For a phrase or sentence only if it has 8 words or fewer, otherwise "".
- partOfSpeech: for "word" (e.g. "noun (feminine)", "verb, past participle"); otherwise "".
- definition: for "word", a clear learner's-dictionary definition in ${lang} of the sense used here; otherwise "".
- translation: a natural ${to} translation of the target as used here (always ${to}, whatever language the explanations are in); "" if the target is already in ${to}.
- meaningInContext: for "word", one or two sentences on what it means in this exact context. For "phrase"/"sentence", explain in plain ${lang} what it really means and why: idioms, grammar, implied meaning, cultural references, for a reader who knows each word but still doesn't get it.
- example: for "word", one short new example sentence in the target's language using the same sense, with no translation; otherwise "".
- keyWords: for "phrase"/"sentence", up to 3 of the hardest words (word, pronunciation, partOfSpeech, definition in ${lang}); for "word", [].`;
}

/**
 * Prompt for the image path. When the reader has corrected the text by hand, `targetText` is that
 * text: it replaces whatever is readable in the image, and the images are only context.
 */
export function imagePrompt(langs: Langs, targetText?: string): string {
  const corrected = targetText?.trim()
    ? `The reader corrected the text of the selection by hand to exactly this, and this is the target:
<<<
${targetText.trim()}
>>>
Take it exactly as given (do not re-read it from the image, do not shorten or "fix" it). Use both images only as context to pick the right meaning.`
    : 'Read the text inside the selected area: that is the target. If a word is cut off at the edge of the selection, take the whole word as shown in image 2. Use the rest of image 2 only as context to pick the right meaning.';
  return `Image 1 is exactly the area of a web page the reader selected. Image 2 shows the surrounding part of the page, with the selected area outlined by a red rectangle.
${corrected}

${fieldRules(langs)}`;
}

/** Prompt for the text path. `corrected` means the reader typed the target, so it is exact. */
export function textPrompt(langs: Langs, text: string, context: string, corrected = false): string {
  const origin = corrected
    ? 'The reader selected this text on a web page and corrected it by hand. Take it exactly as given; do not change it.'
    : 'The reader selected this text on a web page. It was read by OCR, so it may contain small recognition errors; fix obvious ones.';
  return `${origin}
Target:
<<<
${text}
>>>
Surrounding text on the page, for context only (may also contain OCR errors):
<<<
${context || '(none)'}
>>>

${fieldRules(langs)}`;
}
