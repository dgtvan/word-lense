import type { LookupOutcome } from '../shared/types';
import { SPEAKER_ICON, svgIcon } from './styles';

type Child = Node | string | null | undefined | false;

export function el(tag: string, cls?: string, ...children: Child[]): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const c of children) if (c) e.append(c);
  return e;
}

export interface CardActions {
  close(): void;
  openSettings(): void;
  /** The reader changed the text. `immediate` skips the typing pause (Enter). */
  editText(text: string, immediate: boolean): void;
  /** The reader clicked one sentence of several: look up only that one. */
  pickSentence(sentence: string): void;
  /** Go back to the text the reader picked a sentence from. */
  restoreAll(): void;
}

/** What the card is showing on top of the outcome: the reader's own text, and whether a re-run is in flight. */
export interface CardView {
  /** Text the reader typed; shown instead of what the AI read back. */
  editedText?: string;
  /** Show the Translation section (off by default in Settings). */
  showTranslation?: boolean;
  /** The reader picked one sentence; offer to go back to all of them. */
  canRestore?: boolean;
}

/** A sentence selected over several lines arrives with line breaks; the lookup wants one line. */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Splits text into sentences, each with the whitespace that follows it, so joining them gives the
 * text back. Pieces without a letter or digit (a stray quote, a dash) join the sentence before them.
 */
export function splitSentences(text: string): string[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  const raw = Segmenter
    ? Array.from(new Segmenter(undefined, { granularity: 'sentence' }).segment(text), (s) => s.segment)
    : text.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*\s*|$)/g) ?? [text];
  const out: string[] = [];
  for (const piece of raw) {
    if (!piece) continue;
    if (out.length && !/[\p{L}\p{N}]/u.test(piece)) out[out.length - 1] += piece;
    else if (out.length && !/[\p{L}\p{N}]/u.test(out[out.length - 1])) out[out.length - 1] += piece;
    else out.push(piece);
  }
  return out;
}

function speak(text: string, lang: string): void {
  const synth = globalThis.speechSynthesis;
  if (!synth || !text) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  if (lang) {
    u.lang = lang;
    const base = lang.toLowerCase().split('-')[0];
    const voices = synth.getVoices();
    const voice =
      voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ??
      voices.find((v) => v.lang.toLowerCase().split('-')[0] === base);
    if (voice) u.voice = voice;
  }
  u.rate = 0.9;
  synth.speak(u);
}

function speakerButton(text: string, lang: string): HTMLElement {
  const b = el('button', 'icon-btn speak');
  b.setAttribute('type', 'button');
  b.setAttribute('title', 'Listen');
  b.setAttribute('aria-label', 'Listen to pronunciation');
  b.append(svgIcon(SPEAKER_ICON));
  b.addEventListener('click', () => speak(text, lang));
  return b;
}

function closeButton(actions: CardActions): HTMLElement {
  const b = el('button', 'icon-btn close', '×');
  b.setAttribute('type', 'button');
  b.setAttribute('title', 'Close');
  b.setAttribute('aria-label', 'Close');
  b.addEventListener('click', actions.close);
  return b;
}

function section(label: string, ...body: Child[]): HTMLElement {
  return el('div', 'section', el('div', 'label', label), ...body);
}

/** Which profile answered: not shown, kept for diagnostics and tests. */
function via(text: string): HTMLElement {
  const e = el('span', 'via', text);
  e.hidden = true;
  return e;
}

/**
 * The text the lookup was about, as an editable field. Typing in it looks the text up again
 * (the reader fixes words the AI misread, or joins a sentence broken over lines).
 */
function editableText(cls: string, text: string, actions: CardActions, placeholder: string): HTMLElement {
  const e = el('div', `${cls} editable`);
  const sentences = splitSentences(text);
  if (sentences.length > 1) {
    // Several sentences: each one is a target. Clicking one (without having started to edit)
    // keeps only it; dragging or Tab still edits the text as usual.
    e.classList.add('pickable');
    for (const s of sentences) {
      const body = s.trimEnd();
      e.append(el('span', 'sent', body), s.slice(body.length));
    }
    let wasEditing = false;
    let down: { x: number; y: number } | null = null;
    e.addEventListener('mousedown', (ev) => {
      const m = ev as MouseEvent;
      wasEditing = (e.getRootNode() as Document | ShadowRoot).activeElement === e;
      down = m.button === 0 ? { x: m.clientX, y: m.clientY } : null;
    });
    e.addEventListener('click', (ev) => {
      const m = ev as MouseEvent;
      const sent = (m.target as HTMLElement | null)?.closest?.('.sent');
      const moved = !down || Math.hypot(m.clientX - down.x, m.clientY - down.y) > 4;
      if (wasEditing || moved || !sent || !e.classList.contains('pickable') || m.shiftKey || m.ctrlKey || m.metaKey || m.altKey) return;
      const picked = normalizeText(sent.textContent ?? '');
      if (!picked) return;
      e.blur();
      actions.pickSentence(picked);
    });
  } else {
    e.textContent = text;
  }
  e.setAttribute('contenteditable', 'plaintext-only');
  e.setAttribute('role', 'textbox');
  e.setAttribute('aria-multiline', 'true');
  e.setAttribute('aria-label', 'Text to look up; edit it to look it up again');
  e.setAttribute('spellcheck', 'false');
  e.setAttribute(
    'title',
    sentences.length > 1
      ? 'Click a sentence to look up only that one. Drag or Tab into the text to edit it.'
      : 'Edit the text to look it up again',
  );
  e.dataset.placeholder = placeholder;
  e.dataset.original = text;
  e.addEventListener('input', () => {
    e.classList.remove('pickable');
    actions.editText(normalizeText(e.textContent ?? ''), false);
  });
  e.addEventListener('keydown', (ev) => {
    const key = (ev as KeyboardEvent).key;
    if (key === 'Enter') {
      ev.preventDefault();
      actions.editText(normalizeText(e.textContent ?? ''), true);
    } else if (key === 'Escape') {
      // Esc exits scan mode everywhere else; in the field it undoes the edit.
      ev.preventDefault();
      ev.stopPropagation();
      if (e.textContent !== e.dataset.original) {
        e.textContent = e.dataset.original ?? '';
        actions.editText(normalizeText(e.textContent), true);
      } else {
        e.blur();
      }
    }
  });
  return e;
}

/** Shown after the reader picked one sentence: brings the whole text and its result back. */
function restoreButton(actions: CardActions, view: CardView): HTMLElement | null {
  if (!view.canRestore) return null;
  const b = el('button', 'restore', '↶ All sentences');
  b.setAttribute('type', 'button');
  b.setAttribute('title', 'Go back to the whole text');
  b.addEventListener('click', actions.restoreAll);
  return b;
}

/** The head of every result card: the editable text, the re-run spinner, and Close. */
function head(actions: CardActions, field: HTMLElement, ...rest: Child[]): HTMLElement {
  return el('div', 'head', el('div', 'title', field, ...rest), el('span', 'spinner working'), closeButton(actions));
}

function noTextCard(viaText: string, actions: CardActions, view: CardView): HTMLElement[] {
  return [
    head(actions, editableText('word', view.editedText ?? '', actions, 'Type the text…'), restoreButton(actions, view)),
    el(
      'div',
      'section empty',
      'No readable text in the selected area. Select a bit more tightly around the words, or type the text above.',
    ),
    via(viaText),
  ];
}

export function renderOutcome(outcome: LookupOutcome, actions: CardActions, view: CardView = {}): HTMLElement[] {
  const edited = view.editedText;
  if (!outcome.ok) {
    const list = el('ul', 'attempts');
    for (const a of outcome.attempts.filter((a) => !a.ok)) {
      list.append(el('li', '', el('b', '', a.profileName), `: ${a.error ?? 'failed'}`));
    }
    const settings = el('button', 'btn', 'Open settings');
    settings.addEventListener('click', actions.openSettings);

    if (outcome.noText && !edited) {
      const checker = outcome.attempts.find((a) => a.code === 'no-text')?.profileName;
      return noTextCard(checker ? `checked by ${checker}` : '', actions, view);
    }

    const read = edited ?? outcome.readText?.trim();
    if (read !== undefined && read !== '') {
      // The text is there; only the explanation is missing. A result with a note, not an error.
      const details = el('details', 'details', el('summary', '', 'Details'), list);
      return [
        head(
          actions,
          editableText('read-text', read, actions, 'Type the text…'),
          restoreButton(actions, view),
          el('div', 'meta', 'Text only, no explanation'),
        ),
        el('div', 'section notice', outcome.error),
        outcome.attempts.some((a) => !a.ok) ? details : null,
        el('div', 'section row', settings),
        via(`read by ${outcome.ocrVia ?? 'OCR'}`),
      ].filter((x): x is HTMLElement => !!x);
    }

    return [
      el('div', 'head', el('div', 'title', el('div', 'error-title', 'Couldn’t look this up')), closeButton(actions)),
      el('div', 'section error-msg', outcome.error),
      outcome.attempts.some((a) => !a.ok) ? list : null,
      el('div', 'section row', settings),
      via(''),
    ].filter((x): x is HTMLElement => !!x);
  }

  if (outcome.result.kind === 'none' && !edited) return noTextCard(`via ${outcome.via}`, actions, view);
  const r = outcome.result;
  const isWord = r.kind === 'word';
  const headText = edited ?? (isWord ? r.headword || r.text : r.text);
  const field = editableText(isWord ? 'word' : 'quote', headText, actions, 'Type the text…');
  const extra: Child[] = [restoreButton(actions, view)];
  if (!edited && isWord && r.headword && r.headword.toLowerCase() !== r.text.toLowerCase()) {
    extra.push(el('div', 'meta', `as written: ${r.text}`));
  }
  const ipaRow = el('div', 'ipa-row');
  if (r.pronunciation) ipaRow.append(el('span', 'ipa', r.pronunciation));
  ipaRow.append(speakerButton(r.text, r.languageCode));
  const meta = [r.language, isWord ? r.partOfSpeech : r.kind].filter(Boolean).join(' · ');
  if (meta) ipaRow.append(el('span', 'meta', meta));
  extra.push(ipaRow);

  const parts: HTMLElement[] = [head(actions, field, ...extra)];
  if (isWord) {
    if (r.definition) parts.push(section('Definition', el('div', '', r.definition)));
    if (view.showTranslation && r.translation && r.translation.toLowerCase() !== r.definition.toLowerCase()) {
      parts.push(section('Translation', el('div', '', r.translation)));
    }
    if (r.meaningInContext) parts.push(section('In this context', el('div', '', r.meaningInContext)));
    if (r.example) {
      parts.push(
        section(
          'Example',
          el('div', 'example', r.example),
        ),
      );
    }
  } else {
    if (view.showTranslation && r.translation) parts.push(section('Translation', el('div', '', r.translation)));
    if (r.meaningInContext) parts.push(section('What it means', el('div', '', r.meaningInContext)));
    if (r.keyWords.length) {
      const ul = el('ul', 'kw');
      for (const k of r.keyWords) {
        const li = el('li', '', el('b', '', k.word));
        if (k.pronunciation) li.append(' ', el('span', 'ipa meta', k.pronunciation));
        li.append(speakerButton(k.word, r.languageCode));
        if (k.partOfSpeech) li.append(el('span', 'meta', ` ${k.partOfSpeech}`));
        li.append(el('div', '', k.definition));
        ul.append(li);
      }
      parts.push(section('Key words', ul));
    }
  }
  parts.push(via(outcome.ocrVia ? `via ${outcome.via} (text read by ${outcome.ocrVia})` : `via ${outcome.via}`));
  return parts;
}
