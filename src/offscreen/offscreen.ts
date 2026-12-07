import { dataUrlToBlob, prepareImages } from '../ai/image';
import { runLookup } from '../ai/pipeline';
import { createProviders } from '../ai/providers';
import type { OffscreenRunRequest, OffscreenRunResponse, ProgressMessage } from '../shared/messages';

const providers = createProviders();

async function handle(req: OffscreenRunRequest): Promise<OffscreenRunResponse> {
  let images = null;
  if (req.dataUrl) {
    try {
      images = await prepareImages(await dataUrlToBlob(req.dataUrl), req.selection, req.context, req.viewportWidth);
    } catch (e) {
      return {
        outcome: { ok: false, error: `Could not read the captured area: ${(e as Error).message}`, attempts: [] },
        cooldowns: req.cooldowns,
      };
    }
  }
  return runLookup({
    profiles: req.profiles,
    cooldowns: req.cooldowns,
    images,
    targetText: req.targetText,
    lang: { explain: req.explainLanguage, translate: req.translateLanguage },
    providers,
    onProgress(text) {
      const msg: ProgressMessage = { type: 'wl:progress', requestId: req.requestId, tabId: req.tabId, text };
      chrome.runtime.sendMessage(msg).catch(() => undefined);
    },
  });
}

chrome.runtime.onMessage.addListener((msg: OffscreenRunRequest, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen' || msg.type !== 'wl:run') return false;
  handle(msg).then(sendResponse, (e: unknown) =>
    sendResponse({
      outcome: { ok: false, error: (e as Error)?.message ?? String(e), attempts: [] },
      cooldowns: msg.cooldowns,
    } satisfies OffscreenRunResponse),
  );
  return true;
});
