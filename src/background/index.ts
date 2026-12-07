import type {
  CaptureResponse,
  ContentRequest,
  OffscreenRunRequest,
  OffscreenRunResponse,
  ProgressMessage,
  TabMessage,
} from '../shared/messages';
import {
  defaultProfiles,
  getCooldowns,
  getProfiles,
  getSettings,
  saveCooldowns,
  saveProfiles,
} from '../shared/storage';
import type { LookupOutcome } from '../shared/types';

const OFFSCREEN_URL = 'offscreen/offscreen.html';
/** A screenshot is kept after its lookup so edits to the text can be explained in the same context. */
const CAPTURE_TTL_MS = 10 * 60_000;
const MAX_CAPTURES = 3;

/** Screenshots, keyed by capture id, newest last. */
const captures = new Map<string, { dataUrl: string; at: number }>();
let captureSeq = 0;
let creatingOffscreen: Promise<void> | null = null;

async function ensureOffscreen(): Promise<void> {
  const url = chrome.runtime.getURL(OFFSCREEN_URL);
  const existing = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [url],
  });
  if (existing.length) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: 'Run on-device OCR and the built-in AI model for word lookups.',
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

async function capture(windowId: number): Promise<CaptureResponse> {
  const now = Date.now();
  for (const [id, c] of captures) if (now - c.at > CAPTURE_TTL_MS) captures.delete(id);
  while (captures.size >= MAX_CAPTURES) captures.delete(captures.keys().next().value as string);
  try {
    let dataUrl: string;
    try {
      dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    } catch (e) {
      // Chrome allows two captures per second; wait and try once more.
      if (!/MAX_CAPTURE|per second/i.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 700));
      dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    }
    const captureId = String(++captureSeq);
    captures.set(captureId, { dataUrl, at: now });
    return { ok: true, captureId };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

async function lookup(req: Extract<ContentRequest, { type: 'wl:lookup' }>, tabId: number): Promise<LookupOutcome> {
  const shot = captures.get(req.captureId);
  // The screenshot is kept for later edits; only a first lookup needs it.
  if (!shot && !req.text?.trim()) {
    return { ok: false, error: 'The screenshot expired. Please select the area again.', attempts: [] };
  }

  const [profiles, cooldowns, settings] = await Promise.all([getProfiles(), getCooldowns(), getSettings()]);
  await ensureOffscreen();
  const run: OffscreenRunRequest = {
    target: 'offscreen',
    type: 'wl:run',
    requestId: req.requestId,
    tabId,
    dataUrl: shot?.dataUrl ?? '',
    selection: req.selection,
    context: req.context,
    viewportWidth: req.viewportWidth,
    profiles,
    cooldowns,
    explainLanguage: settings.explainLanguage,
    translateLanguage: settings.translateLanguage,
    targetText: req.text?.trim() || undefined,
  };
  const res = (await chrome.runtime.sendMessage(run)) as OffscreenRunResponse | undefined;
  if (!res) return { ok: false, error: 'The lookup worker did not answer.', attempts: [] };
  await saveCooldowns(res.cooldowns);
  return res.outcome;
}

chrome.runtime.onMessage.addListener((msg: ContentRequest | ProgressMessage | { target?: string }, sender, sendResponse) => {
  if ('target' in msg && msg.target === 'offscreen') return false;
  const m = msg as ContentRequest | ProgressMessage;
  switch (m.type) {
    case 'wl:capture': {
      const windowId = sender.tab?.windowId;
      if (windowId === undefined) return false;
      capture(windowId).then(sendResponse);
      return true;
    }
    case 'wl:lookup': {
      const tabId = sender.tab?.id;
      if (tabId === undefined) return false;
      lookup(m, tabId).then(sendResponse, (e: unknown) =>
        sendResponse({ ok: false, error: (e as Error).message, attempts: [] } satisfies LookupOutcome),
      );
      return true;
    }
    case 'wl:progress': {
      if (m.tabId !== undefined) chrome.tabs.sendMessage(m.tabId, m satisfies TabMessage).catch(() => undefined);
      return false;
    }
    case 'wl:open-options':
      chrome.runtime.openOptionsPage();
      return false;
    default:
      return false;
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-scan') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id !== undefined) chrome.tabs.sendMessage(tab.id, { type: 'wl:toggle-scan' } satisfies TabMessage).catch(() => undefined);
});

chrome.runtime.onInstalled.addListener(async (details) => {
  if ((await getProfiles()).length === 0) await saveProfiles(defaultProfiles());
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
  // Pages already open don't get the content script until reloaded; add it to them now.
  const manifest = chrome.runtime.getManifest();
  const files = manifest.content_scripts?.[0]?.js ?? [];
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  for (const tab of tabs) {
    if (tab.id === undefined || tab.discarded) continue;
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files }).catch(() => undefined);
  }
});
