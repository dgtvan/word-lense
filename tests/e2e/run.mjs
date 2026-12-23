// End-to-end test: loads dist/ into Chromium (or Edge with --edge) and drives a test page.
// Gemini is replaced by a local mock server; the OCR library runs for real.
import http from 'node:http';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createSteps, dragOver as dragOverOn, launchExtension, readCard, root } from '../lib/harness.mjs';

const out = resolve(process.env.EVIDENCE_DIR || resolve(root, 'test-results'));
const useEdge = process.argv.includes('--edge');
const headless = !process.argv.includes('--headed');
mkdirSync(out, { recursive: true });

// ---- mock Gemini + test page server --------------------------------------------------------------
const geminiRequests = [];
let geminiMode = 'ok';
const wordAnswer = {
  kind: 'word', text: 'dégringolade', headword: 'dégringolade', language: 'French', languageCode: 'fr',
  pronunciation: '/de.ɡʁɛ̃.ɡɔ.lad/', partOfSpeech: 'noun (feminine)',
  definition: 'a sudden, steep fall or collapse, especially of prices or values',
  translation: 'collapse, tumble',
  meaningInContext: 'Here it means the Asian market dropped sharply and suddenly this morning.',
  example: 'Les prix ont connu une dégringolade.', keyWords: [],
};
const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url.startsWith('/page')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(readFileSync(resolve(root, 'tests/e2e/page.html')));
    return;
  }
  if (req.url === '/strict') {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'; require-trusted-types-for 'script'",
    });
    res.end('<!doctype html><html><body><p style="font-size:24px">Strict page: <span id="target">dégringolade</span> du marché.</p></body></html>');
    return;
  }
  if (req.url.includes(':generateContent')) {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      const parts = parsed.contents[0].parts;
      const images = parts.filter((p) => p.inlineData);
      geminiRequests.push({ key: req.headers['x-goog-api-key'], url: req.url, parts });
      res.setHeader('access-control-allow-origin', '*');
      if (images.length && geminiMode === 'images-fail') {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'The model is overloaded.' } }));
        return;
      }
      let answer = wordAnswer;
      if (!images.length) {
        const target = /Target:\n<<<\n([\s\S]*?)\n>>>/.exec(parts[0].text)?.[1] ?? '';
        answer = { ...wordAnswer, text: target, headword: target, language: 'English', languageCode: 'en', pronunciation: '/ˌsɛr.ənˈdɪp.ɪ.ti/', definition: 'luck in finding good things by chance', translation: '' };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] }, finishReason: 'STOP' }] }));
    });
    return;
  }
  res.writeHead(404);
  res.end();
});
// Listens on every interface so the same pages are reachable under a second hostname.
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const otherHostBase = `http://localhost:${port}`;

// ---- browser ------------------------------------------------------------------------------------
const { context, sw, extId, browserVersion } = await launchExtension({ edge: useEdge, headless });
const { results, step } = createSteps();
const normalize = (t) => (t ?? '').replace(/\s+/g, ' ').trim();
const shot = (page, name) => page.screenshot({ path: resolve(out, name) });

await step('default profiles are created on install', async () => {
  await new Promise((r) => setTimeout(r, 1000));
  const profiles = await sw.evaluate(async () => (await chrome.storage.local.get('profiles')).profiles);
  assert.deepEqual(profiles.map((p) => p.type), ['builtin', 'ocr']);
});

await sw.evaluate(async (endpoint) => {
  await chrome.storage.local.set({
    profiles: [
      { id: 'g1', type: 'gemini', name: 'Gemini (mock)', enabled: true, apiKey: 'TEST-KEY', model: 'gemini-flash-latest', endpoint },
      { id: 'b1', type: 'builtin', name: 'Browser built-in AI', enabled: true },
      { id: 'o1', type: 'ocr', name: 'OCR library (offline)', enabled: true, languages: ['eng'] },
    ],
  });
}, base);

const page = await context.newPage();
await page.goto(`${base}/page`);
const circle = page.locator('word-lens-root .circle');
const overlay = page.locator('word-lens-root .overlay');
const card = page.locator('word-lens-root .card');

await step('floating circle appears on the page', async () => {
  await circle.waitFor({ state: 'visible', timeout: 10000 });
  await shot(page, '01-circle-on-page.png');
});

await step('circle stays in place when the page scrolls', async () => {
  const before = await circle.boundingBox();
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(300);
  const after = await circle.boundingBox();
  assert.ok((await page.evaluate(() => scrollY)) > 100, 'page did not scroll');
  assert.deepEqual(after, before);
  await page.evaluate(() => scrollTo(0, 0));
});

await step('right-drag moves the circle, without the page context menu, and it is remembered', async () => {
  const b = await circle.boundingBox();
  await page.mouse.move(b.x + 22, b.y + 22);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(700, 450, { steps: 8 });
  await page.mouse.move(900, 300, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  const a = await circle.boundingBox();
  assert.ok(Math.abs(a.x + 22 - 900) < 3 && Math.abs(a.y + 22 - 300) < 3, `circle at ${a.x},${a.y}`);
  assert.equal(await page.evaluate(() => window.pageContextMenus), 0);
  await page.waitForTimeout(300);
  const saved = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.circlePositions);
  assert.deepEqual(Object.keys(saved), ['127.0.0.1'], JSON.stringify(saved));
  assert.ok(Math.abs(saved['127.0.0.1'].x - 900 / 1280) < 0.01, JSON.stringify(saved));
  await shot(page, '02-circle-moved.png');
});

await step('another site keeps its own position', async () => {
  const p2 = await context.newPage();
  await p2.goto(`${otherHostBase}/page`);
  const c2 = p2.locator('word-lens-root .circle');
  await c2.waitFor();
  const b = await c2.boundingBox();
  assert.ok(Math.abs(b.x + 22 - 900) > 20, `other site should not use the first site's spot, was at ${b.x}`);
  await p2.mouse.move(b.x + 22, b.y + 22);
  await p2.mouse.down({ button: 'right' });
  await p2.mouse.move(300, 200, { steps: 8 });
  await p2.mouse.up({ button: 'right' });
  await p2.waitForTimeout(300);
  const saved = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.circlePositions);
  assert.deepEqual(Object.keys(saved).sort(), ['127.0.0.1', 'localhost'], JSON.stringify(saved));
  assert.ok(Math.abs(saved.localhost.x - 300 / 1280) < 0.01, JSON.stringify(saved));
  assert.ok(Math.abs(saved['127.0.0.1'].x - 900 / 1280) < 0.01, 'the first site moved too');
  await p2.close();
  assert.ok(Math.abs((await circle.boundingBox()).x + 22 - 900) < 3, 'the first tab circle moved');
});

await step('position is shared with other tabs on the same site', async () => {
  const p2 = await context.newPage();
  await p2.goto(`${base}/page?second`);
  const c2 = p2.locator('word-lens-root .circle');
  await c2.waitFor();
  const a = await c2.boundingBox();
  assert.ok(Math.abs(a.x + 22 - 900) < 3, `second tab circle at ${a.x}`);
  await p2.close();
});

await step('left click starts scan mode', async () => {
  await circle.click();
  await overlay.waitFor({ state: 'visible' });
  assert.match(await circle.getAttribute('class'), /active/);
  const cursor = await overlay.evaluate((e) => getComputedStyle(e).cursor);
  assert.match(cursor, /chrome-extension:\/\/[a-z]+\/cursors\/scan\.png"?\)? 2 0, default/, `scan cursor is ${cursor}`);
  const img = await page.evaluate(async (url) => {
    const i = new Image();
    i.src = url;
    await i.decode();
    return [i.naturalWidth, i.naturalHeight];
  }, cursor.match(/url\("?([^")]+)/)[1]);
  assert.deepEqual(img, [96, 96], 'cursor image did not load');
  await shot(page, '03-scan-mode.png');
});

await step('wheel scrolling works in scan mode (page and inner scroll areas)', async () => {
  await page.mouse.move(100, 300);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(300);
  assert.ok((await page.evaluate(() => scrollY)) >= 250, 'page did not scroll in scan mode');
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(200);
  const box = await page.locator('#scroller').boundingBox();
  await page.mouse.move(box.x + 50, box.y + 50);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(300);
  assert.ok((await page.locator('#scroller').evaluate((e) => e.scrollTop)) >= 150, 'inner area did not scroll');
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.locator('#scroller').evaluate((e) => (e.scrollTop = 0));
});

const dragOver = (locator, pad) => dragOverOn(page, locator, pad);

await step('selecting a word shows the definition card next to the circle (Gemini reads the image)', async () => {
  geminiRequests.length = 0;
  await dragOver(page.locator('#target'));
  await card.locator('.word').waitFor({ timeout: 20000 });
  assert.equal(await card.locator('.word').textContent(), 'dégringolade');
  assert.match(await card.textContent(), /sudden, steep fall/);
  assert.match(await card.textContent(), /\/de\.ɡʁɛ̃\.ɡɔ\.lad\//);
  assert.ok(await card.locator('.speak').count(), 'no pronunciation button');
  assert.doesNotMatch(await card.textContent(), /Translation/, 'Translation is shown although it is off by default');
  const cb = await card.boundingBox();
  const ci = await circle.boundingBox();
  const gap = Math.min(Math.abs(cb.x + cb.width - ci.x), Math.abs(ci.x + ci.width - cb.x));
  assert.ok(gap < 30, `card not next to circle (gap ${gap})`);
  const req = geminiRequests.at(-1);
  assert.equal(req.key, 'TEST-KEY');
  const imgs = req.parts.filter((p) => p.inlineData);
  assert.equal(imgs.length, 2);
  assert.match(req.parts.at(-1).text, /natural Vietnamese translation/, 'translation not asked in Vietnamese');
  imgs.forEach((p, i) => writeFileSync(resolve(out, `04-sent-to-ai-image-${i + 1}.png`), Buffer.from(p.inlineData.data, 'base64')));
  await shot(page, '04-word-result.png');
});

await step('the card can be resized from its corner; the size is remembered and the card shrinks to short content or scrolls long content', async () => {
  const grip = page.locator('word-lens-root .resize');
  const body = page.locator('word-lens-root .card-body');
  const stored = async () => (await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings)).cardSize;
  const dragGrip = async (dx, dy) => {
    const g = await grip.boundingBox();
    const corner = await grip.getAttribute('data-corner');
    const sx = corner.endsWith('l') ? -1 : 1;
    const sy = corner.startsWith('t') ? -1 : 1;
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2 + sx * dx, g.y + g.height / 2 + sy * dy, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);
  };
  assert.equal(await stored(), null, 'card size stored before any resize');
  assert.match(await grip.getAttribute('data-corner'), /^[tb][lr]$/);
  const before = await card.boundingBox();

  // Wider and much taller than the content: the width is used, the height shrinks back to the content.
  await dragGrip(160, 600);
  const big = await stored();
  assert.ok(Math.abs(big.width - (before.width + 160)) <= 2, `stored width ${big.width}, expected ~${before.width + 160}`);
  const wide = await card.boundingBox();
  assert.ok(Math.abs(wide.width - big.width) <= 2, `card is ${wide.width} wide, max ${big.width}`);
  assert.ok(wide.height < big.height - 20, `card did not shrink to its content (${wide.height} vs ${big.height})`);
  assert.equal(await body.evaluate((b) => b.scrollHeight > b.clientHeight + 1), false, 'scrolls although it fits');
  await shot(page, '04b-card-resized-wide.png');

  // Smaller than the content: the card keeps the size and the content scrolls.
  await dragGrip(-2000, -2000);
  const small = await stored();
  assert.deepEqual(small, { width: 220, height: 120 });
  const tiny = await card.boundingBox();
  assert.ok(Math.abs(tiny.width - 220) <= 2 && Math.abs(tiny.height - 120) <= 2, `card is ${tiny.width}x${tiny.height}`);
  assert.ok(await body.evaluate((b) => b.scrollHeight > b.clientHeight), 'long content does not scroll');
  await shot(page, '04c-card-resized-small.png');

  // Remembered after a reload; double-click on the grip brings back the default size.
  await page.reload();
  await circle.waitFor({ state: 'visible', timeout: 10000 });
  const vars = await page.evaluate(() => {
    const root = document.querySelector('word-lens-root').shadowRoot.querySelector('.root');
    return [root.style.getPropertyValue('--card-w'), root.style.getPropertyValue('--card-h')];
  });
  assert.deepEqual(vars, ['220px', '120px']);
  await circle.click();
  await dragOver(page.locator('#target'));
  await card.locator('.word').waitFor({ timeout: 20000 });
  assert.ok(Math.abs((await card.boundingBox()).height - 120) <= 2, 'remembered size not used after reload');
  await grip.dblclick();
  await page.waitForTimeout(250);
  assert.equal(await stored(), null, 'double-click did not reset the size');
  const reset = await card.boundingBox();
  assert.ok(Math.abs(reset.width - before.width) <= 2, `default width ${reset.width}, was ${before.width}`);
});

await step('the circle and card are dark by default and follow the Theme setting', async () => {
  const colours = () =>
    page.evaluate(() => {
      const root = document.querySelector('word-lens-root').shadowRoot;
      const bg = (sel) => getComputedStyle(root.querySelector(sel)).backgroundColor;
      return { card: bg('.card'), circle: bg('.circle') };
    });
  const isDark = (rgb) => rgb.match(/\d+/g).slice(0, 3).reduce((a, b) => a + Number(b), 0) < 200;
  const setTheme = (theme) =>
    sw.evaluate(async (t) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, theme: t } });
    }, theme);
  const dark = await colours();
  assert.ok(isDark(dark.card), `card is not dark by default: ${dark.card}`);
  await setTheme('light');
  try {
    await page.waitForFunction(
      () => document.querySelector('word-lens-root').shadowRoot.querySelector('.root').dataset.theme === 'light',
      null,
      { timeout: 5000 },
    );
    const light = await colours();
    assert.equal(light.card, 'rgb(255, 255, 255)', `light card is ${light.card}`);
    await shot(page, '04-word-result-light.png');
  } finally {
    await setTheme('dark');
  }
  return `dark card ${dark.card}`;
});

await step('scan mode does not shade the page', async () => {
  const bg = await page.locator('word-lens-root .overlay').evaluate((e) => getComputedStyle(e).backgroundColor);
  assert.match(bg, /rgba\(0, 0, 0, 0\)|transparent/, `overlay background ${bg}`);
  const shadow = await page.locator('word-lens-root .sel').evaluate((e) => getComputedStyle(e).boxShadow);
  assert.equal(shadow, 'none', `selection shades the rest of the page: ${shadow}`);
});

await step('the selection box, circle and card are not in the captured image', async () => {
  // The page background is white; a captured selection fill (blue tint) or shade would show in the corners.
  const corners = await page.evaluate(async (images) => {
    const out = [];
    for (const b64 of images) {
      const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      for (const [x, y] of [[1, 1], [img.width - 5, img.height - 5]]) {
        const d = g.getImageData(x, y, 3, 3).data;
        out.push(Math.min(...d.filter((_, i) => i % 4 !== 3)));
      }
    }
    return out;
  }, geminiRequests.at(-1).parts.filter((p) => p.inlineData).map((p) => p.inlineData.data));
  assert.ok(Math.min(...corners) >= 248, `capture is tinted (min channels ${corners.join(', ')})`);
});

await step('turning on "Show a translation" in Settings adds the Translation section', async () => {
  const setShow = (on) =>
    sw.evaluate(async (v) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, showTranslation: v } });
    }, on);
  await setShow(true);
  try {
    await page.waitForTimeout(200);
    await dragOver(page.locator('#target'));
    await card.locator('.section .label', { hasText: /translation/i }).waitFor({ timeout: 20000 });
    assert.match(await card.textContent(), /collapse, tumble/);
    await shot(page, '04a-translation-shown.png');
  } finally {
    await setShow(false);
  }
});

await step('editing the text in the card looks it up again, once, with the same page context', async () => {
  geminiRequests.length = 0;
  const field = card.locator('.word');
  await field.click();
  await page.keyboard.press('End');
  for (let i = 0; i < 20; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('serendipity');
  // Nothing should be sent while the reader is still typing.
  assert.equal(geminiRequests.length, 0, 'a lookup ran before the typing pause');
  await page.waitForFunction(
    () => document.querySelector('word-lens-root').shadowRoot.querySelector('.card').classList.contains('busy'),
    null,
    { timeout: 5000 },
  );
  await page.waitForFunction(
    () => !document.querySelector('word-lens-root').shadowRoot.querySelector('.card').classList.contains('busy'),
    null,
    { timeout: 30000 },
  );
  assert.equal(geminiRequests.length, 1, `one lookup per pause, got ${geminiRequests.length}`);
  const req = geminiRequests[0];
  assert.equal(req.parts.filter((p) => p.inlineData).length, 2, 'the edit lost the page context images');
  const prompt = req.parts.at(-1).text;
  assert.match(prompt, /corrected the text/i);
  assert.match(prompt, /serendipity/);
  const got = await readCard(card);
  assert.equal(got.head, 'serendipity', `card shows ${got.head}`);
  assert.equal(got.error, '');
  await shot(page, '04b-edited-text-result.png');
  return `typed "serendipity" → 1 request, images kept`;
});

await step('the edited text stays editable and the caret stays in it', async () => {
  const focused = await page.evaluate(() => {
    const root = document.querySelector('word-lens-root').shadowRoot;
    return root.activeElement?.classList.contains('editable') ?? false;
  });
  assert.ok(focused, 'focus left the text field after the lookup');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  assert.ok(await overlay.isVisible(), 'Esc in the text field left scan mode');
  assert.ok(await card.isVisible(), 'Esc in the text field closed the card');
});

await step('with several sentences, hovering one highlights it and clicking it keeps only that one', async () => {
  const waitIdle = () =>
    page.waitForFunction(
      () => !document.querySelector('word-lens-root').shadowRoot.querySelector('.card').classList.contains('busy'),
      null,
      { timeout: 30000 },
    );
  const full = 'is quite easy to do today. You start to survive on the conceptual level. And then';
  const field = card.locator('.editable');
  await field.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(full);
  await page.keyboard.press('Enter');
  await card.locator('.editable.pickable .sent').nth(2).waitFor({ timeout: 30000 });
  await waitIdle();
  // Leave the field so its sentences become targets again.
  await card.locator('.ipa-row').click({ position: { x: 1, y: 1 } });
  const sentences = card.locator('.editable .sent');
  assert.equal(await sentences.count(), 3);
  await sentences.nth(1).hover();
  await page.waitForTimeout(250);
  const looks = await sentences.evaluateAll((els) => els.map((e) => ({ op: getComputedStyle(e).opacity, line: getComputedStyle(e).textDecorationLine })));
  assert.match(looks[1].line, /underline/, 'the hovered sentence is not underlined');
  assert.ok(Number(looks[0].op) < 1 && Number(looks[2].op) < 1, `the other sentences are not dimmed: ${JSON.stringify(looks)}`);
  await shot(page, '04c-sentence-hover.png');

  geminiRequests.length = 0;
  await sentences.nth(1).click();
  await card.locator('.restore').waitFor({ timeout: 30000 });
  await waitIdle();
  assert.equal(geminiRequests.length, 1, `one lookup for the picked sentence, got ${geminiRequests.length}`);
  assert.match(geminiRequests[0].parts.at(-1).text, /You start to survive on the conceptual level\./);
  assert.equal((await readCard(card)).head, 'You start to survive on the conceptual level.');
  assert.equal(await card.locator('.editable.pickable').count(), 0, 'a single sentence is still offered to pick');
  await shot(page, '04d-sentence-picked.png');

  await card.locator('.restore').click();
  assert.equal(normalize(await field.textContent()), full, 'All sentences did not bring the whole text back');
  assert.equal(geminiRequests.length, 1, 'going back looked the text up again');
  assert.equal(await card.locator('.restore').count(), 0);
  return 'hover dims the others; click → 1 lookup of that sentence; All sentences restores without a lookup';
});

await step('selecting text inside an image falls back to OCR, then explains the text', async () => {
  geminiMode = 'images-fail';
  geminiRequests.length = 0;
  const canvasBox = await page.locator('#img').boundingBox();
  await page.mouse.move(canvasBox.x + 10, canvasBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + 280, canvasBox.y + 80, { steps: 6 });
  await page.mouse.up();
  await card.locator('.word').waitFor({ timeout: 90000 });
  const text = await card.textContent();
  assert.match(text, /serendipity/i);
  assert.match(text, /text read by OCR library/);
  const textReq = geminiRequests.find((r) => !r.parts.some((p) => p.inlineData));
  assert.ok(textReq, 'no text request reached Gemini');
  assert.match(textReq.parts[0].text, /serendipity/i);
  await shot(page, '05-ocr-fallback-result.png');
  geminiMode = 'ok';
});

await step('an error lists what each profile said', async () => {
  geminiMode = 'images-fail';
  await sw.evaluate(async () => {
    const { profiles } = await chrome.storage.local.get('profiles');
    await chrome.storage.local.set({ profiles: profiles.map((p) => ({ ...p, enabled: p.type !== 'ocr' })) });
  });
  await dragOver(page.locator('#target'));
  await card.locator('.error-title').waitFor({ timeout: 30000 });
  const text = await card.textContent();
  assert.match(text, /Gemini \(mock\)/);
  assert.match(text, /Browser built-in AI/);
  await shot(page, '06-error-card.png');
  await sw.evaluate(async () => {
    const { profiles } = await chrome.storage.local.get('profiles');
    await chrome.storage.local.set({ profiles: profiles.map((p) => ({ ...p, enabled: true })) });
  });
  geminiMode = 'ok';
});

await step('with only the default profiles (no Gemini), the card shows the text OCR read as a result, with a note to add Gemini', async () => {
  const saved = await sw.evaluate(async () => {
    const { profiles } = await chrome.storage.local.get('profiles');
    await chrome.storage.local.set({ profiles: profiles.filter((p) => p.type !== 'gemini') });
    return profiles;
  });
  await dragOver(page.locator('#target'));
  await card.locator('.word, .read-text, .error-title').waitFor({ timeout: 90000 });
  const got = await readCard(card);
  await shot(page, '06b-no-gemini-card.png');
  if (got.readText) {
    // Browsers without built-in AI (Edge today): a text-only result, not an error.
    assert.equal(got.error, '', 'shown as an error');
    assert.match(got.readText, /gringolade/i);
    assert.match(got.notice, /add a Gemini profile/i);
    assert.match(got.via, /read by OCR library/);
    assert.ok(got.attempts.filter((a) => /built-in/i.test(a)).length <= 1, `built-in AI listed twice: ${got.attempts.join('; ')}`);
  } else {
    assert.equal(got.error, '', got.error);
    assert.match(got.via, /Browser built-in AI/);
  }

  await sw.evaluate(async () => {
    const { profiles } = await chrome.storage.local.get('profiles');
    await chrome.storage.local.set({ profiles: profiles.filter((p) => p.type === 'ocr') });
  });
  await page.mouse.move(20, 420);
  await page.mouse.down();
  await page.mouse.move(120, 470, { steps: 4 });
  await page.mouse.move(220, 520, { steps: 4 });
  await page.mouse.up();
  await card.locator('.word, .read-text, .error-title').waitFor({ timeout: 90000 });
  const blank = await readCard(card);
  await shot(page, '06c-no-text-card.png');
  await sw.evaluate((p) => chrome.storage.local.set({ profiles: p }), saved);
  assert.equal(blank.error, '', 'blank area shown as an error');
  assert.ok(blank.noText, `blank area card: ${JSON.stringify(blank)}`);
  assert.equal(blank.editable, '', 'the blank-area card has no field to type the text in');
  return got.readText ? `read "${got.readText}"; ${got.notice} | blank: No text found` : got.via;
});

await step('Esc leaves scan mode and the page works normally again', async () => {
  await page.keyboard.press('Escape');
  await overlay.waitFor({ state: 'hidden' });
  assert.ok(await card.isHidden());
  await page.locator('#open-dialog').click();
  assert.ok(await page.locator('#dlg').isVisible());
});

await step('circle stays clickable above a page modal dialog', async () => {
  await circle.click({ timeout: 3000 });
  await overlay.waitFor({ state: 'visible' });
  await shot(page, '07-above-modal-dialog.png');
  await circle.click();
  await overlay.waitFor({ state: 'hidden' });
  await page.locator('#close-dialog').click();
});

await step('clicking the circle again leaves scan mode', async () => {
  await circle.click();
  await overlay.waitFor({ state: 'visible' });
  await circle.click();
  await overlay.waitFor({ state: 'hidden' });
});

await step('with "Holding a key" chosen, holding Ctrl gives scan mode until Ctrl is let go; the card stays', async () => {
  const setSettings = (patch) =>
    sw.evaluate(async (p) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, ...p } });
    }, patch);
  const scanning = () => overlay.isVisible();
  // Clicking the circle is the default: holding Ctrl does nothing until "Holding a key" is chosen.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.down('Control');
  await page.waitForTimeout(100);
  assert.equal(await scanning(), false, 'Ctrl starts scan mode although "Clicking the circle" is the default');
  await page.keyboard.up('Control');
  await setSettings({ scanTrigger: 'hold' });
  await page.waitForTimeout(200);
  await page.keyboard.down('Control');
  await overlay.waitFor({ state: 'visible' });
  assert.match(await circle.getAttribute('class'), /active/);
  await page.waitForTimeout(500);
  assert.match(await page.locator('word-lens-root .hint').textContent(), /release Ctrl to stop/);
  await dragOver(page.locator('#target'));
  await page.keyboard.up('Control');
  await overlay.waitFor({ state: 'hidden' });
  await card.locator('.word').waitFor({ timeout: 20000 });
  assert.equal(await card.locator('.word').textContent(), 'dégringolade', 'lookup was dropped when Ctrl was let go');
  await shot(page, '08-hold-ctrl-result.png');
  await page.keyboard.press('Escape');
  await card.waitFor({ state: 'hidden' });

  // A shortcut such as Ctrl+C is not a scan, and the overlay goes away at once.
  await page.keyboard.down('Control');
  await page.keyboard.press('c');
  await page.waitForTimeout(100);
  assert.equal(await scanning(), false, 'Ctrl+C left scan mode on');
  await page.keyboard.up('Control');

  // Letting go of Ctrl mid-drag finishes the drag first.
  await page.keyboard.down('Control');
  await overlay.waitFor({ state: 'visible' });
  const r = await page.locator('#target').boundingBox();
  await page.mouse.move(r.x - 4, r.y - 4);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 3 });
  await page.keyboard.up('Control');
  assert.equal(await scanning(), true, 'scan mode ended in the middle of a drag');
  await page.mouse.move(r.x + r.width + 4, r.y + r.height + 4, { steps: 3 });
  await page.mouse.up();
  await overlay.waitFor({ state: 'hidden' });
  await card.locator('.word').waitFor({ timeout: 20000 });
  await page.keyboard.press('Escape');
  await card.waitFor({ state: 'hidden' });

  // Any combination can be chosen: Ctrl+Q needs both keys, and letting go of either one stops it.
  await setSettings({ holdKeys: ['Control', 'KeyQ'] });
  await page.waitForTimeout(200);
  await page.keyboard.down('Control');
  await page.waitForTimeout(100);
  assert.equal(await scanning(), false, 'Ctrl alone starts scan mode after choosing Ctrl+Q');
  await page.keyboard.down('KeyQ');
  await overlay.waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  assert.match(await page.locator('word-lens-root .hint').textContent(), /release Ctrl\+Q to stop/);
  await page.keyboard.up('KeyQ');
  await overlay.waitFor({ state: 'hidden' });
  await page.keyboard.down('KeyQ');
  await overlay.waitFor({ state: 'visible' });
  await page.keyboard.up('Control');
  await overlay.waitFor({ state: 'hidden' });
  await page.keyboard.up('KeyQ');

  // A plain-letter shortcut doesn't fire while typing in a text field.
  await setSettings({ holdKeys: ['KeyQ'] });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.id = 'typing-test';
    document.body.prepend(i);
    i.focus();
  });
  await page.keyboard.down('KeyQ');
  await page.waitForTimeout(100);
  assert.equal(await scanning(), false, 'Q started scan mode while typing in a text field');
  await page.keyboard.up('KeyQ');
  assert.equal(await page.locator('#typing-test').inputValue(), 'q');
  await page.evaluate(() => document.getElementById('typing-test').remove());

  // "Clicking the circle" turns the keys off.
  await setSettings({ scanTrigger: 'click', holdKeys: ['Control'] });
  await page.waitForTimeout(200);
  await page.keyboard.down('Control');
  await page.waitForTimeout(100);
  assert.equal(await scanning(), false, 'Ctrl starts scan mode in click mode');
  await page.keyboard.up('Control');
  await circle.click();
  await overlay.waitFor({ state: 'visible' });
  await circle.click();
  await overlay.waitFor({ state: 'hidden' });
});

await step('hiding the site removes the circle; showing it brings it back', async () => {
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, hiddenSites: ['127.0.0.1'] } });
  });
  await page.locator('word-lens-root').waitFor({ state: 'detached' });
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, hiddenSites: [] } });
  });
  await circle.waitFor();
});

await step('right-clicking the circle offers "Hide it from this website"; removing the site in Settings shows it again', async () => {
  const menu = page.locator('word-lens-root .menu');
  const stored = () => sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  const before = await stored();
  const spot = () => circle.evaluate((c) => [c.style.left, c.style.top]);
  const at = await spot();
  await circle.click({ button: 'right' });
  await menu.waitFor({ state: 'visible' });
  assert.equal((await menu.textContent()).trim(), 'Hide it from this website');
  assert.deepEqual(await spot(), at, 'a right-click moved the circle');
  await shot(page, '13-circle-menu.png');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await circle.click({ button: 'right' });
  await menu.waitFor({ state: 'visible' });
  await page.mouse.click(5, 5);
  await menu.waitFor({ state: 'hidden' });
  assert.deepEqual(await stored(), before, 'closing the menu changed the settings');
  assert.equal(await page.evaluate(() => window.pageContextMenus), 0);

  const sameSite = await context.newPage();
  await sameSite.goto(`${base}/page?hidden`);
  await sameSite.locator('word-lens-root .circle').waitFor();
  await page.bringToFront();
  await circle.click({ button: 'right' });
  await menu.locator('button').click();
  await page.locator('word-lens-root').waitFor({ state: 'detached' });
  await sameSite.locator('word-lens-root').waitFor({ state: 'detached' });
  await sameSite.close();
  assert.deepEqual((await stored()).hiddenSites, ['127.0.0.1']);
  await page.reload();
  await page.waitForTimeout(800);
  assert.equal(await page.locator('word-lens-root').count(), 0, 'the circle came back after a reload');

  const other = await context.newPage();
  await other.goto(`${otherHostBase}/page`);
  await other.locator('word-lens-root .circle').waitFor();
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extId}/options/options.html`);
  await options.locator('#sites li', { hasText: '127.0.0.1' }).waitFor();
  await options.locator('#site-input').fill('localhost:3000');
  await options.locator('#add-site button').click();
  await other.locator('word-lens-root').waitFor({ state: 'detached' });
  await options.locator('#sites li', { hasText: 'localhost' }).locator('button').click();
  await other.locator('word-lens-root .circle').waitFor();
  await options.locator('#sites li', { hasText: '127.0.0.1' }).locator('button').click();
  await circle.waitFor();
  await options.close();
  await other.close();
});

await step('turning Word Lens off removes the circle', async () => {
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, enabled: false } });
  });
  await page.locator('word-lens-root').waitFor({ state: 'detached' });
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, enabled: true } });
  });
  await circle.waitFor();
});

await step('works on a page with a strict CSP and Trusted Types', async () => {
  const p = await context.newPage();
  await p.goto(`${base}/strict`);
  const c = p.locator('word-lens-root .circle');
  await c.waitFor();
  const b = await c.boundingBox();
  assert.equal(Math.round(b.width), 44, 'circle styles were blocked');
  const blocked = [];
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && /scan\.png/.test(m.text()) && blocked.push(m.text()));
  await c.click();
  const loaded = await p.evaluate(async () => {
    const url = getComputedStyle(document.querySelector('word-lens-root').shadowRoot.querySelector('.overlay')).cursor.match(/url\("?([^")]+)/)[1];
    const i = new Image();
    i.src = url;
    try {
      await i.decode();
      return i.naturalWidth;
    } catch {
      return 0;
    }
  });
  assert.equal(loaded, 96, 'the page CSP blocked the scan cursor');
  assert.deepEqual(blocked, []);
  const r = await p.locator('#target').boundingBox();
  await p.mouse.move(r.x - 3, r.y - 3);
  await p.mouse.down();
  await p.mouse.move(r.x + r.width + 3, r.y + r.height + 3, { steps: 5 });
  await p.mouse.up();
  await p.locator('word-lens-root .card .word').waitFor({ timeout: 20000 });
  await shot(p, '08-strict-csp-page.png');
  await p.close();
});

await step('popup shows the switches', async () => {
  const p = await context.newPage();
  await p.goto(`chrome-extension://${extId}/popup/popup.html`);
  await p.locator('#enabled').waitFor();
  assert.ok(await p.locator('#enabled').isChecked());
  await p.setViewportSize({ width: 320, height: 330 });
  await shot(p, '09-popup.png');
  await p.close();
});

let builtinReport = '';
await step('settings page lists the profiles and the OCR Test works', async () => {
  const p = await context.newPage();
  await p.goto(`chrome-extension://${extId}/options/options.html`);
  await p.locator('#profiles .profile').first().waitFor();
  assert.equal(await p.locator('#profiles .profile').count(), 3);
  assert.equal(await p.locator('#scan-trigger').inputValue(), 'click');
  assert.ok(await p.locator('#hold-key-row').isHidden(), 'key recorder shown in click mode');
  await p.locator('#scan-trigger').selectOption('hold');
  assert.equal(await p.locator('#hold-keys').textContent(), 'Ctrl');
  const storedKeys = async () => (await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings)).holdKeys;
  // Recording: the keys pressed until the first one is let go.
  await p.locator('#record-keys').click();
  assert.equal(await p.locator('#hold-keys').textContent(), 'Press keys…');
  await p.keyboard.down('Control');
  await p.keyboard.down('Shift');
  assert.equal(await p.locator('#hold-keys').textContent(), 'Ctrl+Shift');
  await p.keyboard.down('KeyQ');
  await p.keyboard.up('KeyQ');
  await p.keyboard.up('Shift');
  await p.keyboard.up('Control');
  assert.equal(await p.locator('#hold-keys').textContent(), 'Ctrl+Shift+Q');
  assert.match(await p.locator('#howto-hold').textContent(), /Hold Ctrl\+Shift\+Q/);
  await p.waitForTimeout(200);
  assert.deepEqual(await storedKeys(), ['Control', 'Shift', 'KeyQ']);
  await p.setViewportSize({ width: 1000, height: 1300 });
  await p.locator('#scan-trigger').scrollIntoViewIfNeeded();
  await shot(p, '12-settings-scan-mode.png');
  // Esc cancels and keeps the saved combination.
  await p.locator('#record-keys').click();
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#hold-keys').textContent(), 'Ctrl+Shift+Q');
  // Recording again replaces it.
  await p.locator('#record-keys').click();
  await p.keyboard.down('Control');
  await p.keyboard.up('Control');
  assert.equal(await p.locator('#hold-keys').textContent(), 'Ctrl');
  await p.waitForTimeout(200);
  assert.deepEqual(await storedKeys(), ['Control']);
  await p.locator('#scan-trigger').selectOption('click');
  assert.ok(await p.locator('#hold-key-row').isHidden(), 'key recorder shown in click mode');
  await p.waitForTimeout(200);
  assert.equal((await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings)).scanTrigger, 'click');
  const ocrRow = p.locator('#profiles .profile').nth(2);
  await ocrRow.locator('.test').click();
  await ocrRow.locator('.result.ok').waitFor({ timeout: 90000 });
  assert.match(await ocrRow.locator('.result').textContent(), /gringolade/);
  const gRow = p.locator('#profiles .profile').nth(0);
  await gRow.locator('.test').click();
  await gRow.locator('.result.ok, .result.fail').waitFor({ timeout: 30000 });
  assert.match(await gRow.locator('.result').textContent(), /✓ Works/);
  const bRow = p.locator('#profiles .profile').nth(1);
  await bRow.locator('.test').click();
  await bRow.locator('.result.ok, .result.fail').waitFor({ timeout: 600000 });
  builtinReport = `${await p.locator('#builtin-status').textContent()}\nTest: ${await bRow.locator('.result').textContent()}`;
  await p.setViewportSize({ width: 1000, height: 1300 });
  await shot(p, '10-settings.png');
  await gRow.locator('.edit').click();
  await gRow.locator('.editor').waitFor();
  await shot(p, '11-settings-edit-gemini.png');
  await p.close();
});

await context.close();
server.close();

const failed = results.filter((r) => !r.ok);
const summary = { browser: `${useEdge ? 'msedge' : 'chromium'} ${browserVersion}`, builtinReport, results };
writeFileSync(resolve(out, 'results.json'), JSON.stringify(summary, null, 2));
console.log(`\nBuilt-in AI in this browser: ${builtinReport}`);
console.log(`\n${results.length - failed.length}/${results.length} passed. Evidence: ${out}`);
process.exit(failed.length ? 1 : 0);
