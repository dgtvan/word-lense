// Shared helpers for the browser test suites (tests/e2e, tests/live).
import { chromium } from 'playwright';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const dist = resolve(root, 'dist');

/** Launches Chromium or installed Edge with dist/ loaded, in a fresh profile. */
export async function launchExtension({ edge = false, headless = true, tag = 'e2e' } = {}) {
  if (!existsSync(resolve(dist, 'manifest.json'))) throw new Error('dist/ is missing. Run "npm run build" first.');
  const profiles = resolve(root, '.e2e-profile');
  try {
    rmSync(profiles, { recursive: true, force: true, maxRetries: 2 });
  } catch {
    // a browser from an earlier run may still hold its profile; each run uses a new folder anyway
  }
  const context = await chromium.launchPersistentContext(resolve(profiles, `${tag}-${edge ? 'edge' : 'chromium'}-${Date.now()}`), {
    channel: edge ? 'msedge' : 'chromium',
    headless,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  return { context, sw, extId, browserVersion: context.browser()?.version() ?? '' };
}

/** Runs named steps, keeps going after a failure, and records the results. */
export function createSteps() {
  const results = [];
  const step = async (name, fn) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      results.push({ name, ok: true, ms: Date.now() - t0, ...(detail ? { detail } : {}) });
      console.log(`✓ ${name}`);
    } catch (e) {
      results.push({ name, ok: false, ms: Date.now() - t0, error: String(e?.message ?? e) });
      console.log(`✗ ${name}\n   ${String(e?.message ?? e).split('\n').join('\n   ')}`);
    }
  };
  return { results, step };
}

/** Drags a selection rectangle over an element, a few pixels larger than its box. */
export async function dragOver(page, locator, pad = 4) {
  const r = await locator.boundingBox();
  await page.mouse.move(r.x - pad, r.y - pad);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 5 });
  await page.mouse.move(r.x + r.width + pad, r.y + r.height + pad, { steps: 5 });
  await page.mouse.up();
}

/** Reads the result card into a plain object (what the user sees). */
export async function readCard(card) {
  return card.evaluate((c) => {
    const t = (sel) => c.querySelector(sel)?.textContent?.trim() ?? '';
    const sections = {};
    for (const s of c.querySelectorAll('.section')) {
      const label = s.querySelector('.label')?.textContent?.trim();
      if (label) sections[label] = s.textContent.slice(label.length).trim();
    }
    return {
      error: t('.error-title') ? t('.error-msg') || 'error' : '',
      readText: t('.read-text'),
      notice: t('.notice'),
      noText: !!c.querySelector('.section.empty'),
      editable: c.querySelector('.editable')?.textContent ?? null,
      attempts: [...c.querySelectorAll('.attempts li')].map((li) => li.textContent.trim()),
      kind: c.querySelector('.word') ? 'word' : c.querySelector('.quote') ? 'phrase/sentence' : 'none',
      head: t('.word') || t('.quote').replace(/^“|”$/g, ''),
      asWritten: t('.title > .meta').replace(/^as written:\s*/, ''),
      pronunciation: t('.ipa'),
      meta: t('.ipa-row > .meta'),
      sections,
      via: t('.via'),
    };
  });
}

/** Gemini key for live tests: GEMINI_API_KEY, else .secrets/gemini-api-key (gitignored). */
export function geminiKey() {
  if (process.env.GEMINI_API_KEY?.trim()) return process.env.GEMINI_API_KEY.trim();
  const file = resolve(root, '.secrets/gemini-api-key');
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
}
