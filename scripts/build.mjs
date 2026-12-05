import { build } from 'vite';
import { cpSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'src');
const dist = resolve(root, 'dist');
const target = 'chrome120';
const define = { 'process.env.NODE_ENV': '"production"' };

execFileSync(process.execPath, [resolve(root, 'scripts/make-icons.mjs'), resolve(root, 'public/icons')], { stdio: 'inherit' });

// Extension pages: ES modules with shared chunks are fine here.
await build({
  configFile: false,
  root: src,
  base: './',
  publicDir: resolve(root, 'public'),
  logLevel: 'warn',
  define,
  build: {
    outDir: dist,
    emptyOutDir: true,
    target,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: {
        popup: resolve(src, 'popup/popup.html'),
        options: resolve(src, 'options/options.html'),
        offscreen: resolve(src, 'offscreen/offscreen.html'),
      },
    },
  },
});

// Service worker and content script: one self-contained file each (content scripts can't import).
for (const [entry, fileName, format] of [
  ['background/index.ts', 'background.js', 'es'],
  ['content/index.ts', 'content.js', 'iife'],
]) {
  await build({
    configFile: false,
    root,
    publicDir: false,
    logLevel: 'warn',
    define,
    build: {
      outDir: dist,
      emptyOutDir: false,
      target,
      minify: false,
      lib: { entry: resolve(src, entry), formats: [format], name: 'WordLens', fileName: () => fileName },
    },
  });
}

copyFileSync(resolve(src, 'manifest.json'), resolve(dist, 'manifest.json'));

// Tesseract OCR engine and English data, served from the extension itself.
const tdir = resolve(dist, 'tesseract');
mkdirSync(resolve(tdir, 'core'), { recursive: true });
mkdirSync(resolve(tdir, 'lang'), { recursive: true });
copyFileSync(resolve(root, 'node_modules/tesseract.js/dist/worker.min.js'), resolve(tdir, 'worker.min.js'));
const core = resolve(root, 'node_modules/tesseract.js-core');
for (const f of readdirSync(core)) if (/lstm\.(wasm|wasm\.js|js)$/.test(f)) copyFileSync(resolve(core, f), resolve(tdir, 'core', f));
cpSync(resolve(root, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'), resolve(tdir, 'lang/eng.traineddata.gz'));

console.log(`Built Word Lens into ${dist}`);
