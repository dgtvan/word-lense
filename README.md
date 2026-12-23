# Word Lens

A Chrome and Edge extension for reading web pages in another language. Click the floating circle, drag over any
word, sentence or image on the page, and Word Lens shows what it means in English: definition, meaning in context,
pronunciation (with a listen button), part of speech and an example.

It works from a screenshot of the area you select, so it also reads text in images, canvases and embedded documents.

## Install (unpacked)

1. `npm install` then `npm run build`. The extension is built into `dist/`.
2. Edge: open `edge://extensions`, turn on **Developer mode**, click **Load unpacked**, choose the `dist` folder.
   Chrome: the same at `chrome://extensions`.
3. The Settings page opens. Add an AI profile (see below) and press **Test** on it.

Pages that were already open get the circle straight away. Browser pages (`edge://`, `chrome://`), the extension
stores and the browser's built-in PDF viewer can't run extensions, so the circle doesn't appear there.

## Using it

- **Click** the circle to start scan mode. The circle pulses and the pointer becomes a crosshair; the page itself is not shaded.
- **Drag** over any area. The explanation appears next to the circle. Select another area to look up something else.
- **Scroll** with the mouse wheel as usual while scanning.
- **Esc** or click the circle again to stop. The page then works normally.
- **Right-click and drag** the circle to move it. Each site remembers where you put it; Settings can reset every site.
- **Right-click** the circle and choose **Hide it from this website** to stop showing it on that site. To bring it
  back, remove the site from Settings → Where it shows → Hidden on these sites (you can also add sites there by hand).
- Toolbar button: turn Word Lens off everywhere, or hide or show it on the current site (the same list).
- Keyboard shortcut: **Alt+Shift+W** toggles scan mode (change it at `edge://extensions/shortcuts`).

## AI profiles

Settings holds an ordered list of profiles. Every lookup tries them from top to bottom:

1. Profiles that can read images (Gemini, built-in AI) are asked to read and explain the selection, one after another,
   until one answers.
2. If none answers, the first working OCR profile reads the text, and the profiles are tried again with that text.
   A profile that failed because of its key, quota, network or settings is not retried.

A profile that reaches its free-tier limit is skipped until the limit resets (or about an hour for daily limits).
The card shows which profile answered.

| Profile | Reads images | Explains | Runs |
|---|---|---|---|
| Gemini API | yes | yes | Google's servers; needs a key from https://aistudio.google.com/apikey |
| Browser built-in AI | Chrome: yes · Edge: no | yes, where available | on this computer |
| OCR library (Tesseract) | yes, text only | no | on this computer; English built in, other languages downloaded once |

Notes:

- **Edge:** Edge 158 has no built-in AI for extensions by default, so in Edge you need at least one Gemini profile.
  The settings page shows what your browser supports.
- **Privacy:** with a Gemini profile, the selected area (and the area around it) is sent to Google. On the free tier
  Google may use it to improve its products. Built-in AI and the OCR library never leave the computer.
- API keys are stored only in the browser on this computer (not synced, not encrypted).
- **Model:** the default `gemini-flash-lite-latest` answers in about a second. `gemini-flash-latest` gives
  similar answers but took 25 seconds to over a minute per lookup in testing, and is often too busy on the free tier.
- When Gemini says the model is busy, Word Lens tries again twice (after 1 and 2.5 seconds) before moving on to the
  next profile.

## Development

| Command | What it does |
|---|---|
| `npm run build` | Builds `dist/` (Vite; pages as ES modules, content script as one IIFE) |
| `npm test` | Unit tests (Vitest): lookup chain, parsing, geometry, Gemini requests, errors and retries |
| `npm run test:e2e` | Loads `dist/` into Playwright's Chromium and drives a test page; Gemini is a local mock, OCR is real. Add `-- --edge` to use installed Edge. Screenshots go to `test-results/` |
| `npm run test:live` | Same, against the real Gemini API: 8 lookups in French, German, Spanish, Japanese, Vietnamese, English and text in an image, plus a rejected key and falling through to the next profile. Needs a key (below). Add `-- --edge` for Edge, `-- --only=fr-word,ja-word` for some cases |
| `npm run test:regression` | Everything above in one go, with a summary. See below |
| `npm run typecheck` | TypeScript check |

### Regression suite

`npm run test:regression` runs typecheck, unit tests, build, the browser tests in Chromium and in Edge (if it is
installed), and the live Gemini tests (if a key is set). It exits with 1 if anything fails, and saves
`summary.md`, one log per suite and every screenshot to `test-results/regression/<UTC time>/`.

Options (after `--`): `--no-live` (no Gemini quota used), `--no-edge`, `--live-edge` (live tests in Edge too),
`--headed` (show the browser).

The live tests need a Gemini key, in the `GEMINI_API_KEY` environment variable or in `.secrets/gemini-api-key`
(gitignored, one line). `GEMINI_MODEL` picks the model. A run uses about 12 requests of the free quota. A real
model words its answers differently each time, so the live cases check loosely: kind of answer, headword,
language and a few expected words in the explanation (see `tests/live/cases.mjs`). A case that Google turns away
(busy model or limit) is tried once more after 15 seconds.

Run it after every change, before loading the new `dist/` into the browser.

Layout:

- `src/content/`: the circle, scan overlay and result card (shadow DOM in the browser's top layer)
- `src/background/`: screenshots (`captureVisibleTab`) and routing
- `src/offscreen/`: hidden page that crops the screenshot and runs the lookup chain (OCR and built-in AI need a page)
- `src/ai/`: the lookup chain (`pipeline.ts`), prompt and answer format, and one file per profile type
- `src/options/`, `src/popup/`: settings page and toolbar popup

To add an explanation language, add it to `src/shared/languages.ts`. The prompts take the language as a parameter.
