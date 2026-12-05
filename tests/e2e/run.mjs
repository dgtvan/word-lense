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
  example: 'Les prix ont connu une dégringolade.', exampleTranslation: 'Prices took a tumble.', keyWords: [],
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
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---- browser ------------------------------------------------------------------------------------
const { context, sw, extId, browserVersion } = await launchExtension({ edge: useEdge, headless });
const { results, step } = createSteps();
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
  const pos = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.circlePosition);
  assert.ok(Math.abs(pos.x - 900 / 1280) < 0.01, JSON.stringify(pos));
  await shot(page, '02-circle-moved.png');
});

await step('position is shared with other tabs', async () => {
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
  const cb = await card.boundingBox();
  const ci = await circle.boundingBox();
  const gap = Math.min(Math.abs(cb.x + cb.width - ci.x), Math.abs(ci.x + ci.width - cb.x));
  assert.ok(gap < 30, `card not next to circle (gap ${gap})`);
  const req = geminiRequests.at(-1);
  assert.equal(req.key, 'TEST-KEY');
  const imgs = req.parts.filter((p) => p.inlineData);
  assert.equal(imgs.length, 2);
  imgs.forEach((p, i) => writeFileSync(resolve(out, `04-sent-to-ai-image-${i + 1}.png`), Buffer.from(p.inlineData.data, 'base64')));
  await shot(page, '04-word-result.png');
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
  await c.click();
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
