import { DEFAULT_SHORTCUT, validShortcut } from './shortcut';
import type { Cooldowns, Profile, Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  hiddenSites: [],
  explainLanguage: 'en',
  translateLanguage: 'vi',
  showTranslation: false,
  theme: 'dark',
  scanTrigger: 'click',
  holdKeys: DEFAULT_SHORTCUT,
  circlePosition: null,
  cardSize: null,
};

export const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';

export function newId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function defaultProfiles(): Profile[] {
  return [
    { id: newId(), type: 'builtin', name: 'Browser built-in AI', enabled: true },
    { id: newId(), type: 'ocr', name: 'OCR library (offline)', enabled: true, languages: ['eng'] },
  ];
}

/** Stored settings over the defaults, with anything unusable replaced by its default. */
export function withDefaults(stored: unknown): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(stored as Partial<Settings> | undefined) };
  return { ...s, holdKeys: validShortcut(s.holdKeys) };
}

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  return withDefaults(settings);
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

export async function getProfiles(): Promise<Profile[]> {
  const { profiles } = await chrome.storage.local.get('profiles');
  return (profiles as Profile[] | undefined) ?? [];
}

export async function saveProfiles(profiles: Profile[]): Promise<void> {
  await chrome.storage.local.set({ profiles });
}

export async function getCooldowns(): Promise<Cooldowns> {
  const { cooldowns } = await chrome.storage.session.get('cooldowns');
  return (cooldowns as Cooldowns | undefined) ?? {};
}

export async function saveCooldowns(cooldowns: Cooldowns): Promise<void> {
  await chrome.storage.session.set({ cooldowns });
}

export function isHiddenOn(settings: Settings, hostname: string): boolean {
  return settings.hiddenSites.includes(hostname);
}
