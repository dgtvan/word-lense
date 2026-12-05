// Live test: loads dist/ into Chromium (or Edge with --edge) and looks words up with the real Gemini API.
// Needs a key in GEMINI_API_KEY or .secrets/gemini-api-key; without one it reports "skipped" and exits 0.
// GEMINI_MODEL picks the model (default: the extension's default). Uses about 12 requests of the free quota.
import http from 'node:http';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createSteps, dragOver, geminiKey, launchExtension, readCard, root } from '../lib/harness.mjs';
import { cases } from './cases.mjs';

const out = resolve(process.env.EVIDENCE_DIR || resolve(root, 'test-results', 'live'));
const useEdge = process.argv.includes('--edge');
const headless = !process.argv.includes('--headed');
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const key = geminiKey();
const model = process.env.GEMINI_MODEL?.trim() || 'gemini-flash-lite-latest'; // the extension's DEFAULT_GEMINI_MODEL
/** Pause between lookups so a free-tier key stays under its per-minute limit. */
const PACE_MS = Number(process.env.LIVE_PACE_MS ?? 4000);
/** Wait before the one retry of a case Gemini was too busy (or over its limit) for. */
const BUSY_WAIT_MS = 15000;
mkdirSync(out, { recursive: true });

if (!key) {
  console.log('Live tests skipped: no Gemini key (set GEMINI_API_KEY or create .secrets/gemini-api-key).');
  writeFileSync(resolve(out, 'results.json'), JSON.stringify({ skipped: 'no Gemini key', results: [] }, null, 2));
  process.exit(0);
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(readFileSync(resolve(root, 'tests/live/page.html')));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const { context, sw, extId, browserVersion } = await launchExtension({ edge: useEdge, headless, tag: 'live' });
const { results, step } = createSteps();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setProfiles = (profiles) => sw.evaluate((p) => chrome.storage.local.set({ profiles: p }), profiles);
const gemini = (id, name, apiKey) => ({ id, type: 'gemini', name, enabled: true, apiKey, model });

await sleep(1000);
await setProfiles([gemini('g1', 'Gemini (live)', key)]);

await step('settings: Gemini Test button works with the real key', async () => {
  const p = await context.newPage();
  await p.goto(`chrome-extension://${extId}/options/options.html`);
  const row = p.locator('#profiles .profile').first();
  await row.locator('.test').click();
  await row.locator('.result.ok, .result.fail').waitFor({ timeout: 60000 });
  const text = await row.locator('.result').textContent();
  await p.screenshot({ path: resolve(out, '00-settings-test.png') });
  await p.close();
  assert.match(text, /✓ Works/, text);
  return text;
});

await step('settings: model list loads by itself, lists usable models only, and the picked one is saved', async () => {
  const p = await context.newPage();
  await p.goto(`chrome-extension://${extId}/options/options.html`);
  const row = p.locator('#profiles .profile').first();
  await row.locator('.edit').click();
  // The list loads by itself when the editor opens with a key.
  await row.locator('button', { hasText: / models$/ }).waitFor({ timeout: 30000 });
  const select = row.locator('select');
  const names = await select.locator('option').evaluateAll((os) => os.map((o) => o.value));
  assert.equal(await select.inputValue(), 'gemini-flash-lite-latest', 'saved model not selected');
  const other = names.find((n) => n !== 'gemini-flash-lite-latest');
  await select.selectOption(other);
  await row.locator('button', { hasText: 'Save' }).click();
  await p.waitForTimeout(500);
  const saved = await sw.evaluate(async () => (await chrome.storage.local.get('profiles')).profiles[0].model);
  await sw.evaluate((m) => chrome.storage.local.get('profiles').then(({ profiles }) =>
    chrome.storage.local.set({ profiles: profiles.map((x) => ({ ...x, model: m })) })), model);
  assert.equal(saved, other, 'picked model not saved');
  await p.close();
  assert.ok(names.includes('gemini-flash-latest'), `gemini-flash-latest missing from ${names.join(', ')}`);
  assert.ok(!names.some((n) => /tts|image|gemma/i.test(n)), `unsuitable models listed: ${names.join(', ')}`);
  return `${names.length} models`;
});

const page = await context.newPage();
await page.goto(base);
const circle = page.locator('word-lens-root .circle');
const card = page.locator('word-lens-root .card');
await circle.waitFor({ timeout: 10000 });
await circle.click();
await page.locator('word-lens-root .overlay').waitFor();

/** Selects an element and waits for the finished card (result or error). */
async function lookUp(id) {
  await page.locator(`#${id}`).scrollIntoViewIfNeeded();
  await dragOver(page, page.locator(`#${id}`));
  await card.locator('.word, .quote, .error-title').waitFor({ timeout: 60000 });
  return readCard(card);
}

const caseResults = [];
for (const c of cases.filter((c) => !only || only.includes(c.id))) {
  await step(`case ${c.id}: ${c.title}`, async () => {
    await sleep(PACE_MS);
    const t0 = Date.now();
    let got = await lookUp(c.id);
    let note = '';
    if (got.error && /demand|overloaded|limit|quota|No answer within/i.test(got.attempts.join(' '))) {
      // Google's side, not ours: wait once, clear the profile's rest period and try again.
      note = ` (retried after: ${got.attempts.join('; ')})`;
      await sleep(BUSY_WAIT_MS);
      await sw.evaluate(() => chrome.storage.session.remove('cooldowns'));
      got = await lookUp(c.id);
    }
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    caseResults.push({ id: c.id, secs, card: got, note });
    await page.screenshot({ path: resolve(out, `case-${c.id}.png`) });
    const all = Object.values(got.sections).join(' \n ');
    assert.equal(got.error, '', `error card: ${got.error} ${got.attempts.join('; ')}`);
    if (c.expect.kind !== 'any') assert.equal(got.kind, c.expect.kind, `kind (card head: ${got.head})`);
    if (c.expect.head) assert.match(`${got.head} ${got.asWritten}`, c.expect.head, 'headword');
    if (c.expect.meta) assert.match(got.meta, c.expect.meta, 'language');
    if (c.expect.text) assert.match(all, c.expect.text, 'explanation');
    assert.match(got.via, /Gemini \(live\)/, 'answered by');
    if (c.expect.noOcr) assert.doesNotMatch(got.via, /text read by/, 'needed OCR');
    return `${secs} s · ${got.head} · ${got.meta} · ${got.via}${note}`;
  });
}

const cardBusy = (busy) =>
  page.waitForFunction(
    (want) => {
      const c = document.querySelector('word-lens-root').shadowRoot.querySelector('.card');
      return c.classList.contains('busy') === want;
    },
    busy,
    { timeout: 90000 },
  );

await step('editing the text in the card looks the new text up', async () => {
  await sleep(PACE_MS);
  await lookUp('fr-word');
  const field = card.locator('.editable');
  await field.click();
  await page.keyboard.press('End');
  for (let i = 0; i < 40; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('pamplemousse');
  await cardBusy(true);
  await cardBusy(false);
  const got = await readCard(card);
  await page.screenshot({ path: resolve(out, 'edited-text.png') });
  assert.equal(got.error, '', `${got.error} ${got.attempts.join('; ')}`);
  assert.equal(got.head, 'pamplemousse', `card head: ${got.head}`);
  assert.match(Object.values(got.sections).join(' | '), /grapefruit/i, 'explanation of the typed word');
  return `${got.head} · ${got.meta}`;
});

await step('a rejected key shows an error card naming the profile', async () => {
  await setProfiles([gemini('bad', 'Gemini (bad key)', 'AIzaInvalidKeyForWordLensTests000000000')]);
  await sleep(500);
  const got = await lookUp('fr-word');
  await page.screenshot({ path: resolve(out, 'error-bad-key.png') });
  assert.notEqual(got.error, '', 'expected an error card');
  assert.match(got.attempts.join(' '), /Gemini \(bad key\).*(API key|key)/i, got.attempts.join('; '));
  return got.attempts.join('; ');
});

await step('a failing first profile falls through to the next Gemini profile', async () => {
  await setProfiles([gemini('bad', 'Gemini (bad key)', 'AIzaInvalidKeyForWordLensTests000000000'), gemini('g1', 'Gemini (live)', key)]);
  await sleep(PACE_MS);
  const got = await lookUp('de-word');
  await page.screenshot({ path: resolve(out, 'fallthrough.png') });
  assert.equal(got.error, '', got.error);
  assert.match(got.via, /Gemini \(live\)/);
  return got.via;
});

await context.close();
server.close();

const failed = results.filter((r) => !r.ok);
const summary = { browser: `${useEdge ? 'msedge' : 'chromium'} ${browserVersion}`, model, results, cards: caseResults };
writeFileSync(resolve(out, 'results.json'), JSON.stringify(summary, null, 2));
console.log(`\nModel: ${model}`);
console.log(`${results.length - failed.length}/${results.length} passed. Evidence: ${out}`);
process.exit(failed.length ? 1 : 0);
