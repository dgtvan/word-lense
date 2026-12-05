// Live regression cases: each selects an element on tests/live/page.html and checks the card loosely,
// because a real model words its answers differently from run to run.
export const cases = [
  {
    id: 'fr-word',
    title: 'French word in a sentence',
    expect: { kind: 'word', head: /dégringolade/i, meta: /French/i, text: /fall|collapse|drop|tumble|plunge/i },
  },
  {
    id: 'fr-inflected',
    title: 'Inflected French verb gives its dictionary form',
    expect: { kind: 'word', head: /aller/i, meta: /French/i, text: /go/i },
  },
  {
    id: 'de-word',
    title: 'German noun',
    expect: { kind: 'word', head: /Schadenfreude/i, meta: /German/i, text: /pleasure|joy|misfortune/i },
  },
  {
    id: 'es-sentence',
    title: 'Spanish proverb is explained as a whole',
    expect: { kind: 'phrase/sentence', meta: /Spanish/i, text: /late|never/i },
  },
  {
    id: 'ja-word',
    title: 'Japanese word',
    expect: { kind: 'word', head: /木漏れ日|komorebi/i, meta: /Japanese/i, text: /sun|light|tree|leaves/i },
  },
  {
    id: 'vi-sentence',
    title: 'Vietnamese proverb is explained as a whole',
    expect: { kind: 'phrase/sentence', meta: /Vietnamese/i, text: /persever|effort|patien|hard work|persist/i },
  },
  {
    id: 'en-idiom',
    title: 'English idiom',
    expect: { kind: 'any', head: /silver lining/i, text: /good|positive|hope|benefit|advantage/i },
  },
  {
    id: 'img-word',
    title: 'Word drawn in an image is read by Gemini directly (no OCR)',
    expect: { kind: 'word', head: /Fernweh/i, meta: /German/i, text: /travel|distant|far|wander/i, noOcr: true },
  },
];
