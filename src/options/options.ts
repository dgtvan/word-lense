import { toProviderError } from '../ai/errors';
import { prepareImages } from '../ai/image';
import type { LookupImages } from '../ai/pipeline';
import { builtinPrepare, builtinStatus } from '../ai/providers/builtin';
import { geminiListModels } from '../ai/providers/gemini';
import { createProviders } from '../ai/providers';
import { contextRect } from '../shared/geometry';
import { EXPLAIN_LANGUAGES, TRANSLATE_LANGUAGES } from '../shared/languages';
import {
  DEFAULT_GEMINI_MODEL,
  getProfiles,
  getSettings,
  newId,
  saveProfiles,
  updateSettings,
} from '../shared/storage';
import { firesWhileTyping, keyName, normalizeShortcut, shortcutLabel, type Shortcut } from '../shared/shortcut';
import type { LookupResult, Profile, ProfileType, ScanTrigger, Theme } from '../shared/types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const providers = createProviders({ allowDownload: true });

const TYPE_LABEL: Record<ProfileType, string> = {
  gemini: 'Gemini API · reads images and explains text · needs internet',
  builtin: 'Browser built-in AI · on this device',
  ocr: 'OCR library · reads text only · on this device',
};

let profiles: Profile[] = [];
let editingId: string | null = null;
const results = new Map<string, { kind: 'ok' | 'fail' | 'info'; text: string }>();

async function persist(): Promise<void> {
  await saveProfiles(profiles);
}

function makeProfile(type: ProfileType): Profile {
  const count = profiles.filter((p) => p.type === type).length + 1;
  switch (type) {
    case 'gemini':
      return { id: newId(), type, name: `Gemini ${count}`, enabled: true, apiKey: '', model: DEFAULT_GEMINI_MODEL };
    case 'builtin':
      return { id: newId(), type, name: 'Browser built-in AI', enabled: true };
    case 'ocr':
      return { id: newId(), type, name: 'OCR library (offline)', enabled: true, languages: ['eng'] };
  }
}

// ---- sample used by the Test buttons ------------------------------------------------------------

const SAMPLE_LINES = ['Le marché asiatique a connu une', 'dégringolade spectaculaire ce matin,', 'surprenant les investisseurs.'];
const SAMPLE_WORD = 'dégringolade';

let sampleImages: Promise<LookupImages> | null = null;

function makeSample(): Promise<LookupImages> {
  sampleImages ??= (async () => {
    const width = 760;
    const height = 220;
    const c = new OffscreenCanvas(width, height);
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, width, height);
    g.fillStyle = '#111';
    g.font = '30px Georgia, serif';
    g.textBaseline = 'top';
    SAMPLE_LINES.forEach((line, i) => g.fillText(line, 30, 30 + i * 56));
    const w = g.measureText(SAMPLE_WORD).width;
    const selection = { x: 24, y: 80, width: w + 12, height: 46 };
    const blob = await c.convertToBlob({ type: 'image/png' });
    return prepareImages(blob, selection, contextRect(selection, width, height), width);
  })();
  return sampleImages;
}

function summarize(r: LookupResult): string {
  const head = r.headword || r.text;
  const sense = r.definition || r.translation || r.meaningInContext;
  return `${head}${r.pronunciation ? ` ${r.pronunciation}` : ''}${r.partOfSpeech ? ` (${r.partOfSpeech})` : ''}: ${sense}`;
}

async function timed<T>(fn: (signal: AbortSignal) => Promise<T>, ms = 120_000): Promise<{ value: T; secs: string }> {
  const t0 = performance.now();
  const value = await fn(AbortSignal.timeout(ms));
  return { value, secs: ((performance.now() - t0) / 1000).toFixed(1) };
}

async function testProfile(p: Profile, report: (kind: 'ok' | 'fail' | 'info', text: string) => void): Promise<void> {
  const settings = await getSettings();
  const lang = settings.explainLanguage;
  const langs = { explain: lang, translate: settings.translateLanguage };
  if (p.type === 'builtin') {
    // Ask for the model straight away: downloading it needs this click's user activation.
    const status = await builtinStatus(lang);
    if (!status.api) {
      report('fail', 'This browser has no built-in AI (Prompt API). Use a Gemini profile instead.');
      return;
    }
    if (status.text === 'unavailable') {
      report('fail', 'The built-in AI is not available on this device or browser version.');
      return;
    }
    if (status.text !== 'available') {
      report('info', 'Downloading the built-in AI model… this can take several minutes the first time.');
      await builtinPrepare(false, lang, (f) => report('info', `Downloading the built-in AI model… ${Math.round(f * 100)}%`));
    }
    report('info', 'Testing…');
    const images = await makeSample();
    const lines: string[] = [];
    const text = await timed((s) =>
      providers.explainText(p, { text: SAMPLE_WORD, context: SAMPLE_LINES.join(' ') }, langs, s),
    );
    lines.push(`✓ Explains text (${text.secs} s): ${summarize(text.value)}`);
    if (status.image === 'available' || status.image === 'downloadable' || status.image === 'downloading') {
      try {
        const img = await timed((s) => providers.explainImage(p, images, langs, s));
        lines.push(`✓ Reads images (${img.secs} s): ${summarize(img.value)}`);
      } catch (e) {
        lines.push(`✗ Reading images failed: ${toProviderError(e).message}`);
      }
    } else {
      lines.push('– Can’t read images in this browser, so it is used after the OCR library has read the text.');
    }
    report('ok', lines.join('\n'));
    return;
  }

  report('info', 'Testing…');
  const images = await makeSample();
  if (p.type === 'gemini') {
    const r = await timed((s) => providers.explainImage(p, images, langs, s));
    report('ok', `✓ Works (${r.secs} s): ${summarize(r.value)}`);
  } else {
    report('info', 'Loading the OCR engine…');
    const r = await timed((s) => providers.ocr(p, images, s));
    report('ok', `✓ Works (${r.secs} s). Read: “${r.value.text}”`);
  }
}

// ---- profile list -------------------------------------------------------------------------------

function field(label: string, input: HTMLElement, help?: string): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(span, input);
  if (help) {
    const small = document.createElement('small');
    small.textContent = help;
    wrap.append(small);
  }
  return wrap;
}

function input(value: string, type = 'text', placeholder = ''): HTMLInputElement {
  const i = document.createElement('input');
  i.type = type;
  i.value = value;
  i.placeholder = placeholder;
  i.spellcheck = false;
  i.autocomplete = 'off';
  return i;
}

function buildEditor(form: HTMLFormElement, p: Profile, rerender: () => void): void {
  form.replaceChildren();
  const name = input(p.name);
  form.append(field('Name', name));
  let collect: () => Partial<Profile> = () => ({});

  if (p.type === 'gemini') {
    const key = input(p.apiKey, 'password', 'Paste your Gemini API key');
    const show = document.createElement('button');
    show.type = 'button';
    show.textContent = 'Show';
    show.addEventListener('click', () => {
      key.type = key.type === 'password' ? 'text' : 'password';
      show.textContent = key.type === 'password' ? 'Show' : 'Hide';
    });
    const keyRow = document.createElement('div');
    keyRow.className = 'with-btn';
    keyRow.append(key, show);
    form.append(field('API key', keyRow, 'Get a free key at aistudio.google.com/apikey. Stored only on this computer.'));

    const model = document.createElement('select');
    const setModels = (names: string[]) => {
      const current = model.value || p.model || DEFAULT_GEMINI_MODEL;
      const all = [...new Set([current, ...names])];
      model.replaceChildren(
        ...all.map((n) => {
          const o = document.createElement('option');
          o.value = n;
          o.textContent = n === DEFAULT_GEMINI_MODEL ? `${n} (recommended)` : n;
          return o;
        }),
      );
      model.value = current;
    };
    setModels([DEFAULT_GEMINI_MODEL, 'gemini-flash-latest']);
    const load = document.createElement('button');
    load.type = 'button';
    load.textContent = 'Load models';
    const modelRow = document.createElement('div');
    modelRow.className = 'with-btn';
    modelRow.append(model, load);
    const modelField = field(
      'Model',
      modelRow,
      `“${DEFAULT_GEMINI_MODEL}” always points to Google’s current Flash-Lite model: answers in about a second, with the highest free limit. “gemini-flash-latest” is stronger but can take a minute or more.`,
    );
    const loadModels = async (quiet: boolean) => {
      if (!key.value.trim()) {
        if (!quiet) alert('Paste the API key first.');
        return;
      }
      load.disabled = true;
      load.textContent = 'Loading…';
      try {
        const names = await geminiListModels({ apiKey: key.value, endpoint: endpoint.value });
        setModels(names);
        load.textContent = `${names.length} models`;
        load.title = 'Load the list again';
      } catch (e) {
        load.textContent = 'Load models';
        if (!quiet) alert(`Could not load models: ${toProviderError(e).message}`);
      } finally {
        load.disabled = false;
      }
    };
    load.addEventListener('click', () => loadModels(false));
    key.addEventListener('change', () => loadModels(true));
    form.append(modelField);

    const endpoint = input(p.endpoint ?? '', 'text', 'https://generativelanguage.googleapis.com');
    const adv = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = 'Advanced';
    adv.append(sum, field('API endpoint', endpoint, 'Leave empty to use Google’s endpoint.'));
    form.append(adv);
    collect = () => ({ apiKey: key.value.trim(), model: model.value || DEFAULT_GEMINI_MODEL, endpoint: endpoint.value.trim() });
    void loadModels(true);
  } else if (p.type === 'ocr') {
    const langs = input(p.languages.join(', '), 'text', 'eng');
    form.append(
      field(
        'Languages',
        langs,
        'Tesseract language codes, comma separated, e.g. “eng, fra, deu, spa, vie”. English is built in; others are downloaded once.',
      ),
    );
    collect = () => ({
      languages: langs.value
        .split(/[,\s+]+/)
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean),
    });
  }

  const buttons = document.createElement('div');
  buttons.className = 'buttons';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => {
    editingId = null;
    rerender();
  });
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'primary';
  save.textContent = 'Save';
  buttons.append(cancel, save);
  form.append(buttons);

  form.onsubmit = async (e) => {
    e.preventDefault();
    const idx = profiles.findIndex((x) => x.id === p.id);
    if (idx < 0) return;
    profiles[idx] = { ...profiles[idx], ...collect(), name: name.value.trim() || profiles[idx].name } as Profile;
    if (profiles[idx].type === 'ocr' && !(profiles[idx] as { languages: string[] }).languages.length) {
      (profiles[idx] as { languages: string[] }).languages = ['eng'];
    }
    editingId = null;
    results.delete(p.id);
    await persist();
    rerender();
  };
}

let dragIndex = -1;

function renderProfiles(): void {
  const list = $<HTMLOListElement>('profiles');
  const tpl = $<HTMLTemplateElement>('profile-tpl');
  list.replaceChildren();
  $('no-profiles').hidden = profiles.length > 0;

  profiles.forEach((p, i) => {
    const li = (tpl.content.firstElementChild as HTMLElement).cloneNode(true) as HTMLLIElement;
    const q = <T extends HTMLElement>(s: string) => li.querySelector(s) as T;
    li.dataset.id = p.id;
    li.classList.toggle('disabled', !p.enabled);
    q('.name').textContent = `${i + 1}. ${p.name}`;
    let typeText = TYPE_LABEL[p.type];
    if (p.type === 'gemini') typeText += ` · ${p.model}${p.apiKey ? '' : ' · ⚠ no API key yet'}`;
    if (p.type === 'ocr') typeText += ` · ${p.languages.join(', ')}`;
    q('.type').textContent = typeText;

    const enabled = q<HTMLInputElement>('.enabled');
    enabled.checked = p.enabled;
    enabled.addEventListener('change', async () => {
      p.enabled = enabled.checked;
      await persist();
      renderProfiles();
    });

    const resultBox = q('.result');
    const showResult = (kind: 'ok' | 'fail' | 'info', text: string) => {
      results.set(p.id, { kind, text });
      resultBox.className = `result ${kind}`;
      resultBox.textContent = text;
      resultBox.hidden = false;
    };
    const prev = results.get(p.id);
    if (prev) showResult(prev.kind, prev.text);

    const test = q<HTMLButtonElement>('.test');
    test.addEventListener('click', async () => {
      test.disabled = true;
      try {
        await testProfile(p, showResult);
      } catch (e) {
        showResult('fail', `✗ ${toProviderError(e).message}`);
      } finally {
        test.disabled = false;
      }
    });

    q('.edit').addEventListener('click', () => {
      editingId = editingId === p.id ? null : p.id;
      renderProfiles();
    });
    if (p.type === 'builtin') q('.edit').textContent = 'Rename';

    const up = q<HTMLButtonElement>('.up');
    const down = q<HTMLButtonElement>('.down');
    up.disabled = i === 0;
    down.disabled = i === profiles.length - 1;
    up.addEventListener('click', () => move(i, i - 1));
    down.addEventListener('click', () => move(i, i + 1));

    q('.delete').addEventListener('click', async () => {
      if (!confirm(`Delete the profile “${p.name}”?`)) return;
      profiles = profiles.filter((x) => x.id !== p.id);
      await persist();
      renderProfiles();
    });

    const form = q<HTMLFormElement>('.editor');
    if (editingId === p.id) {
      form.hidden = false;
      buildEditor(form, p, renderProfiles);
    }

    const grip = q('.grip');
    grip.addEventListener('dragstart', (e) => {
      dragIndex = i;
      e.dataTransfer?.setData('text/plain', p.id);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer?.setDragImage(li, 20, 20);
    });
    li.addEventListener('dragover', (e) => {
      if (dragIndex < 0) return;
      e.preventDefault();
      li.classList.add('drag-over');
    });
    li.addEventListener('dragleave', () => li.classList.remove('drag-over'));
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('drag-over');
      if (dragIndex >= 0) move(dragIndex, i);
      dragIndex = -1;
    });
    grip.addEventListener('dragend', () => (dragIndex = -1));

    list.append(li);
  });
}

async function move(from: number, to: number): Promise<void> {
  if (to < 0 || to >= profiles.length || from === to) return;
  const [p] = profiles.splice(from, 1);
  profiles.splice(to, 0, p);
  await persist();
  renderProfiles();
}

async function renderBuiltinStatus(): Promise<void> {
  const box = $('builtin-status');
  const lang = (await getSettings()).explainLanguage;
  const s = await builtinStatus(lang);
  const word = (a: string) =>
    ({ available: 'ready', downloadable: 'needs download (press Test)', downloading: 'downloading', unavailable: 'not available', missing: 'not available' })[a] ?? a;
  const lines = [
    s.api
      ? `This browser’s built-in AI: explaining text ${word(s.text)}; reading images ${word(s.image)}.`
      : 'This browser has no built-in AI (Prompt API).',
  ];
  const builtinWorks = s.api && s.text !== 'unavailable';
  if (!builtinWorks && !profiles.some((p) => p.type === 'gemini' && p.enabled && p.apiKey)) {
    lines.push('⚠ To get explanations, add a Gemini API profile with a free key. The OCR library only reads text, it can’t explain it.');
  }
  if (!s.api && navigator.userAgent.includes('Edg/')) {
    lines.push('In Microsoft Edge the built-in AI may need turning on: open edge://flags, search “Prompt API”, enable it and restart Edge.');
  }
  box.textContent = lines.join('\n');
}

// ---- settings -----------------------------------------------------------------------------------

async function renderSites(): Promise<void> {
  const s = await getSettings();
  const ul = $('sites');
  ul.replaceChildren(
    ...s.hiddenSites.map((host) => {
      const li = document.createElement('li');
      li.textContent = host;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.title = `Show on ${host} again`;
      rm.addEventListener('click', async () => {
        await updateSettings({ hiddenSites: (await getSettings()).hiddenSites.filter((h) => h !== host) });
        await renderSites();
      });
      li.append(rm);
      return li;
    }),
  );
  $('no-sites').hidden = s.hiddenSites.length > 0;
  $<HTMLInputElement>('enabled').checked = s.enabled;
}

async function init(): Promise<void> {
  profiles = await getProfiles();
  renderProfiles();
  void renderBuiltinStatus();

  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-add]')) {
    b.addEventListener('click', async () => {
      const p = makeProfile(b.dataset.add as ProfileType);
      profiles.push(p);
      editingId = p.type === 'builtin' ? null : p.id;
      await persist();
      renderProfiles();
    });
  }

  const settings = await getSettings();
  const select = $<HTMLSelectElement>('explain-language');
  for (const l of EXPLAIN_LANGUAGES) select.add(new Option(l.name, l.code, false, l.code === settings.explainLanguage));
  select.disabled = EXPLAIN_LANGUAGES.length < 2;
  select.addEventListener('change', () => updateSettings({ explainLanguage: select.value }));

  const translateTo = $<HTMLSelectElement>('translate-language');
  for (const l of TRANSLATE_LANGUAGES) {
    translateTo.add(new Option(l.name, l.code, false, l.code === settings.translateLanguage));
  }
  translateTo.addEventListener('change', () => updateSettings({ translateLanguage: translateTo.value }));
  const theme = $<HTMLSelectElement>('theme');
  theme.value = settings.theme;
  theme.addEventListener('change', () => updateSettings({ theme: theme.value as Theme }));
  const scanTrigger = $<HTMLSelectElement>('scan-trigger');
  scanTrigger.value = settings.scanTrigger;
  let holdKeys: Shortcut = settings.holdKeys;
  const renderScanTrigger = (): void => {
    const hold = scanTrigger.value === 'hold';
    const key = shortcutLabel(holdKeys);
    $('hold-keys').textContent = key;
    $('hold-key-row').hidden = !hold;
    $('howto-hold').hidden = !hold;
    $('howto-click').hidden = hold;
    for (const k of document.querySelectorAll('.hold-key-name')) k.textContent = key;
    $('scan-trigger-hint').textContent = hold
      ? `Scan mode lasts while you hold ${key} and stops when you let go. While the keys are held, a click on ` +
        'the page starts a selection, so a click with those keys (e.g. Ctrl+click on a link) does nothing else. ' +
        'Pressing any other key at the same time cancels it, so shortcuts like Ctrl+C still work. ' +
        'Some combinations the browser keeps for itself (Ctrl+T, Ctrl+W) never reach the page.'
      : 'Click the circle to start scan mode and click it again (or press Esc) to stop.';
  };
  renderScanTrigger();
  scanTrigger.addEventListener('change', () => {
    renderScanTrigger();
    void updateSettings({ scanTrigger: scanTrigger.value as ScanTrigger });
  });
  setupShortcutRecorder(
    () => holdKeys,
    (keys) => {
      holdKeys = keys;
      renderScanTrigger();
      void updateSettings({ holdKeys: keys });
    },
  );
  const showTranslation = $<HTMLInputElement>('show-translation');
  showTranslation.checked = settings.showTranslation;
  showTranslation.addEventListener('change', () => updateSettings({ showTranslation: showTranslation.checked }));

  $<HTMLInputElement>('enabled').addEventListener('change', (e) =>
    updateSettings({ enabled: (e.target as HTMLInputElement).checked }),
  );
  $<HTMLFormElement>('add-site').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inputEl = $<HTMLInputElement>('site-input');
    let host = inputEl.value.trim().toLowerCase();
    try {
      if (host.includes('/')) host = new URL(host.includes('://') ? host : `https://${host}`).hostname;
    } catch {
      return;
    }
    if (!host) return;
    const s = await getSettings();
    await updateSettings({ hiddenSites: [...new Set([...s.hiddenSites, host])].sort() });
    inputEl.value = '';
    await renderSites();
  });
  $('reset-position').addEventListener('click', async () => {
    await updateSettings({ circlePositions: {} });
    $('reset-position').textContent = 'Positions reset';
  });

  const commands = await chrome.commands.getAll();
  $('shortcut').textContent = commands.find((c) => c.name === 'toggle-scan')?.shortcut || 'not set';
  $('shortcut-link').addEventListener('click', (e) => {
    e.preventDefault();
    const isEdge = navigator.userAgent.includes('Edg/');
    chrome.tabs.create({ url: isEdge ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts' });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) void renderSites();
    if (changes.profiles && editingId === null) {
      profiles = (changes.profiles.newValue as Profile[] | undefined) ?? [];
      renderProfiles();
      void renderBuiltinStatus();
    }
  });
  await renderSites();
}

/**
 * "Change" records a new key combination: the keys pressed until the first one is let go. Esc
 * cancels; to change it again, press "Change" again.
 */
function setupShortcutRecorder(current: () => Shortcut, save: (keys: Shortcut) => void): void {
  const button = $<HTMLButtonElement>('record-keys');
  const shown = $('hold-keys');
  const hint = $('record-hint');
  const note = $('record-note');
  let held = new Set<string>();
  let peak: Shortcut = [];
  let recording = false;

  const stop = (): void => {
    recording = false;
    window.removeEventListener('keydown', onDown, true);
    window.removeEventListener('keyup', onUp, true);
    window.removeEventListener('blur', cancel);
    button.textContent = 'Change';
    button.classList.remove('recording');
    shown.classList.remove('recording');
    hint.hidden = true;
  };
  const cancel = (): void => {
    stop();
    shown.textContent = shortcutLabel(current());
  };
  const onDown = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (e.key === 'Escape' && !held.size) return cancel();
    held.add(keyName(e));
    peak = normalizeShortcut(held);
    shown.textContent = shortcutLabel(peak);
  };
  const onUp = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (!peak.length) return;
    const keys = peak;
    stop();
    save(keys);
    note.hidden = false;
    note.textContent = firesWhileTyping(keys)
      ? `Saved ${shortcutLabel(keys)}. It won't start scan mode while you type in a text box.`
      : `Saved ${shortcutLabel(keys)}.`;
  };

  button.addEventListener('click', () => {
    if (recording) return cancel();
    recording = true;
    held = new Set();
    peak = [];
    button.textContent = 'Cancel';
    button.classList.add('recording');
    shown.classList.add('recording');
    shown.textContent = 'Press keys…';
    hint.hidden = false;
    note.hidden = true;
    button.blur();
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('blur', cancel);
  });
}

void init();
