import { shortcutLabel } from '../shared/shortcut';
import { getSettings, isHiddenOn, setSiteHidden, updateSettings } from '../shared/storage';
import type { TabMessage } from '../shared/messages';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function init(): Promise<void> {
  const enabled = $<HTMLInputElement>('enabled');
  const site = $<HTMLInputElement>('site');
  const scan = $<HTMLButtonElement>('scan');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try {
    const url = new URL(tab?.url ?? '');
    if (url.protocol === 'http:' || url.protocol === 'https:') host = url.hostname;
  } catch {
    // no URL (e.g. a browser page)
  }

  const render = async () => {
    const s = await getSettings();
    enabled.checked = s.enabled;
    site.checked = !!host && !isHiddenOn(s, host);
    site.disabled = !host || !s.enabled;
    scan.disabled = !host || !s.enabled || isHiddenOn(s, host);
    $('how-start').textContent =
      s.scanTrigger === 'hold' ? `Hold ${shortcutLabel(s.holdKeys)} and drag to scan` : 'Click the circle to scan';
  };

  if (host) $('host').textContent = host;
  else {
    $('site-row').hidden = true;
    $('site-note').hidden = false;
  }

  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === 'toggle-scan')?.shortcut;
  $('shortcut').textContent = shortcut || 'not set';

  enabled.addEventListener('change', async () => {
    await updateSettings({ enabled: enabled.checked });
    await render();
  });
  site.addEventListener('change', async () => {
    await setSiteHidden(host, !site.checked);
    await render();
  });
  scan.addEventListener('click', async () => {
    if (tab?.id !== undefined) {
      await chrome.tabs.sendMessage(tab.id, { type: 'wl:toggle-scan' } satisfies TabMessage).catch(() => undefined);
    }
    window.close();
  });
  $('settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
  await render();
}

void init();
