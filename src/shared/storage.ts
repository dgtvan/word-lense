import { DEFAULT_SHORTCUT, validShortcut } from './shortcut';
import type { Cooldowns, Point, Profile, Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  hiddenSites: [],
  explainLanguage: 'en',
  translateLanguage: 'vi',
  showTranslation: false,
  theme: 'dark',
  scanTrigger: 'click',
  holdKeys: DEFAULT_SHORTCUT,
  circlePositions: {},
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

function isPoint(value: unknown): value is Point {
  const p = value as Point | undefined;
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

/** Keeps only the hostnames whose stored point is usable. */
function validPositions(stored: unknown): Record<string, Point> {
  if (!stored || typeof stored !== 'object') return {};
  return Object.fromEntries(Object.entries(stored).filter(([host, p]) => host && isPoint(p))) as Record<string, Point>;
}

/** Stored settings over the defaults, with anything unusable replaced by its default. */
export function withDefaults(stored: unknown): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(stored as Partial<Settings> | undefined) };
  // v1 kept one position for every site; it can't be attributed to a hostname, so it is dropped.
  delete (s as { circlePosition?: unknown }).circlePosition;
  return { ...s, holdKeys: validShortcut(s.holdKeys), circlePositions: validPositions(s.circlePositions) };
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

/** Where the circle sits on this site, or null when the site has no saved spot. */
export function circlePositionFor(settings: Settings, hostname: string): Point | null {
  return settings.circlePositions[hostname] ?? null;
}

/** Saves the circle's spot for one site, keeping what other sites and other tabs have saved. */
export async function saveCirclePosition(hostname: string, position: Point | null): Promise<Settings> {
  const { circlePositions } = await getSettings();
  const next = { ...circlePositions };
  if (position) next[hostname] = position;
  else delete next[hostname];
  return updateSettings({ circlePositions: next });
}

/** Adds a site to the hidden list or takes it off, keeping what other tabs have saved. */
export async function setSiteHidden(hostname: string, hidden: boolean): Promise<Settings> {
  const sites = new Set((await getSettings()).hiddenSites);
  if (hidden) sites.add(hostname);
  else sites.delete(hostname);
  return updateSettings({ hiddenSites: [...sites].sort() });
}

/** The hostname in what the reader typed (a hostname, host:port or full address), or '' if there is none. */
export function siteFromInput(input: string): string {
  const text = input.trim();
  try {
    return new URL(text.includes('://') ? text : `https://${text}`).hostname;
  } catch {
    return '';
  }
}

export function isHiddenOn(settings: Settings, hostname: string): boolean {
  return settings.hiddenSites.includes(hostname);
}
