/**
 * Key combinations held for scan mode. A shortcut is a list of key names: the modifiers "Control",
 * "Alt", "Shift", "Meta" (left and right count as the same key) and KeyboardEvent.code values for
 * every other key ("KeyQ", "Digit1", "Space"), so it doesn't depend on the keyboard layout.
 */
export type Shortcut = string[];

export const DEFAULT_SHORTCUT: Shortcut = ['Control'];

const MODIFIERS = ['Control', 'Alt', 'Shift', 'Meta'] as const;
const MODIFIER_CODES: Record<string, string> = {
  ControlLeft: 'Control',
  ControlRight: 'Control',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  MetaLeft: 'Meta',
  MetaRight: 'Meta',
  OSLeft: 'Meta',
  OSRight: 'Meta',
};
const MODIFIER_FLAGS = { Control: 'ctrlKey', Alt: 'altKey', Shift: 'shiftKey', Meta: 'metaKey' } as const;

const LABELS: Record<string, string> = {
  Control: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
  Meta: 'Win',
  Space: 'Space',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  CapsLock: 'Caps Lock',
  ContextMenu: 'Menu',
};

/** The name a key is stored under. */
export function keyName(e: Pick<KeyboardEvent, 'code' | 'key'>): string {
  if (MODIFIER_CODES[e.code]) return MODIFIER_CODES[e.code];
  if ((MODIFIERS as readonly string[]).includes(e.key)) return e.key;
  return e.code || e.key;
}

export function isModifier(name: string): boolean {
  return (MODIFIERS as readonly string[]).includes(name);
}

/** Modifiers first (Ctrl, Alt, Shift, Win), then the other keys in the order given; no duplicates. */
export function normalizeShortcut(keys: Iterable<string>): Shortcut {
  const set = [...new Set(keys)];
  return [...MODIFIERS.filter((m) => set.includes(m)), ...set.filter((k) => !isModifier(k))];
}

export function keyLabel(name: string): string {
  if (LABELS[name]) return LABELS[name];
  const m = /^(?:Key|Digit)(.)$/.exec(name);
  if (m) return m[1];
  if (name.startsWith('Numpad')) return `Num ${name.slice(6)}`;
  return name;
}

export function shortcutLabel(keys: Shortcut): string {
  return normalizeShortcut(keys).map(keyLabel).join('+');
}

export function sameShortcut(a: Iterable<string>, b: Iterable<string>): boolean {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((k) => y.has(k));
}

/**
 * True when the shortcut would fire while someone types: it has an ordinary key and no Ctrl, Alt or
 * Win (Shift+A is just a capital A).
 */
export function firesWhileTyping(keys: Shortcut): boolean {
  return keys.some((k) => !isModifier(k)) && !keys.some((k) => k === 'Control' || k === 'Alt' || k === 'Meta');
}

/** Drops modifiers from `held` that the event says are no longer down (their keyup was missed). */
export function dropReleasedModifiers(held: Set<string>, e: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): void {
  for (const m of MODIFIERS) if (held.has(m) && !e[MODIFIER_FLAGS[m]]) held.delete(m);
}

/** A stored value that isn't a usable shortcut falls back to the default. */
export function validShortcut(value: unknown): Shortcut {
  if (!Array.isArray(value) || !value.length || !value.every((k) => typeof k === 'string' && k)) return DEFAULT_SHORTCUT;
  return normalizeShortcut(value as string[]);
}
