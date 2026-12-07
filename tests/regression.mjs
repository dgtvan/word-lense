// Regression suite: typecheck, unit tests, build, browser tests with mocked Gemini (Chromium and Edge),
// and live tests against the real Gemini API. Writes a summary and all evidence to
// test-results/regression/<UTC time>/.
//
//   npm run test:regression                  everything available on this machine
//   npm run test:regression -- --no-live     skip the real Gemini API (no quota used)
//   npm run test:regression -- --no-edge     skip installed Edge
//   npm run test:regression -- --live-edge   also run the live tests in Edge
//   npm run test:regression -- --headed      show the browser windows
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { geminiKey, root } from './lib/harness.mjs';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const stamp = new Date().toISOString().replace(/:\d\d\.\d+Z$/, 'Z').replace('T', '-').replace(':', '');
const outDir = resolve(root, 'test-results', 'regression', stamp);
// Vitest loads its runner twice and finds no tests when the working directory has a lowercase
// Windows drive letter (VS Code opens folders as "d:\..."), so child processes get "D:\...".
const childCwd = root.replace(/^[a-z]:/, (d) => d.toUpperCase());
mkdirSync(outDir, { recursive: true });

const edgeInstalled = [
  process.env['ProgramFiles(x86)'] && resolve(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
  process.env.ProgramFiles && resolve(process.env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'),
  '/opt/microsoft/msedge/msedge',
  '/Applications/Microsoft Edge.app',
].some((p) => p && existsSync(p));
const hasKey = !!geminiKey();
const headed = has('--headed') ? ['--headed'] : [];

const suites = [
  { name: 'Typecheck', cmd: 'npx tsc --noEmit' },
  { name: 'Unit tests', cmd: 'npx vitest run' },
  { name: 'Build', cmd: 'node scripts/build.mjs' },
  { name: 'Browser, mocked Gemini: Chromium', cmd: 'node tests/e2e/run.mjs', args: headed, evidence: 'e2e-chromium' },
  {
    name: 'Browser, mocked Gemini: Edge',
    cmd: 'node tests/e2e/run.mjs --edge',
    args: headed,
    evidence: 'e2e-edge',
    skip: has('--no-edge') ? '--no-edge' : !edgeInstalled && 'Edge is not installed',
  },
  {
    name: 'Live Gemini: Chromium',
    cmd: 'node tests/live/run.mjs',
    args: headed,
    evidence: 'live-chromium',
    skip: has('--no-live') ? '--no-live' : !hasKey && 'no Gemini key (GEMINI_API_KEY or .secrets/gemini-api-key)',
  },
  {
    name: 'Live Gemini: Edge',
    cmd: 'node tests/live/run.mjs --edge',
    args: headed,
    evidence: 'live-edge',
    skip: !has('--live-edge') ? 'add --live-edge to run' : !hasKey ? 'no Gemini key' : !edgeInstalled && 'Edge is not installed',
  },
];

function run(suite) {
  return new Promise((done) => {
    const log = createWriteStream(resolve(outDir, `${suite.evidence ?? suite.name.toLowerCase().replace(/\W+/g, '-')}.log`));
    const env = { ...process.env, ...(suite.evidence ? { EVIDENCE_DIR: resolve(outDir, suite.evidence) } : {}) };
    const child = spawn([suite.cmd, ...(suite.args ?? [])].join(' '), { cwd: childCwd, env, shell: true });
    const tee = (d) => {
      process.stdout.write(d);
      log.write(d);
    };
    child.stdout.on('data', tee);
    child.stderr.on('data', tee);
    child.on('close', (code) => log.end(() => done(code ?? 1)));
  });
}

const rows = [];
let stopBrowsers = false;
for (const s of suites) {
  if (s.skip || (stopBrowsers && s.evidence)) {
    const reason = s.skip || 'build failed';
    console.log(`\n=== ${s.name}: skipped (${reason})`);
    rows.push({ ...s, status: 'skipped', reason });
    continue;
  }
  console.log(`\n=== ${s.name}`);
  const t0 = Date.now();
  const code = await run(s);
  const row = { ...s, status: code === 0 ? 'pass' : 'FAIL', secs: Math.round((Date.now() - t0) / 1000) };
  const resultsFile = s.evidence && resolve(outDir, s.evidence, 'results.json');
  if (resultsFile && existsSync(resultsFile)) {
    const r = JSON.parse(readFileSync(resultsFile, 'utf8'));
    if (r.skipped) Object.assign(row, { status: 'skipped', reason: r.skipped });
    row.passed = r.results.filter((x) => x.ok).length;
    row.total = r.results.length;
    row.failures = r.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.split('\n')[0]}`);
    row.browser = r.browser;
    row.model = r.model;
  }
  if (s.name === 'Build' && code !== 0) stopBrowsers = true;
  rows.push(row);
}

const failed = rows.filter((r) => r.status === 'FAIL');
const md = [
  `# Word Lens regression run ${stamp}`,
  '',
  `Result: **${failed.length ? `${failed.length} suite(s) failed` : 'all passed'}**`,
  '',
  '| Suite | Result | Steps | Time | Browser / model | Evidence |',
  '|---|---|---|---|---|---|',
  ...rows.map((r) =>
    [
      r.name,
      r.status === 'skipped' ? `skipped (${r.reason})` : r.status,
      r.total ? `${r.passed}/${r.total}` : '',
      r.secs !== undefined ? `${r.secs} s` : '',
      [r.browser, r.model].filter(Boolean).join(' · '),
      r.evidence && r.status !== 'skipped' ? `[${r.evidence}](${r.evidence}/)` : '',
    ].join(' | ').replace(/^/, '| ').replace(/$/, ' |'),
  ),
  '',
  ...rows.filter((r) => r.failures?.length).flatMap((r) => [`## ${r.name}: failed steps`, '', ...r.failures.map((f) => `- ${f}`), '']),
  'Logs: one `.log` file per suite in this folder.',
  '',
].join('\n');
writeFileSync(resolve(outDir, 'summary.md'), md);
console.log(`\n${md}\nSaved to ${outDir}`);
process.exit(failed.length ? 1 : 0);
