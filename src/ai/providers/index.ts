import { explainLanguageName } from '../../shared/languages';
import { ProviderError } from '../errors';
import type { LookupImages, Providers } from '../pipeline';
import { builtinExplainImage, builtinExplainText } from './builtin';
import { geminiExplainImage, geminiExplainText } from './gemini';
import { ocrRead } from './ocr';

/**
 * Real providers. Runs in an extension page (offscreen document or Settings), not the service
 * worker: the built-in AI and the OCR worker need a document. `lang` is a language code.
 */
export function createProviders(options: { allowDownload?: boolean } = {}): Providers<LookupImages> {
  return {
    explainImage(profile, images, lang, signal, targetText) {
      if (profile.type === 'gemini') {
        return geminiExplainImage(profile, images, explainLanguageName(lang), signal, targetText);
      }
      if (profile.type === 'builtin') {
        return builtinExplainImage(images, explainLanguageName(lang), lang, signal, options.allowDownload, targetText);
      }
      throw new ProviderError('unsupported', 'This profile cannot read images.');
    },
    ocr(profile, images, signal) {
      if (profile.type !== 'ocr') throw new ProviderError('unsupported', 'This profile is not an OCR profile.');
      return ocrRead(profile, images, signal);
    },
    explainText(profile, input, lang, signal) {
      if (profile.type === 'gemini') {
        return geminiExplainText(profile, input, explainLanguageName(lang), signal);
      }
      if (profile.type === 'builtin') {
        return builtinExplainText(input, explainLanguageName(lang), lang, signal, options.allowDownload);
      }
      throw new ProviderError('unsupported', 'This profile cannot explain text.');
    },
  };
}
