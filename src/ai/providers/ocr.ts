import { createWorker, PSM, type Worker } from 'tesseract.js';
import type { OcrProfile } from '../../shared/types';
import { ProviderError, toProviderError } from '../errors';

const BUNDLED_LANGS = ['eng'];

const workers = new Map<string, Promise<Worker>>();

async function getWorker(languages: string[]): Promise<Worker> {
  const langs = languages.length ? languages : ['eng'];
  const key = langs.join('+');
  let w = workers.get(key);
  if (!w) {
    const bundled = langs.every((l) => BUNDLED_LANGS.includes(l));
    w = (async () => {
      const worker = await createWorker(langs, 1, {
        workerPath: chrome.runtime.getURL('tesseract/worker.min.js'),
        corePath: chrome.runtime.getURL('tesseract/core'),
        // Empty langPath makes tesseract.js download each other language's data once from its CDN
        // and keep it in IndexedDB.
        langPath: bundled ? chrome.runtime.getURL('tesseract/lang') : '',
        workerBlobURL: false,
        gzip: true,
        cacheMethod: bundled ? 'none' : 'write',
      });
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' });
      return worker;
    })();
    workers.set(key, w);
    w.catch(() => workers.delete(key));
  }
  return w;
}

export function cleanOcrText(text: string): string {
  return text
    .replace(/-\n(?=\p{Ll})/gu, '')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

async function recognize(worker: Worker, image: Blob, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new ProviderError('timeout', 'OCR was cancelled.');
  const { data } = await worker.recognize(image);
  return cleanOcrText(data.text ?? '');
}

export async function ocrRead(
  profile: OcrProfile,
  images: { selection: Blob; contextPlain: Blob },
  signal: AbortSignal,
): Promise<{ text: string; context: string }> {
  try {
    const worker = await getWorker(profile.languages);
    const text = await recognize(worker, images.selection, signal);
    const context = text ? await recognize(worker, images.contextPlain, signal) : '';
    return { text, context };
  } catch (e) {
    throw toProviderError(e);
  }
}
